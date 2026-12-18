import fxSource from './fx-processor.js?raw';
import { fxToParams, isFxActive } from './presets';
import type { Asset, Clip, FxChain, Project, Track } from '../types';

export const SAMPLE_RATE = 48000;

// ---------------------------------------------------------------------------
// Worklet module loading — Blob URL because the renderer runs from file:// in
// production and audioWorklet.addModule refuses cross-origin file URLs.
// ---------------------------------------------------------------------------

let workletUrl: string | null = null;

export function fxModuleUrl(): string {
  if (!workletUrl) {
    workletUrl = URL.createObjectURL(new Blob([fxSource], { type: 'application/javascript' }));
  }
  return workletUrl;
}

const loadedContexts = new WeakSet<BaseAudioContext>();

export async function ensureFxModule(ctx: BaseAudioContext): Promise<void> {
  if (loadedContexts.has(ctx)) return;
  await ctx.audioWorklet.addModule(fxModuleUrl());
  loadedContexts.add(ctx);
}

export interface FxNodes {
  input: GainNode;
  output: GainNode;
  node: AudioWorkletNode;
  update(fx: FxChain): void;
}

export async function createFx(ctx: BaseAudioContext, fx: FxChain): Promise<FxNodes> {
  await ensureFxModule(ctx);
  const input = ctx.createGain();
  const output = ctx.createGain();
  const node = new AudioWorkletNode(ctx, 'voiceshop-fx', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [2],
    channelCount: 2,
    channelCountMode: 'explicit',
    channelInterpretation: 'speakers',
    processorOptions: { params: fxToParams(fx) },
  });
  input.connect(node);
  node.connect(output);
  const update = (next: FxChain) => {
    node.port.postMessage({ t: 'params', params: fxToParams(next), changed: Object.keys(fxToParams(next)) });
  };
  return { input, output, node, update };
}

// ---------------------------------------------------------------------------
// Gain automation
// ---------------------------------------------------------------------------

export function gainAt(clip: Clip, tClip: number): number {
  const kfs = clip.keyframes;
  if (!kfs || kfs.length === 0) return clip.gain;
  const sorted = [...kfs].sort((a, b) => a.t - b.t);
  if (tClip <= sorted[0].t) return sorted[0].v;
  for (let i = 1; i < sorted.length; i += 1) {
    if (tClip <= sorted[i].t) {
      const a = sorted[i - 1];
      const b = sorted[i];
      const span = b.t - a.t;
      if (span <= 1e-6) return b.v;
      const k = (tClip - a.t) / span;
      return a.v + (b.v - a.v) * k;
    }
  }
  return sorted[sorted.length - 1].v;
}

/**
 * Writes the clip gain envelope (flat gain or keyframe ramps) onto a gain
 * AudioParam. `whenCtx` is the context time at which clip-local time
 * `offsetInClip` is reached; earlier keyframes are already in the past and
 * skipped, the value at that instant is stamped directly.
 */
export function scheduleClipGain(param: AudioParam, clip: Clip, whenCtx: number, offsetInClip: number): void {
  try {
    param.cancelScheduledValues(0);
  } catch {
    /* some params on old engines refuse cancel at 0 */
  }
  param.setValueAtTime(Math.max(0, gainAt(clip, offsetInClip)), whenCtx);
  const sorted = [...clip.keyframes].sort((a, b) => a.t - b.t);
  for (const kf of sorted) {
    if (kf.t <= offsetInClip + 1e-4) continue;
    param.linearRampToValueAtTime(Math.max(0, kf.v), whenCtx + (kf.t - offsetInClip));
  }
}

// ---------------------------------------------------------------------------
// Live engine
// ---------------------------------------------------------------------------

let shared: AudioEngine | null = null;

export function getEngine(): AudioEngine {
  if (!shared) shared = new AudioEngine();
  return shared;
}

