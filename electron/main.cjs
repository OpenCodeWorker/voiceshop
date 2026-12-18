'use strict';

const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const channels = require('./channels.cjs');
const assets = require('./assets.cjs');
const paths = require('./paths.cjs');
const media = require('./media.cjs');
const project = require('./project.cjs');
const party = require('./party.cjs');
const downloader = require('./downloader.cjs');
const github = require('./github.cjs');

assets.registerScheme();

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

/** @type {BrowserWindow | null} */
let win = null;

function createWindow() {
  win = new BrowserWindow({
    width: 1520,
    height: 940,
    minWidth: 1180,
    minHeight: 700,
    show: false,
    frame: false,
    backgroundColor: '#0d1014',
    title: 'VoiceShop',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webSecurity: true,
      backgroundThrottling: false,
    },
  });

  win.once('ready-to-show', () => win.show());

  win.on('maximize', () => win.webContents.send('win:maximized', true));
  win.on('unmaximize', () => win.webContents.send('win:maximized', false));
  win.on('closed', () => {
    win = null;
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    win.loadURL(devUrl);
  } else {
    win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  }

  // Open target=_blank / external links in the system browser, never in-app.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (devUrl && url.startsWith(devUrl)) return;
    event.preventDefault();
  });
}

function withUrls(descriptor) {
  return {
    ...descriptor,
    url: assets.urlFor(descriptor.path),
    audioUrl: assets.urlFor(descriptor.audioPath),
    thumbUrl: assets.urlFor(descriptor.thumbPath),
  };
}

function toBuffer(data) {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof Uint8Array) return Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  if (Array.isArray(data)) return Buffer.from(data);
  return Buffer.alloc(0);
}

function attachAssetUrls(proj) {
  return {
    ...proj,
    assets: (proj.assets || []).map((asset) => ({
      ...asset,
      url: assets.urlFor(asset.path),
      audioUrl: assets.urlFor(asset.audioPath),
      thumbUrl: assets.urlFor(asset.thumbPath),
    })),
  };
}

const MEDIA_FILTERS = [
  { name: 'Media', extensions: ['mp4', 'mov', 'mkv', 'webm', 'm4v', 'avi', 'wav', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'opus', 'png', 'jpg', 'jpeg', 'webp'] },
  { name: 'Video', extensions: ['mp4', 'mov', 'mkv', 'webm', 'm4v', 'avi'] },
  { name: 'Audio', extensions: ['wav', 'mp3', 'm4a', 'aac', 'flac', 'ogg', 'opus'] },
];

