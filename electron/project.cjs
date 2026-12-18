'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { autosaveDir } = require('./paths.cjs');

const FORMAT = 'voiceshop-project';

function resolveAssetPaths(assets, projectDir) {
  return (assets || []).map((asset) => {
    const fix = (p) => {
      if (!p) return p;
      if (path.isAbsolute(p)) return p;
      return path.resolve(projectDir, p);
    };
    return { ...asset, path: fix(asset.path), audioPath: fix(asset.audioPath), thumbPath: fix(asset.thumbPath) };
  });
}

function collectMedia(project, projectFile) {
  const dir = path.dirname(projectFile);
  const folderName = `${path.basename(projectFile, path.extname(projectFile))}_media`;
  const mediaFolder = path.join(dir, folderName);
  fs.mkdirSync(mediaFolder, { recursive: true });

  const copy = (source) => {
    if (!source || !fs.existsSync(source)) return source || null;
    const target = path.join(mediaFolder, path.basename(source));
    try {
      if (!fs.existsSync(target) || fs.statSync(target).size !== fs.statSync(source).size) {
        fs.copyFileSync(source, target);
      }
    } catch {
      return source;
    }
    return path.relative(dir, target).split(path.sep).join('/');
  };

  return {
    ...project,
    assets: (project.assets || []).map((asset) => ({
      ...asset,
      path: copy(asset.path),
      audioPath: copy(asset.audioPath),
      thumbPath: copy(asset.thumbPath),
    })),
  };
}

function saveProject({ file, project, consolidate }) {
  if (!file) throw new Error('no project path');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const payloadProject = consolidate ? collectMedia(project, file) : project;
  const payload = {
    format: FORMAT,
    version: 1,
    savedAt: Date.now(),
    project: payloadProject,
  };
  fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
  return { path: file, savedAt: payload.savedAt };
}

function loadProject(file) {
  const raw = fs.readFileSync(file, 'utf8');
  const parsed = JSON.parse(raw);
  if (!parsed || (parsed.format !== FORMAT && !parsed.project)) {
    throw new Error('not a VoiceShop project file');
  }
  const project = parsed.project || parsed;
  const dir = path.dirname(file);
  project.assets = resolveAssetPaths(project.assets, dir);
  return { path: file, savedAt: parsed.savedAt || null, project };
}

function autosaveSlot(projectId) {
  return path.join(autosaveDir(), `autosave-${projectId || 'scratch'}.vshop`);
}

function autosave({ project }) {
  const slot = autosaveSlot(project?.id);
  const payload = { format: FORMAT, version: 1, savedAt: Date.now(), autosave: true, project };
  fs.writeFileSync(slot, JSON.stringify(payload), 'utf8');
  return { slot, savedAt: payload.savedAt };
}

function listAutosaves() {
  const dir = autosaveDir();
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.vshop'))
    .map((f) => {
      const full = path.join(dir, f);
      const stat = fs.statSync(full);
      let name = f;
      try {
        const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
        name = parsed.project?.name || f;
      } catch {
        /* unreadable slot still lists so the user can delete it */
      }
      return { slot: full, name, savedAt: stat.mtimeMs, size: stat.size };
    })
    .sort((a, b) => b.savedAt - a.savedAt);
}

function readAutosave(slot) {
  const raw = fs.readFileSync(slot, 'utf8');
  const parsed = JSON.parse(raw);
  return { slot, savedAt: parsed.savedAt || null, project: parsed.project };
}

function clearAutosave(slot) {
  try {
    fs.unlinkSync(slot);
    return true;
  } catch {
    return false;
  }
}

module.exports = { saveProject, loadProject, autosave, listAutosaves, readAutosave, clearAutosave, autosaveSlot };