export class AudioEngine {
  ctx: AudioContext | null = null;
  master: GainNode | null = null;
  private buffers = new Map<string, AudioBuffer>();
  private bufferLoads = new Map<string, Promise<AudioBuffer>>();
  private activeSources: AudioBufferSourceNode[] = [];
  private activeNodes: AudioNode[] = [];
  private gen = 0;

  playing = false;
  offset = 0;
  private startCtxTime = 0;

  // Mic monitoring
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private micFx: FxNodes | null = null;
  private micGain: GainNode | null = null;
  private micAnalyser: AnalyserNode | null = null;
  private micLevelBuf: Float32Array | null = null;

  async ctxInit(): Promise<AudioContext> {
    if (!this.ctx) {
      this.ctx = new AudioContext({ sampleRate: SAMPLE_RATE, latencyHint: 'interactive' });
      this.master = this.ctx.createGain();
      this.master.gain.value = 1;
      const limiter = this.ctx.createDynamicsCompressor();
      limiter.threshold.value = -2;
      limiter.knee.value = 0;
      limiter.ratio.value = 20;
      limiter.attack.value = 0.002;
      limiter.release.value = 0.08;
      this.master.connect(limiter);
      limiter.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      try {
        await this.ctx.resume();
      } catch {
        /* resumed on next gesture */
      }
    }
    return this.ctx;
  }

  async decode(asset: Asset): Promise<AudioBuffer> {
    const cached = this.buffers.get(asset.id);
    if (cached) return cached;
    const inflight = this.bufferLoads.get(asset.id);
    if (inflight) return inflight;

    const url = asset.audioUrl || asset.url;
    if (!url) throw new Error(`asset ${asset.name} has no audio source`);
    const promise = (async () => {
      const ctx = await this.ctxInit();
      const res = await fetch(url);
      if (!res.ok) throw new Error(`could not fetch ${asset.name} (${res.status})`);
      const arr = await res.arrayBuffer();
      // decodeAudioData wants a fresh context sample rate; resample happens internally.
      const buf = await ctx.decodeAudioData(arr);
      this.buffers.set(asset.id, buf);
      return buf;
    })();
    this.bufferLoads.set(asset.id, promise);
    try {
      return await promise;
    } finally {
      this.bufferLoads.delete(asset.id);
    }
  }

  getCachedBuffer(assetId: string): AudioBuffer | null {
    return this.buffers.get(assetId) || null;
  }

  invalidate(assetId: string) {
    this.buffers.delete(assetId);
  }

  currentTime(): number {
    if (!this.playing || !this.ctx) return this.offset;
    return this.offset + Math.max(0, this.ctx.currentTime - this.startCtxTime);
  }

  private clearSources() {
    for (const src of this.activeSources) {
      try {
        src.stop();
      } catch {
        /* never started or already ended */
      }
      try {
        src.disconnect();
      } catch {
        /* detached */
      }
    }
    this.activeSources = [];
    for (const node of this.activeNodes) {
      try {
        node.disconnect();
      } catch {
        /* detached */
      }
    }
    this.activeNodes = [];
  }

  stop(): number {
    const at = this.currentTime();
    this.gen += 1;
    this.clearSources();
    this.playing = false;
    this.offset = at;
    return at;
  }

  async start(project: Project, fromTime: number): Promise<void> {
    const ctx = await this.ctxInit();
    this.gen += 1;
    const gen = this.gen;
    this.clearSources();
    this.playing = false;
    this.offset = Math.max(0, fromTime);
    this.startCtxTime = ctx.currentTime + 0.06;

    const assetMap = new Map(project.assets.map((a) => [a.id, a]));
    const trackMap = new Map(project.tracks.map((t) => [t.id, t]));

    const jobs: Promise<void>[] = [];
    for (const clip of project.clips) {
      if (clip.kind !== 'audio') continue;
      if (clip.muted) continue;
      const track = trackMap.get(clip.trackId);
      if (!track || track.muted) continue;
      if (clip.start + clip.duration <= fromTime + 0.0005) continue;
      const asset = clip.assetId ? assetMap.get(clip.assetId) : null;
      if (!asset || !asset.audioUrl) continue;
      jobs.push(this.scheduleClip(ctx, clip, track, asset, fromTime, gen));
    }
    this.playing = true;
    await Promise.all(jobs);
    if (gen !== this.gen) {
      // stopped or superseded while decoding
      this.clearSources();
    }
  }