function registerIpc() {
  ipcMain.handle(channels.APP_INFO, () => ({
    name: 'VoiceShop',
    version: app.getVersion(),
    electron: process.versions.electron,
    platform: process.platform,
    userData: paths.userDataDir(),
  }));

  ipcMain.handle(channels.SETTINGS_GET, () => ({
    settings: { ...paths.readSettings(), appVersion: app.getVersion() },
    tools: media.toolsStatus(),
  }));
  ipcMain.handle(channels.SETTINGS_SET, (_e, patch) => ({
    settings: { ...paths.writeSettings(patch || {}), appVersion: app.getVersion() },
    tools: media.toolsStatus(),
  }));

  // -- Dialogs --------------------------------------------------------------
  ipcMain.handle(channels.DIALOG_OPEN_MEDIA, async () => {
    const result = await dialog.showOpenDialog(win, {
      title: 'Import media',
      properties: ['openFile', 'multiSelections'],
      filters: MEDIA_FILTERS,
    });
    return result.canceled ? [] : result.filePaths;
  });

  ipcMain.handle(channels.DIALOG_OPEN_SUBTITLES, async () => {
    const result = await dialog.showOpenDialog(win, {
      title: 'Import subtitles',
      properties: ['openFile'],
      filters: [
        { name: 'Subtitles', extensions: ['srt', 'vtt'] },
        { name: 'All files', extensions: ['*'] },
      ],
    });
    if (result.canceled || !result.filePaths.length) return null;
    const file = result.filePaths[0];
    return { path: file, name: path.basename(file), text: fs.readFileSync(file, 'utf8') };
  });

  ipcMain.handle(channels.DIALOG_OPEN_PROJECT, async () => {
    const result = await dialog.showOpenDialog(win, {
      title: 'Open VoiceShop project',
      properties: ['openFile'],
      filters: [
        { name: 'VoiceShop project', extensions: ['vshop'] },
        { name: 'All files', extensions: ['*'] },
      ],
    });
    if (result.canceled || !result.filePaths.length) return null;
    return result.filePaths[0];
  });

  ipcMain.handle(channels.DIALOG_SAVE_PROJECT, async (_e, suggestedName) => {
    const result = await dialog.showSaveDialog(win, {
      title: 'Save VoiceShop project',
      defaultPath: `${suggestedName || 'Untitled'}.vshop`,
      filters: [{ name: 'VoiceShop project', extensions: ['vshop'] }],
    });
    return result.canceled ? null : result.filePath;
  });

  ipcMain.handle(channels.DIALOG_PICK_FOLDER, async () => {
    const result = await dialog.showOpenDialog(win, {
      title: 'Choose folder',
      properties: ['openDirectory', 'createDirectory'],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  ipcMain.handle(channels.DIALOG_PICK_FILE, async (_e, opts) => {
    const filters = Array.isArray(opts?.filters) && opts.filters.length ? opts.filters : [{ name: 'All files', extensions: ['*'] }];
    const result = await dialog.showOpenDialog(win, {
      title: opts?.title || 'Choose file',
      properties: ['openFile'],
      filters,
    });
    return result.canceled || !result.filePaths.length ? null : result.filePaths[0];
  });

  ipcMain.handle('dialog:save-output', async (_e, suggestedName) => {
    const result = await dialog.showSaveDialog(win, {
      title: 'Export movie',
      defaultPath: suggestedName || 'voiceshop-export.mp4',
      filters: [
        { name: 'MP4 video', extensions: ['mp4'] },
        { name: 'QuickTime', extensions: ['mov'] },
        { name: 'Audio only (M4A)', extensions: ['m4a'] },
      ],
    });
    return result.canceled ? null : result.filePath;
  });

  // -- Media ----------------------------------------------------------------
  ipcMain.handle(channels.MEDIA_IMPORT, async (_e, sourcePath) => {
    const descriptor = await media.importMedia(sourcePath);
    return withUrls(descriptor);
  });

  ipcMain.handle(channels.MEDIA_IMPORT_BATCH, async (_e, sourcePaths) => {
    const out = [];
    const errors = [];
    for (const sourcePath of sourcePaths || []) {
      try {
        out.push(withUrls(await media.importMedia(sourcePath)));
      } catch (err) {
        errors.push({ path: sourcePath, error: err.message });
      }
    }
    return { assets: out, errors };
  });

  ipcMain.handle(channels.MEDIA_SAVE_RECORDING, async (_e, payload) => {
    const buffer = Buffer.isBuffer(payload?.buffer)
      ? payload.buffer
      : Buffer.from(payload?.buffer || payload?.data || []);
    if (!buffer.length) throw new Error('empty recording');
    return withUrls(await media.saveRecording(buffer, payload.name));
  });

  ipcMain.handle(channels.MEDIA_SAVE_RECEIVED, async (_e, payload) => {
    const buffer = toBuffer(payload?.buffer);
    if (!buffer.length) throw new Error('empty transfer');
    return withUrls(await media.saveReceived(payload?.assetId, payload?.name, buffer));
  });

  ipcMain.handle(channels.ASSETS_LOCATE, (_e, assetId) => {
    const found = media.locate(assetId);
    return found ? withUrls(found) : null;
  });

  // -- URL download ---------------------------------------------------------
  ipcMain.handle(channels.MEDIA_DOWNLOAD, async (event, opts) => {
    const sender = event.sender;
    const assets = await downloader.downloadVideo(
      opts || {},
      (progress) => {
        if (!sender.isDestroyed()) sender.send(channels.MEDIA_DOWNLOAD_PROGRESS, progress);
      },
      (file) => media.importMedia(file),
    );
    return assets.map(withUrls);
  });
  ipcMain.handle(channels.MEDIA_DOWNLOAD_CANCEL, () => downloader.cancelDownload());

  // -- Party asset transfer -------------------------------------------------
  ipcMain.handle(channels.MEDIA_RECEIVE_BEGIN, (_e, payload) =>
    media.receiveBegin(payload?.assetId, payload?.name, payload?.kinds || []),
  );
  ipcMain.handle(channels.MEDIA_RECEIVE_CHUNK, (_e, payload) =>
    media.receiveChunk(payload?.assetId, payload?.kind, toBuffer(payload?.data)),
  );
  ipcMain.handle(channels.MEDIA_RECEIVE_FINISH, async (_e, payload) =>
    withUrls(await media.receiveFinish(payload?.assetId)),
  );
  ipcMain.handle(channels.MEDIA_READ_CHUNK, (_e, payload) =>
    media.readChunk(payload?.assetId, payload?.kind, payload?.offset, payload?.length),
  );
  ipcMain.handle(channels.MEDIA_FILE_SIZE, (_e, payload) => media.fileSize(payload?.assetId, payload?.kind));

  // -- GitHub + updates -----------------------------------------------------
  ipcMain.handle(channels.GITHUB_TEST, (_e, opts) => github.test(opts || {}));
  ipcMain.handle(channels.GITHUB_PUBLISH, async (event, opts) => {
    const sender = event.sender;
    return github.publishRelease(opts || {}, (progress) => {
      if (!sender.isDestroyed()) sender.send(channels.GITHUB_PUBLISH_PROGRESS, progress);
    });
  });
  ipcMain.handle(channels.UPDATER_CHECK, (_e, opts) => github.checkUpdate(opts || {}));
  ipcMain.handle(channels.UPDATER_DOWNLOAD, async (event, opts) => {
    const sender = event.sender;
    return github.downloadUpdate(opts || {}, (progress) => {
      if (!sender.isDestroyed()) sender.send(channels.UPDATER_PROGRESS, progress);
    });
  });
  ipcMain.handle(channels.UPDATER_INSTALL, async (_e, opts) => {
    const res = await github.installUpdate(opts || {});
    if (res.installer) setTimeout(() => app.quit(), 700);
    return res;
  });

  ipcMain.handle(channels.ASSETS_RESOLVE, (_e, filePaths) => {
    const map = {};
    for (const p of filePaths || []) map[p] = assets.urlFor(p);
    return map;
  });

  // -- Project persistence --------------------------------------------------
  ipcMain.handle(channels.PROJECT_SAVE, (_e, { file, project: proj, consolidate }) => {
    const result = project.saveProject({ file, project: proj, consolidate });
    return { ...result, project: attachAssetUrls(proj) };
  });

  ipcMain.handle(channels.PROJECT_LOAD, (_e, file) => {
    const loaded = project.loadProject(file);
    return { ...loaded, project: attachAssetUrls(loaded.project) };
  });

  ipcMain.handle(channels.PROJECT_AUTOSAVE, (_e, payload) => project.autosave(payload));
  ipcMain.handle(channels.PROJECT_AUTOSAVE_LIST, () => project.listAutosaves());
  ipcMain.handle(channels.PROJECT_AUTOSAVE_READ, (_e, slot) => {
    const read = project.readAutosave(slot);
    return { ...read, project: attachAssetUrls(read.project) };
  });
  ipcMain.handle(channels.PROJECT_AUTOSAVE_CLEAR, (_e, slot) => project.clearAutosave(slot));

  // -- Render ---------------------------------------------------------------
  ipcMain.handle(channels.RENDER_EXPORT, async (event, payload) => {
    const sender = event.sender;
    const options = { ...(payload?.options || {}) };
    let wavTmp = null;
    if (payload?.wav) {
      wavTmp = path.join(paths.cacheDir(), `mix-${Date.now()}.wav`);
      fs.writeFileSync(wavTmp, toBuffer(payload.wav));
      options.audioWav = wavTmp;
    }
    try {
      const result = await media.exportRender(options, (seconds) => {
        if (!sender.isDestroyed()) sender.send(channels.RENDER_PROGRESS, { seconds });
      });
      return result;
    } finally {
      if (wavTmp) {
        try {
          fs.unlinkSync(wavTmp);
        } catch {
          /* cache cleanup is best effort */
        }
      }
    }
  });
  ipcMain.handle(channels.RENDER_CANCEL, () => media.cancelRender());

  // -- Party ----------------------------------------------------------------
  ipcMain.handle(channels.PARTY_HOST, (_e, opts) => party.host(opts || {}));
  ipcMain.handle(channels.PARTY_JOIN, (_e, opts) => party.join(opts || {}));
  ipcMain.handle(channels.PARTY_SEND, (_e, payload) => party.send(payload || {}));
  ipcMain.handle(channels.PARTY_LEAVE, () => party.leave());

  // -- Shell / window -------------------------------------------------------
  ipcMain.handle(channels.SHELL_REVEAL, (_e, file) => {
    if (file && fs.existsSync(file)) shell.showItemInFolder(file);
  });
  ipcMain.handle(channels.SHELL_OPEN_EXTERNAL, (_e, url) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
  });
  ipcMain.on(channels.WIN_MINIMIZE, () => win?.minimize());
  ipcMain.on(channels.WIN_MAXIMIZE, () => {
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.on(channels.WIN_CLOSE, () => win?.close());
}

app.whenReady().then(() => {
  assets.installHandler();
  Menu.setApplicationMenu(null);
  registerIpc();
  createWindow();
  party.attach(win?.webContents ?? null);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('second-instance', () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  media.cancelRender();
  party.leave();
});
