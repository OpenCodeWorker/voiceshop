import type { Asset, Clip, Project, Track } from '../types';
import { SAMPLE_RATE, createFx, ensureFxModule, getEngine, scheduleClipGain } from './engine';
import { isFxActive } from './presets';
import { projectDuration } from '../state/project';

export interface MixOptions {
  ducking: boolean;
  duckDb: number; // negative, e.g. -14
  masterGain: number; // linear, e.g. 1
  mixOriginal: boolean;
  mixVoice: boolean;
}

export const DEFAULT_MIX_OPTIONS: MixOptions = {
  ducking: true,
  duckDb: -14,
  masterGain: 1,
  mixOriginal: true,
  mixVoice: true,
};

function clipBelongsToMix(clip: Clip, track: Track, opts: MixOptions): boolean {
  if (clip.kind !== 'audio' || clip.muted || track.muted) return false;
  if (track.kind === 'original') return opts.mixOriginal;
  if (track.kind === 'voice') return opts.mixVoice;
  return false;
}

/** Sum every audio clip in the project (optionally filtered) at timeline time 0. */
async function renderTracks(
  project: Project,
  duration: number,
  filter: (clip: Clip, track: Track) => boolean,
  duckCurve: Float32Array | null,
  duckWindowSec: number,
): Promise<AudioBuffer> {
  const sr = SAMPLE_RATE;
  const length = Math.max(1, Math.ceil((duration + 0.3) * sr));
  const ctx = new OfflineAudioContext(2, length, sr);
  await ensureFxModule(ctx);

  const master = ctx.createGain();
  master.gain.value = 1;
  master.connect(ctx.destination);

  const assetMap = new Map<string, Asset>(project.assets.map((a) => [a.id, a]));
  const trackMap = new Map<string, Track>(project.tracks.map((t) => [t.id, t]));
  const engine = getEngine();

  for (const clip of project.clips) {
    const track = trackMap.get(clip.trackId);
    if (!track) continue;
    if (!filter(clip, track)) continue;
    const asset = clip.assetId ? assetMap.get(clip.assetId) : null;
    if (!asset || !asset.audioUrl) continue;

    let buffer: AudioBuffer;
    try {
      buffer = await engine.decode(asset);
    } catch {
      continue;
    }

    const offsetSec = Math.max(0, Math.min(buffer.duration - 0.001, clip.inPoint));
    const playDuration = Math.min(clip.duration, buffer.duration - offsetSec);
    if (playDuration <= 0.002) continue;

    const src = ctx.createBufferSource();
    src.buffer = buffer;

    const clipGain = ctx.createGain();
    scheduleClipGain(clipGain.gain, clip, clip.start, 0);
    src.connect(clipGain);
    let tail: AudioNode = clipGain;

    const needsDuck = duckCurve && track.kind === 'original';
    if (needsDuck) {
      const duck = ctx.createGain();
      const curve = new Float32Array(Math.max(2, Math.ceil(playDuration / duckWindowSec) + 1));
      for (let i = 0; i < curve.length; i += 1) {
        const tTimeline = clip.start + (i * playDuration) / (curve.length - 1);
        const idx = Math.max(0, Math.min(duckCurve!.length - 1, Math.round(tTimeline / duckWindowSec)));
        curve[i] = duckCurve![idx];
      }
      try {
        duck.gain.setValueCurveAtTime(curve, clip.start, Math.max(0.01, playDuration));
      } catch {
        duck.gain.value = curve[0];
      }
      tail.connect(duck);
      tail = duck;
    }

    if (isFxActive(clip.fx)) {
      try {
        const fx = await createFx(ctx, clip.fx);
        tail.connect(fx.input);
        tail = fx.output;
      } catch {
        /* render without the chain rather than lose the take */
      }
    }

    const trackGain = ctx.createGain();
    trackGain.gain.value = Math.max(0, Math.min(1.5, track.volume));
    tail.connect(trackGain);
    trackGain.connect(master);

    src.start(clip.start, offsetSec, playDuration);
  }

  return ctx.startRendering();
}

/**
 * Builds the ducking gain curve from the voiceover-only render. Attack is
 * fast (the voice should push the original audio down immediately), release
 * slow (the original should breathe back in, not pump).
 */