  private async scheduleClip(
    ctx: AudioContext,
    clip: Clip,
    track: Track,
    asset: Asset,
    fromTime: number,
    gen: number,
  ): Promise<void> {
    let buffer: AudioBuffer;
    try {
      buffer = await this.decode(asset);
    } catch (err) {
      console.warn('[voiceshop] decode failed', asset.name, err);
      return;
    }
    if (gen !== this.gen || !this.master) return;

    const startsLater = clip.start >= fromTime;
    const when = startsLater ? this.startCtxTime + (clip.start - fromTime) : this.startCtxTime;
    const offsetInClip = startsLater ? 0 : fromTime - clip.start;
    const offsetSec = clip.inPoint + offsetInClip;
    const remaining = clip.duration - offsetInClip;
    if (remaining <= 0.001 || offsetSec >= buffer.duration) return;
    const playDuration = Math.min(remaining, buffer.duration - offsetSec);

    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const gain = ctx.createGain();
    scheduleClipGain(gain.gain, clip, when, offsetInClip);
    src.connect(gain);

    let tail: AudioNode = gain;
    if (isFxActive(clip.fx)) {
      try {
        const fx = await createFx(ctx, clip.fx);
        if (gen !== this.gen) return;
        gain.connect(fx.input);
        tail = fx.output;
        this.activeNodes.push(fx.node);
      } catch (err) {
        console.warn('[voiceshop] fx chain failed', err);
      }
    }

    const trackGain = ctx.createGain();
    trackGain.gain.value = Math.max(0, Math.min(1.5, track.volume));
    tail.connect(trackGain);
    trackGain.connect(this.master);

    if (gen !== this.gen) return;
    this.activeSources.push(src);
    this.activeNodes.push(gain, trackGain);
    src.onended = () => {
      try {
        src.disconnect();
      } catch {
        /* already gone */
      }
    };
    try {
      src.start(Math.max(when, ctx.currentTime), offsetSec, playDuration);
    } catch (err) {
      console.warn('[voiceshop] schedule failed', err);
    }
  }

  /** Audition a single clip with its own FX chain, regardless of timeline state. */
  async previewClip(clip: Clip, asset: Asset, fxOverride?: FxChain): Promise<void> {
    const ctx = await this.ctxInit();
    if (this.playing) this.stop();
    this.gen += 1;
    const gen = this.gen;
    this.clearSources();
    let buffer: AudioBuffer;
    try {
      buffer = await this.decode(asset);
    } catch {
      return;
    }
    if (gen !== this.gen || !this.master) return;
    const fxToUse = fxOverride || clip.fx;
    const when = ctx.currentTime + 0.03;
    const offsetSec = Math.max(0, Math.min(buffer.duration - 0.01, clip.inPoint));
    const dur = Math.max(0.05, Math.min(clip.duration, buffer.duration - offsetSec));

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    const gain = ctx.createGain();
    scheduleClipGain(gain.gain, { ...clip, fx: fxToUse }, when, 0);
    src.connect(gain);
    let tail: AudioNode = gain;
    if (isFxActive(fxToUse)) {
      const fx = await createFx(ctx, fxToUse);
      if (gen !== this.gen) return;
      gain.connect(fx.input);
      tail = fx.output;
      this.activeNodes.push(fx.node);
    }
    tail.connect(this.master);
    this.activeSources.push(src);
    this.activeNodes.push(gain);
    src.start(when, offsetSec, dur);
  }

  // -- Microphone -----------------------------------------------------------

