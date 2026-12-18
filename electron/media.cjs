'use strict';

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { mediaDir, cacheDir, ensureDir, readSettings } = require('./paths.cjs');

// ---------------------------------------------------------------------------
// Binary resolution
// ---------------------------------------------------------------------------

function unpacked(p) {
  if (!p) return p;
  return p.includes('app.asar') ? p.replace('app.asar', 'app.asar.unpacked') : p;
}

function findOnPath(exe) {
  const dirs = (process.env.PATH || '').split(path.delimiter);
  for (const dir of dirs) {
    if (!dir) continue;
    const candidate = path.join(dir, exe);
    try {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    } catch {
      /* unreadable PATH entry, keep walking */
    }
  }
  return null;
}

let cachedFfmpeg = null;
let cachedFfprobe = null;

function ffmpegPath() {
  if (cachedFfmpeg) return cachedFfmpeg;
  const override = readSettings().ffmpegPath;
  if (override && fs.existsSync(override)) return (cachedFfmpeg = override);

  try {
    const bundled = unpacked(require('ffmpeg-static'));
    if (bundled && fs.existsSync(bundled)) return (cachedFfmpeg = bundled);
  } catch {
    /* optional dependency, fall through */
  }
  const system = findOnPath(process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
  if (system) return (cachedFfmpeg = system);
  throw new Error('ffmpeg not found. Set a path in Settings → Tools.');
}

function ffprobePath() {
  if (cachedFfprobe) return cachedFfprobe;
  const override = readSettings().ffprobePath;
  if (override && fs.existsSync(override)) return (cachedFfprobe = override);

  try {
    const mod = require('ffprobe-static');
    const bundled = unpacked(mod.path || mod);
    if (bundled && fs.existsSync(bundled)) return (cachedFfprobe = bundled);
  } catch {
    /* optional dependency, fall through */
  }
  const system = findOnPath(process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
  if (system) return (cachedFfprobe = system);
  throw new Error('ffprobe not found. Set a path in Settings → Tools.');
}

function toolsStatus() {
  const status = { ffmpeg: null, ffprobe: null, error: null };
  try {
    status.ffmpeg = ffmpegPath();
  } catch (err) {
    status.error = err.message;
  }
  try {
    status.ffprobe = ffprobePath();
  } catch (err) {
    status.error = status.error || err.message;
  }
  return status;
}

// ---------------------------------------------------------------------------
// Probing
// ---------------------------------------------------------------------------

function probe(file) {
  return new Promise((resolve, reject) => {
    const args = [
      '-v', 'error',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      file,
    ];
    execFile(ffprobePath(), args, { maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
      if (err) return reject(new Error(`ffprobe failed: ${err.message}`));
      try {
        const data = JSON.parse(stdout || '{}');
        const streams = data.streams || [];
        const video = streams.find((s) => s.codec_type === 'video');
        const audio = streams.find((s) => s.codec_type === 'audio');
        let fps = 30;
        if (video && video.r_frame_rate) {
          const [num, den] = video.r_frame_rate.split('/').map(Number);
          if (num && den) fps = num / den;
        }
        resolve({
          duration: Number(data.format?.duration || video?.duration || 0) || 0,
          width: video ? Number(video.width) : 0,
          height: video ? Number(video.height) : 0,
          fps: Math.round(fps * 1000) / 1000,
          hasVideo: Boolean(video),
          hasAudio: Boolean(audio),
          videoCodec: video?.codec_name || null,
          audioCodec: audio?.codec_name || null,
          sampleRate: audio ? Number(audio.sample_rate) : 0,
          channels: audio ? Number(audio.channels) : 0,
          formatName: data.format?.format_name || null,
        });
      } catch (parseErr) {
        reject(new Error(`ffprobe parse error: ${parseErr.message}`));
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Running ffmpeg
// ---------------------------------------------------------------------------

function runFfmpeg(args, onProgress) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegPath(), args, { windowsHide: true });
    let stderr = '';
    let stdout = '';
    let cancelled = false;

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
      if (!onProgress) return;
      const matches = stdout.match(/out_time_ms=(\d+)/g);
      if (matches && matches.length) {
        const last = matches[matches.length - 1].split('=')[1];
        onProgress(Number(last) / 1_000_000);
      }
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 400_000) stderr = stderr.slice(-200_000);
    });
    child.on('error', (err) => reject(new Error(`ffmpeg spawn failed: ${err.message}`)));
    child.on('close', (code) => {
      if (cancelled) return reject(new Error('cancelled'));
      if (code !== 0) {
        const tail = stderr.split('\n').filter(Boolean).slice(-6).join('\n');
        return reject(new Error(`ffmpeg exited ${code}\n${tail}`));
      }
      resolve({ stdout, stderr });
    });

    child.on('kill', () => {
      cancelled = true;
    });
    runFfmpeg.current = child;
  });
}

function cancelRender() {
  const child = runFfmpeg.current;
  if (!child) return false;
  runFfmpeg.current = null;
  try {
    child.kill('SIGKILL');
  } catch {
    /* already gone */
  }
  return true;
}

// ---------------------------------------------------------------------------
// Import pipeline
// ---------------------------------------------------------------------------

const VIDEO_EXT = new Set(['.mp4', '.mov', '.mkv', '.webm', '.avi', '.m4v']);
const AUDIO_EXT = new Set(['.wav', '.mp3', '.m4a', '.aac', '.flac', '.ogg', '.opus']);
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp']);

function hashFile(file) {
  const hash = crypto.createHash('sha1');
  const fd = fs.openSync(file, 'r');
  const buf = Buffer.allocUnsafe(1024 * 1024);
  try {
    let bytes = 0;
    while (bytes < 64 * 1024 * 1024) {
      const read = fs.readSync(fd, buf, 0, buf.length, null);
      if (read <= 0) break;
      hash.update(buf.subarray(0, read));
      bytes += read;
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex').slice(0, 16);
}

async function extractAudioWav(source, outWav) {
  const args = [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-i', source,
    '-vn',
    '-ac', '2',
    '-ar', '48000',
    '-c:a', 'pcm_s16le',
    outWav,
  ];
  await runFfmpeg(args);
  return outWav;
}

async function makeThumb(source, outJpg, atSeconds) {
  const args = [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-ss', String(Math.max(0, atSeconds || 0)),
    '-i', source,
    '-frames:v', '1',
    '-vf', 'scale=320:-2',
    outJpg,
  ];
  await runFfmpeg(args);
  return outJpg;
}

/**
 * Copy a user-picked file into the app media store and derive everything the
 * timeline needs: probe metadata, a 48k stereo WAV for the audio engine, and a
 * thumbnail for the media pool.
 */
async function importMedia(sourcePath) {
  const abs = path.resolve(sourcePath);
  if (!fs.existsSync(abs)) throw new Error(`file missing: ${abs}`);

  const ext = path.extname(abs).toLowerCase();
  const kind = VIDEO_EXT.has(ext) ? 'video' : AUDIO_EXT.has(ext) ? 'audio' : IMAGE_EXT.has(ext) ? 'image' : null;
  if (!kind) throw new Error(`unsupported file type: ${ext || '(none)'}`);

  const info = await probe(abs).catch(() => ({
    duration: 0, width: 0, height: 0, fps: 30, hasVideo: kind === 'video', hasAudio: kind !== 'image',
  }));

  const digest = hashFile(abs);
  const dir = mediaDir();
  const stored = path.join(dir, `${digest}${ext}`);
  if (!fs.existsSync(stored)) fs.copyFileSync(abs, stored);

  let audioWav = null;
  if (info.hasAudio) {
    const wavPath = path.join(dir, `${digest}.wav`);
    if (!fs.existsSync(wavPath)) {
      try {
        await extractAudioWav(stored, wavPath);
      } catch {
        audioWav = null;
      }
    }
    if (fs.existsSync(wavPath)) audioWav = wavPath;
  }

  let thumb = null;
  if (info.hasVideo) {
    const thumbPath = path.join(dir, `${digest}.thumb.jpg`);
    if (!fs.existsSync(thumbPath)) {
      try {
        await makeThumb(stored, thumbPath, Math.min(1, (info.duration || 2) / 3));
      } catch {
        thumb = null;
      }
    }
    if (fs.existsSync(thumbPath)) thumb = thumbPath;
  }

  return {
    id: `asset_${digest}`,
    name: path.basename(abs),
    kind: kind === 'image' ? 'video' : kind,
    path: stored,
    audioPath: audioWav,
    thumbPath: thumb,
    duration: info.duration || 0,
    width: info.width || 0,
    height: info.height || 0,
    fps: info.fps || 30,
    hasAudio: Boolean(info.hasAudio),
    hasVideo: Boolean(info.hasVideo),
    origin: abs,
  };
}

async function saveRecording(buffer, name) {
  const dir = mediaDir();
  const stamp = Date.now().toString(36);
  const raw = path.join(dir, `rec_${stamp}.webm`);
  fs.writeFileSync(raw, Buffer.from(buffer));
  const wav = path.join(dir, `rec_${stamp}.wav`);
  await extractAudioWav(raw, wav);
  const info = await probe(wav);
  try {
    fs.unlinkSync(raw);
  } catch {
    /* keep the webm if the FS says no */
  }
  return {
    id: `asset_rec_${stamp}`,
    name: name || `Take ${new Date().toLocaleTimeString()}`,
    kind: 'audio',
    path: wav,
    audioPath: wav,
    thumbPath: null,
    duration: info.duration || 0,
    width: 0,
    height: 0,
    fps: 30,
    hasAudio: true,
    hasVideo: false,
  };
}

// ---------------------------------------------------------------------------
// Party asset transfer — bytes arriving from a teammate
// ---------------------------------------------------------------------------

/** Does this machine already hold the bytes for an asset id? */
function locate(assetId) {
  const safeId = String(assetId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
  if (!safeId) return null;
  let entries;
  try {
    entries = fs.readdirSync(mediaDir());
  } catch {
    return null;
  }
  const keys = [safeId];
  if (/^asset_/.test(safeId)) keys.push(safeId.slice('asset_'.length));
  const matches = entries.filter((f) => keys.some((k) => f.startsWith(`${k}.`)));
  if (!matches.length) return null;
  const wav = matches.find((f) => f.toLowerCase().endsWith('.wav')) || null;
  const thumb = matches.find((f) => /\.thumb\.(jpe?g|png)$/i.test(f)) || null;
  const main = matches.find((f) => !/\.thumb\.(jpe?g|png)$/i.test(f) && f !== wav) || wav;
  if (!main) return null;
  const dir = mediaDir();
  return {
    id: safeId,
    path: path.join(dir, main),
    audioPath: wav ? path.join(dir, wav) : null,
    thumbPath: thumb ? path.join(dir, thumb) : null,
  };
}

async function saveReceived(assetId, name, buffer) {
  if (!buffer || !buffer.length) throw new Error('empty transfer');
  const safeId = String(assetId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
  if (!safeId) throw new Error('missing asset id');
  const label = String(name || 'teammate audio').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80) || 'teammate audio';
  const ext = path.extname(label).toLowerCase();
  const keepExt = AUDIO_EXT.has(ext) || VIDEO_EXT.has(ext) ? ext : '.wav';

  const dir = mediaDir();
  const stored = path.join(dir, `${safeId}${keepExt}`);
  fs.writeFileSync(stored, Buffer.from(buffer));

  const info = await probe(stored).catch(() => ({
    duration: 0, width: 0, height: 0, fps: 30, hasAudio: true, hasVideo: false,
  }));

  let audioWav = null;
  if (info.hasAudio) {
    const wavPath = path.join(dir, `${safeId}.wav`);
    if (!fs.existsSync(wavPath)) {
      try {
        await extractAudioWav(stored, wavPath);
      } catch {
        audioWav = null;
      }
    }
    if (fs.existsSync(wavPath)) audioWav = wavPath;
  }

  return {
    id: safeId,
    name: label,
    kind: info.hasVideo ? 'video' : 'audio',
    path: stored,
    audioPath: audioWav,
    thumbPath: null,
    duration: info.duration || 0,
    width: info.width || 0,
    height: info.height || 0,
    fps: info.fps || 30,
    hasAudio: Boolean(info.hasAudio),
    hasVideo: Boolean(info.hasVideo),
  };
}

// ---------------------------------------------------------------------------
// Party asset transfer — multi-file streaming (video / audio)
// ---------------------------------------------------------------------------

const incomingJobs = new Map();

function safeAssetId(assetId) {
  return String(assetId || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 80);
}

function safeFileName(name, fallback = 'teammate media') {
  return String(name || fallback).replace(/[\\/:*?"<>|]/g, '_').trim().slice(0, 120) || fallback;
}

function incomingRoot() {
  return ensureDir(path.join(cacheDir(), 'incoming'));
}

/** Start buffering a teammate's asset. kinds: array of 'video' | 'audio'. */
function receiveBegin(assetId, name, kinds) {
  const id = safeAssetId(assetId);
  if (!id) throw new Error('missing asset id');
  const dir = path.join(incomingRoot(), id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  const label = safeFileName(name);
  const paths = {};
  for (const kind of kinds || []) {
    if (kind === 'video') {
      const ext = VIDEO_EXT.has(path.extname(label).toLowerCase()) ? path.extname(label).toLowerCase() : '.mp4';
      paths.video = path.join(dir, `video${ext}`);
      fs.writeFileSync(paths.video, Buffer.alloc(0));
    } else if (kind === 'audio') {
      paths.audio = path.join(dir, 'audio.wav');
      fs.writeFileSync(paths.audio, Buffer.alloc(0));
    }
  }
  incomingJobs.set(id, { dir, name: label, paths });
  return true;
}

function receiveChunk(assetId, kind, bytes) {
  const job = incomingJobs.get(safeAssetId(assetId));
  if (!job) return false;
  const target = job.paths[kind];
  if (!target) return false;
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  fs.appendFileSync(target, buf);
  return true;
}

async function receiveFinish(assetId) {
  const id = safeAssetId(assetId);
  const job = incomingJobs.get(id);
  if (!job) throw new Error('no incoming transfer for that asset');
  incomingJobs.delete(id);
  try {
    const dir = mediaDir();
    const videoOk = job.paths.video && fs.existsSync(job.paths.video) && fs.statSync(job.paths.video).size > 0;
    const audioOk = job.paths.audio && fs.existsSync(job.paths.audio) && fs.statSync(job.paths.audio).size > 0;
    if (!videoOk && !audioOk) throw new Error('received transfer was empty');

    let mainPath;
    let mainExt;
    if (videoOk) {
      mainExt = path.extname(job.paths.video);
      mainPath = path.join(dir, `${id}${mainExt}`);
      fs.copyFileSync(job.paths.video, mainPath);
    } else {
      mainExt = '.wav';
      mainPath = path.join(dir, `${id}.wav`);
      fs.copyFileSync(job.paths.audio, mainPath);
    }

    const info = await probe(mainPath).catch(() => ({
      duration: 0, width: 0, height: 0, fps: 30, hasAudio: true, hasVideo: videoOk,
    }));

    let audioWav = null;
    if (info.hasAudio) {
      if (mainExt === '.wav') {
        audioWav = mainPath;
      } else {
        const wavPath = path.join(dir, `${id}.wav`);
        if (!fs.existsSync(wavPath)) {
          try {
            await extractAudioWav(mainPath, wavPath);
          } catch {
            audioWav = null;
          }
        }
        if (fs.existsSync(wavPath)) audioWav = wavPath;
      }
    }

    let thumb = null;
    if (info.hasVideo) {
      const thumbPath = path.join(dir, `${id}.thumb.jpg`);
      if (!fs.existsSync(thumbPath)) {
        try {
          await makeThumb(mainPath, thumbPath, Math.min(1, (info.duration || 2) / 3));
        } catch {
          thumb = null;
        }
      }
      if (fs.existsSync(thumbPath)) thumb = thumbPath;
    }

    return {
      id,
      name: job.name,
      kind: info.hasVideo ? 'video' : 'audio',
      path: mainPath,
      audioPath: audioWav,
      thumbPath: thumb,
      duration: info.duration || 0,
      width: info.width || 0,
      height: info.height || 0,
      fps: info.fps || 30,
      hasAudio: Boolean(info.hasAudio),
      hasVideo: Boolean(info.hasVideo),
    };
  } finally {
    try {
      fs.rmSync(job.dir, { recursive: true, force: true });
    } catch {
      /* best effort cleanup */
    }
  }
}

/** Slice of an asset's local file, for streaming it to a teammate. */
function readChunk(assetId, kind, offset, length) {
  const loc = locate(assetId);
  if (!loc) throw new Error('asset not found on disk');
  const file = kind === 'audio' ? loc.audioPath : loc.path;
  if (!file || !fs.existsSync(file)) throw new Error('asset file missing');
  const size = fs.statSync(file).size;
  const start = Math.max(0, Math.min(size, Number(offset) || 0));
  const len = Math.max(0, Math.min(256 * 1024, Number(length) || 0, size - start));
  const out = Buffer.alloc(len);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, out, 0, len, start);
  } finally {
    fs.closeSync(fd);
  }
  return { data: out, size, eof: start + len >= size };
}

function fileSize(assetId, kind) {
  const loc = locate(assetId);
  if (!loc) return 0;
  const file = kind === 'audio' ? loc.audioPath : loc.path;
  try {
    return file ? fs.statSync(file).size : 0;
  } catch {
    return 0;
  }
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

const X264_PRESETS = new Set([
  'ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow',
]);

function normaliseVideoClips(clips) {
  return (clips || [])
    .filter((c) => c && c.duration > 0.001)
    .map((c) => ({
      path: c.path || null,
      gap: Boolean(c.gap),
      inPoint: Math.max(0, Number(c.inPoint) || 0),
      duration: Math.max(0.001, Number(c.duration) || 0),
    }));
}

function buildFilterGraph(videoClips, { width, height, fps }) {
  const W = Math.round(width);
  const H = Math.round(height);
  const F = Number(fps) || 30;
  const inputs = [];
  const chains = [];
  let inputIndex = 0;

  videoClips.forEach((clip, i) => {
    if (clip.gap || !clip.path) {
      inputs.push([
        '-f', 'lavfi',
        '-t', clip.duration.toFixed(3),
        '-i', `color=c=black:s=${W}x${H}:r=${F}`,
      ]);
      chains.push(
        `[${inputIndex}:v]trim=duration=${clip.duration.toFixed(3)},setpts=PTS-STARTPTS,setsar=1,fps=${F}[v${i}]`,
      );
    } else {
      inputs.push(['-i', clip.path]);
      chains.push(
        `[${inputIndex}:v]trim=start=${clip.inPoint.toFixed(3)}:end=${(clip.inPoint + clip.duration).toFixed(3)},` +
          `setpts=PTS-STARTPTS,scale=${W}:${H}:force_original_aspect_ratio=decrease,` +
          `pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=${F}[v${i}]`,
      );
    }
    inputIndex += 1;
  });

  const concatInputs = videoClips.map((_, i) => `[v${i}]`).join('');
  const graph = `${chains.join(';')};${concatInputs}concat=n=${videoClips.length}:v=1:a=0[vout]`;
  return { graph, inputs, audioInputIndex: inputIndex };
}

async function exportRender(options, onProgress) {
  const {
    videoClips = [],
    audioWav,
    output,
    width = 1920,
    height = 1080,
    fps = 30,
    crf = 20,
    bitrate = '',
    preset = 'medium',
    duration = 0,
    audioOnly = false,
  } = options || {};

  if (!output) throw new Error('no output path');
  fs.mkdirSync(path.dirname(output), { recursive: true });

  const safePreset = X264_PRESETS.has(preset) ? preset : 'medium';
  const clips = normaliseVideoClips(videoClips);
  const totalDuration = duration || clips.reduce((a, c) => a + c.duration, 0);

  const report = (seconds) => {
    if (!onProgress || !totalDuration) return;
    onProgress(Math.max(0, Math.min(1, seconds / totalDuration)));
  };

  if (audioOnly || clips.length === 0) {
    if (!audioWav) throw new Error('nothing to render: no audio mix and no video clips');
    const ext = path.extname(output).toLowerCase();
    const codec = ext === '.wav' ? ['-c:a', 'pcm_s16le'] : ['-c:a', 'aac', '-b:a', '256k'];
    const args = ['-y', '-hide_banner', '-progress', 'pipe:1', '-nostats', '-i', audioWav, ...codec, output];
    await runFfmpeg(args, report);
    return { output, duration: totalDuration };
  }

  if (!audioWav) throw new Error('missing rendered audio mix');

  const { graph, inputs, audioInputIndex } = buildFilterGraph(clips, { width, height, fps });
  const args = ['-y', '-hide_banner', '-progress', 'pipe:1', '-nostats'];
  for (const chunk of inputs) args.push(...chunk);
  args.push('-i', audioWav);
  args.push('-filter_complex', graph);
  args.push('-map', '[vout]');
  args.push('-map', `${audioInputIndex}:a:0`);
  args.push('-c:v', 'libx264', '-preset', safePreset, '-pix_fmt', 'yuv420p');
  if (bitrate) {
    const kbps = parseInt(String(bitrate), 10) || 8000;
    args.push('-b:v', `${kbps}k`, '-maxrate', `${kbps}k`, '-bufsize', `${kbps * 2}k`);
  } else {
    args.push('-crf', String(Math.max(0, Math.min(51, Number(crf) || 20))));
  }
  args.push('-c:a', 'aac', '-b:a', '256k', '-ar', '48000');
  args.push('-movflags', '+faststart', '-shortest', output);

  await runFfmpeg(args, report);
  return { output, duration: totalDuration };
}

module.exports = {
  toolsStatus,
  ffmpegPath,
  ffprobePath,
  probe,
  importMedia,
  saveRecording,
  saveReceived,
  locate,
  receiveBegin,
  receiveChunk,
  receiveFinish,
  readChunk,
  fileSize,
  exportRender,
  cancelRender,
  extractAudioWav,
};
