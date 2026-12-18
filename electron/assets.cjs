'use strict';

const { protocol } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { Readable } = require('node:stream');

/**
 * Local media is served to the renderer through the custom `vshop://` scheme.
 * The renderer never sees a filesystem path it can fabricate: it only ever gets
 * opaque tokens that main minted after a user-initiated dialog or import.
 *
 * The handler implements HTTP range requests itself. `net.fetch(file://...)`
 * ignores `Range`, so the <video> element could stream from the start but never
 * seek — every playhead jump snapped the picture back to frame 0. A real 206
 * Partial Content response with `Accept-Ranges: bytes` makes seeking land.
 */
const tokens = new Map(); // token -> absolute path

const MIME = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.avi': 'video/x-msvideo',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

function mimeFor(file) {
  return MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

function registerScheme() {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'vshop',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
        bypassCSP: false,
        corsEnabled: true,
      },
    },
  ]);
}

function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/i.exec(String(header || '').trim());
  if (!m) return null;
  const [, rawStart, rawEnd] = m;
  if (rawStart === '' && rawEnd === '') return null;
  let start;
  let end;
  if (rawStart === '') {
    // Suffix range: last N bytes.
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return { invalid: true };
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === '' ? size - 1 : Math.min(size - 1, Number(rawEnd));
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= size) {
    return { invalid: true };
  }
  return { start, end };
}

function installHandler() {
  protocol.handle('vshop', async (request) => {
    try {
      const url = new URL(request.url);
      const token = decodeURIComponent(url.pathname.replace(/^\/+/, '')) || url.hostname;
      const file = tokens.get(token);
      if (!file) return new Response('unknown asset', { status: 404 });
      let stat;
      try {
        stat = fs.statSync(file);
      } catch {
        return new Response('missing file', { status: 404 });
      }
      if (!stat.isFile()) return new Response('not a file', { status: 404 });

      const size = stat.size;
      const type = mimeFor(file);
      const method = String(request.method || 'GET').toUpperCase();
      const rangeHeader = request.headers.get('range');
      const headOnly = method === 'HEAD';

      if (size === 0) {
        return new Response(null, {
          status: 200,
          headers: {
            'Content-Type': type,
            'Content-Length': '0',
            'Accept-Ranges': 'bytes',
          },
        });
      }

      let start = 0;
      let end = size - 1;
      let status = 200;
      const headers = {
        'Content-Type': type,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
      };

      if (rangeHeader) {
        const range = parseRange(rangeHeader, size);
        if (!range || range.invalid) {
          return new Response(null, {
            status: 416,
            headers: {
              'Content-Range': `bytes */${size}`,
              'Accept-Ranges': 'bytes',
            },
          });
        }
        start = range.start;
        end = range.end;
        status = 206;
        headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
      }
      const length = end - start + 1;
      headers['Content-Length'] = String(length);

      if (headOnly) {
        return new Response(null, { status, headers });
      }

      const stream = fs.createReadStream(file, { start, end, highWaterMark: 256 * 1024 });
      const body = Readable.toWeb(stream);
      return new Response(body, { status, headers });
    } catch (err) {
      return new Response(`asset error: ${err.message}`, { status: 500 });
    }
  });
}

function tokenFor(absPath) {
  const resolved = path.resolve(absPath);
  for (const [token, p] of tokens) if (p === resolved) return token;
  const token = crypto.randomBytes(12).toString('hex');
  tokens.set(token, resolved);
  return token;
}

function urlFor(absPath) {
  if (!absPath) return null;
  return `vshop://asset/${tokenFor(absPath)}`;
}

module.exports = { registerScheme, installHandler, tokenFor, urlFor };