async function buildDuckCurve(
  project: Project,
  duration: number,
  duckDb: number,
  windowSec = 0.02,
): Promise<Float32Array> {
  const voice = await renderTracks(
    project,
    duration,
    (clip, track) => clipBelongsToMix(clip, track, { ...DEFAULT_MIX_OPTIONS, mixOriginal: false, mixVoice: true }) && track.kind === 'voice',
    null,
    windowSec,
  );

  const sr = voice.sampleRate;
  const frames = voice.length;
  const step = Math.max(1, Math.floor(windowSec * sr));
  const steps = Math.ceil(frames / step) + 1;
  const curve = new Float32Array(steps).fill(1);
  const left = voice.getChannelData(0);
  const right = voice.numberOfChannels > 1 ? voice.getChannelData(1) : left;

  const threshold = 0.012;
  const range = 0.045;
  let env = 0;
  for (let s = 0; s < steps; s += 1) {
    const from = s * step;
    const to = Math.min(frames, from + step);
    let sum = 0;
    for (let i = from; i < to; i += 1) {
      const l = left[i];
      const r = right[i];
      sum += l * l + r * r;
    }
    const rms = Math.sqrt(sum / Math.max(1, (to - from) * 2));
    const raw = Math.max(0, Math.min(1, (rms - threshold) / range));
    const coeff = raw > env ? 0.55 : 0.12;
    env += (raw - env) * coeff;
    curve[s] = Math.pow(10, (duckDb * env) / 20);
  }
  return curve;
}

export async function renderMix(project: Project, opts: MixOptions): Promise<{ wav: ArrayBuffer; duration: number }> {
  const duration = Math.max(0.05, projectDuration(project));
  const windowSec = 0.02;

  const voicePresent = project.clips.some((c) => {
    if (c.kind !== 'audio' || c.muted) return false;
    const track = project.tracks.find((t) => t.id === c.trackId);
    return track?.kind === 'voice' && !track.muted;
  });
  const originalPresent = project.clips.some((c) => {
    if (c.kind !== 'audio' || c.muted) return false;
    const track = project.tracks.find((t) => t.id === c.trackId);
    return track?.kind === 'original' && !track.muted;
  });

  const duckCurve =
    opts.ducking && voicePresent && originalPresent
      ? await buildDuckCurve(project, duration, opts.duckDb, windowSec)
      : null;

  const mixed = await renderTracks(
    project,
    duration,
    (clip, track) => clipBelongsToMix(clip, track, opts),
    duckCurve,
    windowSec,
  );

  if (opts.masterGain !== 1) {
    for (let c = 0; c < mixed.numberOfChannels; c += 1) {
      const data = mixed.getChannelData(c);
      const g = opts.masterGain;
      for (let i = 0; i < data.length; i += 1) data[i] = Math.max(-1, Math.min(1, data[i] * g));
    }
  }

  return { wav: encodeWav(mixed), duration };
}

export function encodeWav(buffer: AudioBuffer): ArrayBuffer {
  const channels = Math.min(2, buffer.numberOfChannels);
  const frames = buffer.length;
  const sampleRate = buffer.sampleRate;
  const bytesPerSample = 2;
  const blockAlign = channels * bytesPerSample;
  const dataSize = frames * blockAlign;
  const out = new ArrayBuffer(44 + dataSize);
  const view = new DataView(out);

  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(view, 8, 'WAVE');
  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeString(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  const chans: Float32Array[] = [];
  for (let c = 0; c < channels; c += 1) chans.push(buffer.getChannelData(c));
  let offset = 44;
  for (let i = 0; i < frames; i += 1) {
    for (let c = 0; c < channels; c += 1) {
      const s = Math.max(-1, Math.min(1, chans[c][i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      offset += 2;
    }
  }
  return out;
}

function writeString(view: DataView, offset: number, text: string) {
  for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
}

/**
 * Flatten the video track into the trim/concat list FFmpeg needs, filling
 * gaps between clips with black so the final render matches timeline time.
 */
export function buildVideoClipList(project: Project): { path: string; inPoint: number; duration: number; gap?: boolean }[] {
  const assetMap = new Map(project.assets.map((a) => [a.id, a]));
  const videoTrackIds = new Set(project.tracks.filter((t) => t.kind === 'video' && !t.muted).map((t) => t.id));
  const clips = project.clips
    .filter((c) => c.kind === 'video' && !c.muted && videoTrackIds.has(c.trackId))
    .sort((a, b) => a.start - b.start);

  const list: { path: string; inPoint: number; duration: number; gap?: boolean }[] = [];
  let cursor = 0;
  for (const clip of clips) {
    const asset = clip.assetId ? assetMap.get(clip.assetId) : null;
    if (!asset || !asset.path) continue;
    if (clip.start > cursor + 0.01) {
      list.push({ path: '', inPoint: 0, duration: clip.start - cursor, gap: true });
    }
    const start = Math.max(clip.start, cursor);
    const trimHead = start - clip.start;
    const duration = clip.duration - trimHead;
    if (duration > 0.01) {
      list.push({ path: asset.path, inPoint: clip.inPoint + trimHead, duration });
      cursor = start + duration;
    }
  }
  return list;
}
