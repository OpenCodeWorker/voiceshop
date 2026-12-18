'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { spawn, execFileSync } = require('node:child_process');
const paths = require('./paths.cjs');

/**
 * Video downloader: pulls yt-dlp from GitHub releases on first use, then runs
 * it against a link or a playlist with FFmpeg merging to MP4, up to 4K.
 *
 * Progress lines are parsed from yt-dlp's `--newline` output and forwarded to
 * the renderer; finished files are imported into the media store so they land
 * in the pool exactly like a hand-picked file.
 */

const YTDLP_URLS = {
  win32: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe',
};

const QUALITY_FORMATS = {
  best: 'bv*+ba/b',
  '2160': 'bv*[height<=2160]+ba/b[height<=2160]/b',
  '1440': 'bv*[height<=1440]+ba/b[height<=1440]/b',
  '1080': 'bv*[height<=1080]+ba/b[height<=1080]/b',
  '720': 'bv*[height<=720]+ba/b[height<=720]/b',
  '480': 'bv*[height<=480]+ba/b[height<=480]/b',
};

const VIDEO_EXT = new Set(['.mp4', '.mkv', '.mov', '.webm', '.m4v', '.avi', '.ts', '.flv', '.3gp']);

let activeJob = null;

function toolsDir() {
  return paths.ensureDir(path.join(paths.userDataDir(), 'tools'));
}

function ytDlpPath() {
  const override = (paths.readSettings().ytDlpPath || '').trim();
  if (override && fs.existsSync(override)) return override;
  const exe = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
  return path.join(toolsDir(), exe);
}

async function ensureYtDlp(onLine) {
  const dest = ytDlpPath();
  if (fs.existsSync(dest) && fs.statSync(dest).size > 512 * 1024) return dest;
  const url = YTDLP_URLS[process.platform];
  if (!url) throw new Error('Automatic yt-dlp download is only wired for Windows. Set ytDlpPath in Settings → Tools.');
  if (onLine) onLine('Fetching the downloader engine from GitHub (one time, ~17 MB)…');
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`Could not fetch yt-dlp (HTTP ${res.status}).`);
  const total = Number(res.headers.get('content-length')) || 0;
  const tmp = `${dest}.part`;
  const handle = fs.openSync(tmp, 'w');
  let received = 0;
  let lastPct = -1;
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      fs.writeSync(handle, Buffer.from(value));
      received += value.length;
      if (total && onLine) {
        const pct = Math.floor((received / total) * 100);
        if (pct !== lastPct && pct % 10 === 0) {
          lastPct = pct;
          onLine(`Downloading yt-dlp engine… ${pct}%`);
        }
      }
    }
  } finally {
    fs.closeSync(handle);
  }
  fs.renameSync(tmp, dest);
  return dest;
}

function parseLine(line, state) {
  let m = /\[download\]\s+Downloading item (\d+) of (\d+)/.exec(line);
  if (m) {
    state.item = Number(m[1]);
    state.items = Number(m[2]);
    return { stage: 'item', item: state.item, items: state.items };
  }
  m = /\[download\]\s+(\d+(?:\.\d+)?)%(?:\s+of\s+~?\s*([\d.]+)([KMGT]i?B))?/.exec(line);
  if (m) {
    state.percent = Number(m[1]);
    return { stage: 'download', percent: state.percent, item: state.item, items: state.items, size: m[2] ? `${m[2]}${m[3]}` : undefined };
  }
  if (/^\[Merger\]|^\[VideoRemuxer\]/.test(line)) {
    return { stage: 'merge', percent: 100, item: state.item, items: state.items };
  }
  if (/^\[ExtractAudio\]|^\[FixupM3u8\]|^\[FixupM4a\]/.test(line)) {
    return { stage: 'post', percent: 100, item: state.item, items: state.items };
  }
  return null;
}

function killTree(pid) {
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      /* already gone */
    }
  } else {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
}

function cancelDownload() {
  if (!activeJob) return false;
  activeJob.cancelled = true;
  killTree(activeJob.proc.pid);
  return true;
}

