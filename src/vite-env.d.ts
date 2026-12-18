/// <reference types="vite/client" />

declare module '*?raw' {
  const source: string;
  export default source;
}

interface VShopBridge {
  app: { info(): Promise<{ name: string; version: string; electron: string; platform: string; userData: string }> };
  settings: {
    get(): Promise<{ settings: VShopSettings; tools: { ffmpeg: string | null; ffprobe: string | null; error: string | null } }>;
    set(patch: Partial<VShopSettings>): Promise<{ settings: VShopSettings; tools: { ffmpeg: string | null; ffprobe: string | null; error: string | null } }>;
  };
  dialog: {
    openMedia(): Promise<string[]>;
    openSubtitles(): Promise<{ path: string; name: string; text: string } | null>;
    openProject(): Promise<string | null>;
    saveProject(suggestedName: string): Promise<string | null>;
    pickFolder(): Promise<string | null>;
    pickFile(opts: { title?: string; filters?: { name: string; extensions: string[] }[] }): Promise<string | null>;
    saveOutput(suggestedName: string): Promise<string | null>;
  };
  media: {
    importFile(filePath: string): Promise<import('./types').Asset>;
    importFiles(filePaths: string[]): Promise<{ assets: import('./types').Asset[]; errors: { path: string; error: string }[] }>;
    saveRecording(buffer: ArrayBuffer, name: string): Promise<import('./types').Asset>;
    saveReceived(assetId: string, name: string, buffer: Uint8Array): Promise<import('./types').Asset>;
    resolveUrls(paths: string[]): Promise<Record<string, string | null>>;
    locate(assetId: string): Promise<Partial<import('./types').Asset> | null>;
    download(opts: { url: string; quality?: string; playlist?: boolean }): Promise<import('./types').Asset[]>;
    cancelDownload(): Promise<boolean>;
    onDownloadProgress(cb: (p: { stage: string; percent?: number; text?: string; item?: number; items?: number }) => void): () => void;
    receiveBegin(payload: { assetId: string; name: string; kinds: string[] }): Promise<boolean>;
    receiveChunk(assetId: string, kind: string, data: Uint8Array): Promise<boolean>;
    receiveFinish(assetId: string): Promise<import('./types').Asset>;
    readChunk(assetId: string, kind: 'video' | 'audio', offset: number, length: number): Promise<{ data: Uint8Array; size: number; eof: boolean }>;
    fileSize(assetId: string, kind: 'video' | 'audio'): Promise<number>;
  };
  github: {
    test(opts: { repo: string; token?: string }): Promise<{
      ok: boolean;
      user: { login: string; avatar: string } | null;
      repo: { fullName: string; htmlUrl: string; isPrivate: boolean; defaultBranch: string; description: string; stars: number };
    }>;
    publish(opts: { repo: string; token: string; file: string; tag?: string; notes?: string }): Promise<{ releaseUrl: string; assetName: string; assetUrl: string; tag: string }>;
    onPublishProgress(cb: (p: { stage: string; percent?: number; size?: number }) => void): () => void;
  };
  updater: {
    check(opts?: { repo?: string; token?: string }): Promise<{
      current: string;
      latest: string;
      tag?: string;
      name?: string;
      notes?: string;
      publishedAt?: string;
      htmlUrl?: string;
      message?: string;
      updateAvailable: boolean;
      asset: { name: string; size: number; url: string } | null;
    }>;
    download(opts: { url: string; name: string }): Promise<{ file: string; size: number }>;
    install(opts: { file: string }): Promise<{ launched: boolean; installer: boolean }>;
    onProgress(cb: (p: { received: number; total: number; percent: number }) => void): () => void;
    onAvailable(cb: (info: Record<string, unknown>) => void): () => void;
  };
  project: {
    save(payload: { file: string; project: unknown; consolidate: boolean }): Promise<{ path: string; savedAt: number }>;
    load(file: string): Promise<{ path: string; savedAt: number | null; project: import('./types').Project }>;
    autosave(payload: { project: unknown }): Promise<{ slot: string; savedAt: number }>;
    listAutosaves(): Promise<{ slot: string; name: string; savedAt: number; size: number }[]>;
    readAutosave(slot: string): Promise<{ slot: string; savedAt: number | null; project: import('./types').Project }>;
    clearAutosave(slot: string): Promise<boolean>;
  };
  render: {
    export(payload: { wav: ArrayBuffer; options: Record<string, unknown> }): Promise<{ output: string; duration: number }>;
    cancel(): Promise<boolean>;
    onProgress(cb: (p: { seconds: number }) => void): () => void;
  };
  party: {
    host(opts: { name?: string; relayUrl?: string }): Promise<{ code: string; port: number; addresses: string[] }>;
    join(opts: { code: string; relayUrl?: string; name?: string }): Promise<{ ok: boolean; code: string; notice: string }>;
    send(payload: { peer?: string; data: string }): Promise<{ ok: boolean; sent: number }>;
    leave(): Promise<{ ok: boolean }>;
    onMessage(cb: (p: { peerId: string; data: string }) => void): () => void;
    onPeers(cb: (peers: import('./types').PeerInfo[]) => void): () => void;
    onStatus(cb: (status: Record<string, unknown>) => void): () => void;
  };
  shell: { reveal(file: string): Promise<void>; openExternal(url: string): Promise<void> };
  win: {
    minimize(): void;
    maximize(): void;
    close(): void;
    onMaximized(cb: (maximized: boolean) => void): () => void;
  };
}

interface VShopSettings {
  userName: string;
  ffmpegPath: string;
  ffprobePath: string;
  ytDlpPath: string;
  githubRepo: string;
  githubToken: string;
  autoUpdate: boolean;
  relayUrl: string;
  autosaveSeconds: number;
  theme: string;
  appVersion?: string;
}

interface Window {
  vshop: VShopBridge;
}
