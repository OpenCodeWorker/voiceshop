'use strict';

const { contextBridge, ipcRenderer } = require('electron');
const C = require('./channels.cjs');

function on(channel, callback) {
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('vshop', {
  app: {
    info: () => ipcRenderer.invoke(C.APP_INFO),
  },
  settings: {
    get: () => ipcRenderer.invoke(C.SETTINGS_GET),
    set: (patch) => ipcRenderer.invoke(C.SETTINGS_SET, patch),
  },
  dialog: {
    openMedia: () => ipcRenderer.invoke(C.DIALOG_OPEN_MEDIA),
    openSubtitles: () => ipcRenderer.invoke(C.DIALOG_OPEN_SUBTITLES),
    openProject: () => ipcRenderer.invoke(C.DIALOG_OPEN_PROJECT),
    saveProject: (suggested) => ipcRenderer.invoke(C.DIALOG_SAVE_PROJECT, suggested),
    pickFolder: () => ipcRenderer.invoke(C.DIALOG_PICK_FOLDER),
    pickFile: (opts) => ipcRenderer.invoke(C.DIALOG_PICK_FILE, opts),
    saveOutput: (suggested) => ipcRenderer.invoke('dialog:save-output', suggested),
  },
  media: {
    importFile: (filePath) => ipcRenderer.invoke(C.MEDIA_IMPORT, filePath),
    importFiles: (filePaths) => ipcRenderer.invoke(C.MEDIA_IMPORT_BATCH, filePaths),
    saveRecording: (buffer, name) => ipcRenderer.invoke(C.MEDIA_SAVE_RECORDING, { buffer, name }),
    saveReceived: (assetId, name, buffer) => ipcRenderer.invoke(C.MEDIA_SAVE_RECEIVED, { assetId, name, buffer }),
    locate: (assetId) => ipcRenderer.invoke(C.ASSETS_LOCATE, assetId),
    download: (opts) => ipcRenderer.invoke(C.MEDIA_DOWNLOAD, opts),
    cancelDownload: () => ipcRenderer.invoke(C.MEDIA_DOWNLOAD_CANCEL),
    onDownloadProgress: (cb) => on(C.MEDIA_DOWNLOAD_PROGRESS, cb),
    receiveBegin: (payload) => ipcRenderer.invoke(C.MEDIA_RECEIVE_BEGIN, payload),
    receiveChunk: (assetId, kind, data) => ipcRenderer.invoke(C.MEDIA_RECEIVE_CHUNK, { assetId, kind, data }),
    receiveFinish: (assetId) => ipcRenderer.invoke(C.MEDIA_RECEIVE_FINISH, { assetId }),
    readChunk: (assetId, kind, offset, length) => ipcRenderer.invoke(C.MEDIA_READ_CHUNK, { assetId, kind, offset, length }),
    fileSize: (assetId, kind) => ipcRenderer.invoke(C.MEDIA_FILE_SIZE, { assetId, kind }),
    resolveUrls: (paths) => ipcRenderer.invoke(C.ASSETS_RESOLVE, paths),
  },
  project: {
    save: (payload) => ipcRenderer.invoke(C.PROJECT_SAVE, payload),
    load: (file) => ipcRenderer.invoke(C.PROJECT_LOAD, file),
    autosave: (payload) => ipcRenderer.invoke(C.PROJECT_AUTOSAVE, payload),
    listAutosaves: () => ipcRenderer.invoke(C.PROJECT_AUTOSAVE_LIST),
    readAutosave: (slot) => ipcRenderer.invoke(C.PROJECT_AUTOSAVE_READ, slot),
    clearAutosave: (slot) => ipcRenderer.invoke(C.PROJECT_AUTOSAVE_CLEAR, slot),
  },
  render: {
    export: (options) => ipcRenderer.invoke(C.RENDER_EXPORT, options),
    cancel: () => ipcRenderer.invoke(C.RENDER_CANCEL),
    onProgress: (cb) => on(C.RENDER_PROGRESS, cb),
  },
  party: {
    host: (opts) => ipcRenderer.invoke(C.PARTY_HOST, opts),
    join: (opts) => ipcRenderer.invoke(C.PARTY_JOIN, opts),
    send: (payload) => ipcRenderer.invoke(C.PARTY_SEND, payload),
    leave: () => ipcRenderer.invoke(C.PARTY_LEAVE),
    onMessage: (cb) => on(C.PARTY_MESSAGE, cb),
    onPeers: (cb) => on(C.PARTY_PEERS, cb),
    onStatus: (cb) => on(C.PARTY_STATUS, cb),
  },
  github: {
    test: (opts) => ipcRenderer.invoke(C.GITHUB_TEST, opts),
    publish: (opts) => ipcRenderer.invoke(C.GITHUB_PUBLISH, opts),
    onPublishProgress: (cb) => on(C.GITHUB_PUBLISH_PROGRESS, cb),
  },
  updater: {
    check: (opts) => ipcRenderer.invoke(C.UPDATER_CHECK, opts),
    download: (opts) => ipcRenderer.invoke(C.UPDATER_DOWNLOAD, opts),
    install: (opts) => ipcRenderer.invoke(C.UPDATER_INSTALL, opts),
    onProgress: (cb) => on(C.UPDATER_PROGRESS, cb),
    onAvailable: (cb) => on(C.UPDATER_AVAILABLE, cb),
  },
  shell: {
    reveal: (file) => ipcRenderer.invoke(C.SHELL_REVEAL, file),
    openExternal: (url) => ipcRenderer.invoke(C.SHELL_OPEN_EXTERNAL, url),
  },
  win: {
    minimize: () => ipcRenderer.send(C.WIN_MINIMIZE),
    maximize: () => ipcRenderer.send(C.WIN_MAXIMIZE),
    close: () => ipcRenderer.send(C.WIN_CLOSE),
    onMaximized: (cb) => on('win:maximized', cb),
  },
});
