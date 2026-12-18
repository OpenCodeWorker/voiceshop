'use strict';

const { app } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const DEFAULT_SETTINGS = {
  userName: '',
  ffmpegPath: '',
  ffprobePath: '',
  ytDlpPath: '',
  githubRepo: 'timmka166-pixel/voiceshop',
  githubToken: '',
  autoUpdate: true,
  relayUrl: '',
  autosaveSeconds: 30,
  theme: 'dark',
};

function userDataDir() {
  return app.getPath('userData');
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function mediaDir() {
  return ensureDir(path.join(userDataDir(), 'media'));
}

function cacheDir() {
  return ensureDir(path.join(userDataDir(), 'cache'));
}

function autosaveDir() {
  return ensureDir(path.join(userDataDir(), 'autosave'));
}

function recordingsDir() {
  return ensureDir(path.join(mediaDir(), 'recordings'));
}

function settingsPath() {
  return path.join(userDataDir(), 'settings.json');
}

let cached = null;

function readSettings() {
  if (cached) return cached;
  try {
    const raw = JSON.parse(fs.readFileSync(settingsPath(), 'utf8'));
    cached = { ...DEFAULT_SETTINGS, ...raw };
  } catch {
    cached = { ...DEFAULT_SETTINGS };
  }
  return cached;
}

function writeSettings(patch) {
  cached = { ...readSettings(), ...patch };
  fs.writeFileSync(settingsPath(), JSON.stringify(cached, null, 2), 'utf8');
  return cached;
}

module.exports = {
  DEFAULT_SETTINGS,
  userDataDir,
  mediaDir,
  cacheDir,
  autosaveDir,
  recordingsDir,
  ensureDir,
  readSettings,
  writeSettings,
};