/**
 * @param {{ url: string, quality?: string, playlist?: boolean }} options
 * @param {(progress: object) => void} emit
 * @param {() => Promise<Array<object>>} importFile  media.importMedia bound by main
 */
async function downloadVideo(options, emit, importFile) {
  const url = String(options.url || '').trim();
  if (!/^https?:\/\//i.test(url)) throw new Error('Paste a full http(s) link.');
  if (activeJob) throw new Error('A download is already running. Cancel it or wait for it to finish.');

  const ytdlp = await ensureYtDlp((text) => emit({ stage: 'engine', text }));
  const ffmpeg = require('./media.cjs').ffmpegPath();
  const ffmpegDir = path.dirname(ffmpeg);

  const jobDir = path.join(paths.cacheDir(), 'downloads', `job-${Date.now().toString(36)}`);
  fs.mkdirSync(jobDir, { recursive: true });

  const format = QUALITY_FORMATS[String(options.quality || '2160')] || QUALITY_FORMATS['2160'];
  const template = path.join(jobDir, '%(playlist_index|00)s - %(title).100B [%(id)s].%(ext)s');
  const args = [
    '--newline',
    '--no-warnings',
    '--no-color',
    '--windows-filenames',
    '--merge-output-format', 'mp4',
    '--ffmpeg-location', ffmpegDir,
    '-f', format,
    '-o', template,
    options.playlist === false ? '--no-playlist' : '--yes-playlist',
    '--', url,
  ];

  const state = { item: 0, items: 0, percent: 0 };
  const tail = [];
  const job = { proc: null, cancelled: false };
  activeJob = job;

  try {
    await new Promise((resolve, reject) => {
      const proc = spawn(ytdlp, args, { windowsHide: true });
      job.proc = proc;
      let buffer = '';
      const onChunk = (chunk) => {
        buffer += chunk.toString('utf8');
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() || '';
        for (const raw of lines) {
          const line = raw.trim();
          if (!line) continue;
          tail.push(line);
          if (tail.length > 30) tail.shift();
          const parsed = parseLine(line, state);
          if (parsed) emit({ ...parsed, text: line });
          else if (/^\[(youtube|info|generic|download)\]/i.test(line)) emit({ stage: 'log', text: line, item: state.item, items: state.items });
        }
      };
      proc.stdout.on('data', onChunk);
      proc.stderr.on('data', onChunk);
      proc.on('error', (err) => reject(new Error(`Could not start yt-dlp: ${err.message}`)));
      proc.on('close', (code) => {
        if (job.cancelled) {
          reject(new Error('Download cancelled.'));
        } else if (code === 0) {
          resolve();
        } else {
          const reason = tail.filter((l) => /^ERROR/i.test(l)).join(' ') || tail.slice(-2).join(' ');
          reject(new Error(reason || `yt-dlp exited with code ${code}.`));
        }
      });
    });

    emit({ stage: 'import', text: 'Importing into the media pool…', item: state.items || 1, items: state.items || 1 });
    const files = fs
      .readdirSync(jobDir)
      .filter((f) => VIDEO_EXT.has(path.extname(f).toLowerCase()) || /\.(wav|m4a|mp3|opus|aac|flac|ogg)$/i.test(f))
      .filter((f) => !/\.part$/i.test(f))
      .sort();
    if (!files.length) throw new Error('yt-dlp finished but produced no media files.');

    const assets = [];
    for (const file of files) {
      try {
        assets.push(await importFile(path.join(jobDir, file)));
      } catch (err) {
        emit({ stage: 'log', text: `Skipped ${file}: ${err.message}` });
      }
    }
    return assets;
  } finally {
    if (activeJob === job) activeJob = null;
    try {
      fs.rmSync(jobDir, { recursive: true, force: true });
    } catch {
      /* cache cleanup is best effort */
    }
  }
}

module.exports = { ytDlpPath, ensureYtDlp, downloadVideo, cancelDownload };