  async openMic(deviceId: string): Promise<MediaStream> {
    const ctx = await this.ctxInit();
    this.closeMic();
    const constraints: MediaStreamConstraints = {
      audio: {
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
      },
      video: false,
    };
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.6;
    source.connect(analyser);

    const fx = await createFx(ctx, { ...fxDefaults() });
    const gain = ctx.createGain();
    gain.gain.value = 0; // monitoring is off until the user arms it
    source.connect(fx.input);
    fx.output.connect(gain);
    gain.connect(ctx.destination);

    this.micStream = stream;
    this.micSource = source;
    this.micAnalyser = analyser;
    this.micFx = fx;
    this.micGain = gain;
    this.micLevelBuf = new Float32Array(analyser.fftSize);
    return stream;
  }

  /** Live-update the monitoring chain; `monitor` flips the output gain. */
  updateMonitor(monitor: boolean, fx: FxChain): void {
    if (this.micFx) {
      this.micFx.update(fx);
      const bypassed: FxChain = { ...fx, bypass: true };
      if (!isFxActive(fx)) this.micFx.update(bypassed);
    }
    if (this.micGain) {
      const target = monitor ? 1 : 0;
      this.micGain.gain.setTargetAtTime(target, this.ctx?.currentTime ?? 0, 0.02);
    }
  }

  micLevel(): number {
    if (!this.micAnalyser || !this.micLevelBuf) return 0;
    this.micAnalyser.getFloatTimeDomainData(this.micLevelBuf as Float32Array<ArrayBuffer>);
    let sum = 0;
    for (let i = 0; i < this.micLevelBuf.length; i += 1) {
      const v = this.micLevelBuf[i];
      sum += v * v;
    }
    const rms = Math.sqrt(sum / this.micLevelBuf.length);
    return Math.min(1, rms * 4);
  }

  hasMic(): boolean {
    return Boolean(this.micStream);
  }

  micStreamRef(): MediaStream | null {
    return this.micStream;
  }

  closeMic() {
    if (this.micFx) {
      try {
        this.micFx.node.disconnect();
      } catch {
        /* gone */
      }
    }
    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {
        /* gone */
      }
    }
    if (this.micGain) {
      try {
        this.micGain.disconnect();
      } catch {
        /* gone */
      }
    }
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) track.stop();
    }
    this.micStream = null;
    this.micSource = null;
    this.micFx = null;
    this.micGain = null;
    this.micAnalyser = null;
  }
}

function fxDefaults(): FxChain {
  return {
    preset: 'none',
    pitch: 0,
    formant: 0,
    eqLow: 0,
    eqMid: 0,
    eqHigh: 0,
    denoise: 0,
    robot: 0,
    radio: 0,
    gainDb: 0,
    bypass: true,
  };
}

// ---------------------------------------------------------------------------
// Waveform peaks
// ---------------------------------------------------------------------------

/** Compute a normalised envelope from an AudioBuffer for timeline drawing. */
export function computePeaks(buffer: AudioBuffer, buckets = 1200): number[] {
  const channels = Math.min(2, buffer.numberOfChannels);
  const length = buffer.length;
  const out = new Array<number>(buckets).fill(0);
  const step = length / buckets;
  const data: Float32Array[] = [];
  for (let c = 0; c < channels; c += 1) data.push(buffer.getChannelData(c));
  let max = 0;
  for (let b = 0; b < buckets; b += 1) {
    const from = Math.floor(b * step);
    const to = Math.min(length, Math.floor((b + 1) * step));
    let peak = 0;
    // Stride so 10-minute files do not stall the UI thread.
    const stride = Math.max(1, Math.floor((to - from) / 256));
    for (let i = from; i < to; i += stride) {
      for (let c = 0; c < channels; c += 1) {
        const v = Math.abs(data[c][i]);
        if (v > peak) peak = v;
      }
    }
    out[b] = peak;
    if (peak > max) max = peak;
  }
  if (max > 0.0001) {
    for (let b = 0; b < buckets; b += 1) out[b] = Math.min(1, out[b] / max);
  }
  return out;
}
