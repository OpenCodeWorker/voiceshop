'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { app, shell } = require('electron');
const paths = require('./paths.cjs');

/**
 * GitHub integration: connection test, update checking against Releases,
 * update download/install, and publishing this build as a release asset.
 *
 * Everything goes through the GitHub REST API with a personal access token
 * stored in settings.json — no git binary needed on the machine.
 */

const API = 'https://api.github.com';
const UPLOAD_API = 'https://uploads.github.com';

function updatesDir() {
  return paths.ensureDir(path.join(paths.userDataDir(), 'updates'));
}

function cleanRepo(repo) {
  const value = String(repo || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '');
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value)) throw new Error('Repo must look like owner/name.');
  return value;
}

function headers(token, extra) {
  const h = {
    'User-Agent': 'VoiceShop',
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(extra || {}),
  };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

async function gh(url, { token, method = 'GET', body, base = API } = {}) {
  const res = await fetch(url.startsWith('http') ? url : `${base}${url}`, {
    method,
    headers: headers(token, body ? { 'Content-Type': 'application/json' } : undefined),
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const message = (data && data.message) || `HTTP ${res.status}`;
    const err = new Error(message);
    err.status = res.status;
    throw err;
  }
  return data;
}

function parseVersion(text) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(text || ''));
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function isNewer(latest, current) {
  for (let i = 0; i < 3; i += 1) {
    if ((latest[i] || 0) > (current[i] || 0)) return true;
    if ((latest[i] || 0) < (current[i] || 0)) return false;
  }
  return false;
}

async function test({ repo, token }) {
  const clean = cleanRepo(repo);
  const info = await gh(`/repos/${clean}`, { token });
  let user = null;
  if (token) {
    try {
      const me = await gh('/user', { token });
      user = { login: me.login, avatar: me.avatar_url };
    } catch {
      throw new Error('The repo is reachable, but the token was rejected. Check the token scopes.');
    }
  }
  return {
    ok: true,
    user,
    repo: {
      fullName: info.full_name,
      htmlUrl: info.html_url,
      isPrivate: Boolean(info.private),
      defaultBranch: info.default_branch,
      description: info.description || '',
      stars: info.stargazers_count || 0,
    },
  };
}

function pickAsset(assets) {
  const list = (assets || []).filter((a) => /\.exe$/i.test(a.name));
  // Prefer the NSIS installer (silent-installable); fall back to portable.
  return list.find((a) => /x64/i.test(a.name) && !/portable/i.test(a.name)) || list.find((a) => !/portable/i.test(a.name)) || list[0] || null;
}

async function checkUpdate({ repo, token } = {}) {
  const clean = cleanRepo(repo || paths.readSettings().githubRepo || '');
  const current = app.getVersion();
  let release;
  try {
    release = await gh(`/repos/${clean}/releases/latest`, { token });
  } catch (err) {
    if (err.status === 404) {
      return { current, latest: current, updateAvailable: false, message: 'No published releases yet.' };
    }
    throw err;
  }
  const latest = String(release.tag_name || '').replace(/^v/i, '') || current;
  const latestV = parseVersion(latest);
  const currentV = parseVersion(current);
  const asset = pickAsset(release.assets);
  return {
    current,
    latest,
    tag: release.tag_name,
    name: release.name || release.tag_name,
    notes: release.body || '',
    publishedAt: release.published_at,
    htmlUrl: release.html_url,
    updateAvailable: Boolean(latestV && currentV && isNewer(latestV, currentV) && asset),
    asset: asset ? { name: asset.name, size: asset.size, url: asset.browser_download_url } : null,
  };
}

async function downloadUpdate({ url, name } = {}, emit) {
  if (!/^https:\/\//i.test(String(url || ''))) throw new Error('No download URL on that release.');
  const safeName = String(name || 'VoiceShop-update.exe').replace(/[^A-Za-z0-9._ -]/g, '_');
  const dest = path.join(updatesDir(), safeName);
  const tmp = `${dest}.part`;
  const res = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': 'VoiceShop' } });
  if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
  const total = Number(res.headers.get('content-length')) || 0;
  const handle = fs.openSync(tmp, 'w');
  let received = 0;
  let lastEmit = 0;
  try {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      fs.writeSync(handle, Buffer.from(value));
      received += value.length;
      const now = Date.now();
      if (now - lastEmit > 250) {
        lastEmit = now;
        emit({ received, total, percent: total ? Math.min(100, Math.round((received / total) * 100)) : 0 });
      }
    }
  } finally {
    fs.closeSync(handle);
  }
  fs.renameSync(tmp, dest);
  emit({ received, total: total || received, percent: 100 });
  return { file: dest, size: received };
}

async function installUpdate({ file } = {}) {
  if (!file || !fs.existsSync(file)) throw new Error('Update file is missing — download it again.');
  if (/portable/i.test(path.basename(file))) {
    await shell.openPath(file);
    return { launched: true, installer: false };
  }
  // NSIS installer, built with oneClick: false — /S runs it silently.
  const child = spawn(file, ['/S'], { detached: true, stdio: 'ignore' });
  child.unref();
  return { launched: true, installer: true };
}

async function publishRelease({ repo, token, file, tag, notes } = {}, emit = () => {}) {
  const clean = cleanRepo(repo);
  if (!token) throw new Error('A GitHub token is required to publish a release.');
  if (!file || !fs.existsSync(file)) throw new Error('Pick a built .exe to publish.');
  const tagName = String(tag || `v${app.getVersion()}`).trim();
  const assetName = path.basename(file);
  const size = fs.statSync(file).size;

  let release;
  try {
    release = await gh(`/repos/${clean}/releases/tags/${encodeURIComponent(tagName)}`, { token });
  } catch (err) {
    if (err.status !== 404) throw err;
    emit({ stage: 'release', percent: 0 });
    release = await gh(`/repos/${clean}/releases`, {
      token,
      method: 'POST',
      body: {
        tag_name: tagName,
        name: `VoiceShop ${tagName.replace(/^v/i, '')}`,
        body: notes || `VoiceShop ${tagName}`,
        draft: false,
        prerelease: false,
      },
    });
  }

  // Replace an asset with the same name so re-publishing works.
  for (const asset of release.assets || []) {
    if (asset.name === assetName) {
      await gh(asset.url, { token, method: 'DELETE' });
    }
  }

  emit({ stage: 'upload', percent: 0, size });
  const body = await fs.promises.readFile(file);
  const res = await fetch(`${UPLOAD_API}/repos/${clean}/releases/${release.id}/assets?name=${encodeURIComponent(assetName)}`, {
    method: 'POST',
    headers: headers(token, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(body.length),
    }),
    body,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) throw new Error((data && data.message) || `Upload failed (HTTP ${res.status}).`);
  emit({ stage: 'done', percent: 100, size });
  return {
    releaseUrl: release.html_url,
    assetName,
    assetUrl: data && data.browser_download_url,
    tag: tagName,
  };
}

module.exports = { test, checkUpdate, downloadUpdate, installUpdate, publishRelease, parseVersion, isNewer };
