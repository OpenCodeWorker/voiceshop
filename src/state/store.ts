import { create } from 'zustand';
import type { Op, PeerInfo, Presence, Project } from '../types';
import { applyOp, cloneProject, createProject } from './project';
import { sendParty } from '../lib/partyBus';
import { sanitizeOp } from '../lib/assetMeta';

export interface UIState {
  tool: 'select' | 'razor';
  zoom: number; // pixels per second
  scrollX: number; // pixels
  snap: boolean;
  selectedClipId: string | null;
  selectedTrackId: string | null;
  playhead: number;
  playing: boolean;
  teleprompter: boolean;
  showParty: boolean;
  showExport: boolean;
  showSettings: boolean;
  showRecovery: boolean;
  showDownload: boolean;
  focusMode: boolean;
  activity: string | null;
}

export interface UpdateInfo {
  current: string;
  latest: string;
  updateAvailable: boolean;
  notes?: string;
  htmlUrl?: string;
  asset?: { name: string; size: number; url: string } | null;
  downloadedFile?: string | null;
  status?: string;
}

export interface PartyState {
  role: 'idle' | 'host' | 'guest';
  mode: 'lan' | 'webrtc';
  code: string;
  port: number;
  notice: string;
  connected: boolean;
  peers: PeerInfo[];
  showActivity: boolean;
  relayUrl: string;
  addresses: string[];
  selfName: string;
}

export interface RecordingUI {
  trackId: string | null;
  deviceId: string;
  countdown: boolean;
  monitor: boolean;
  active: boolean;
  countdownLeft: number;
  elapsed: number;
  level: number;
  armedFxPreset: string;
}

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error' | 'success';
}

export interface ExportProgress {
  phase: string;
  pct: number;
}

interface AppState {
  project: Project;
  projectPath: string | null;
  savedAt: number | null;
  dirty: boolean;
  lastAutosaveAt: number | null;
  lastAutosaveSlot: string | null;
  ui: UIState;
  party: PartyState;
  presences: Record<string, Presence>;
  recording: RecordingUI;
  exportProgress: ExportProgress | null;
  toasts: Toast[];
  settings: VShopSettings;
  tools: { ffmpeg: string | null; ffprobe: string | null; error: string | null };
  updateInfo: UpdateInfo | null;

  setUI(patch: Partial<UIState>): void;
  dispatch(op: Op, opts?: { remote?: boolean }): void;
  replaceProject(project: Project, path?: string | null, dirty?: boolean): void;
  markSaved(path: string | null, at: number): void;
  setParty(patch: Partial<PartyState>): void;
  setPresence(presence: Presence): void;
  prunePresences(): void;
  toast(text: string, kind?: Toast['kind']): void;
  dismissToast(id: number): void;
  setRecording(patch: Partial<RecordingUI>): void;
  setExportProgress(v: ExportProgress | null): void;
  setSettings(settings: VShopSettings, tools: AppState['tools']): void;
  setTools(tools: AppState['tools']): void;
  setUpdateInfo(info: UpdateInfo | null): void;
}

let toastSeq = 1;

const initialUI: UIState = {
  tool: 'select',
  zoom: 70,
  scrollX: 0,
  snap: true,
  selectedClipId: null,
  selectedTrackId: null,
  playhead: 0,
  playing: false,
  teleprompter: true,
  showParty: false,
  showExport: false,
  showSettings: false,
  showRecovery: false,
  showDownload: false,
  focusMode: false,
  activity: null,
};

const initialParty: PartyState = {
  role: 'idle',
  mode: 'webrtc',
  code: '',
  port: 0,
  notice: '',
  connected: false,
  peers: [],
  showActivity: true,
  relayUrl: '',
  addresses: [],
  selfName: 'Creator',
};

const initialRecording: RecordingUI = {
  trackId: null,
  deviceId: '',
  countdown: true,
  monitor: false,
  active: false,
  countdownLeft: 0,
  elapsed: 0,
  level: 0,
  armedFxPreset: 'none',
};

const initialSettings: VShopSettings = {
  userName: 'Creator',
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

export const useStore = create<AppState>((set, get) => ({
  project: createProject(),
  projectPath: null,
  savedAt: null,
  dirty: false,
  lastAutosaveAt: null,
  lastAutosaveSlot: null,
  ui: { ...initialUI },
  party: { ...initialParty },
  presences: {},
  recording: { ...initialRecording },
  exportProgress: null,
  toasts: [],
  settings: { ...initialSettings },
  tools: { ffmpeg: null, ffprobe: null, error: null },
  updateInfo: null,

  setUI: (patch) => set((s) => ({ ui: { ...s.ui, ...patch } })),
  setUpdateInfo: (info) => set({ updateInfo: info }),

  dispatch: (op, opts) => {
    const remote = Boolean(opts?.remote);
    set((s) => ({
      project: applyOp(s.project, op),
      dirty: remote ? s.dirty : true,
    }));
    if (remote) return;

    const party = get().party;
    const wire = sanitizeOp(op);
    if (party.role === 'host') {
      void sendParty({ peer: 'all', data: JSON.stringify({ t: 'op', op: wire }) });
    } else if (party.role === 'guest') {
      void sendParty({ peer: 'host', data: JSON.stringify({ t: 'op-request', op: wire }) });
    }
  },

  replaceProject: (project, path = null, dirty = false) =>
    set({
      project: cloneProject(project),
      projectPath: path,
      dirty,
      presences: {},
      ui: { ...get().ui, selectedClipId: null, selectedTrackId: null, playhead: 0, playing: false },
    }),

  markSaved: (path, at) => set({ projectPath: path, savedAt: at, dirty: false }),

  setParty: (patch) => set((s) => ({ party: { ...s.party, ...patch } })),

  setPresence: (presence) =>
    set((s) => ({ presences: { ...s.presences, [presence.peerId]: presence } })),

  prunePresences: () => {
    const now = Date.now();
    set((s) => {
      const next: Record<string, Presence> = {};
      let changed = false;
      for (const [id, p] of Object.entries(s.presences)) {
        if (now - p.updatedAt < 6000) next[id] = p;
        else changed = true;
      }
      return changed ? { presences: next } : {};
    });
  },

  toast: (text, kind = 'info') => {
    const id = toastSeq++;
    set((s) => ({ toasts: [...s.toasts.slice(-4), { id, text, kind }] }));
    setTimeout(() => get().dismissToast(id), kind === 'error' ? 7000 : 3500);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  setRecording: (patch) => set((s) => ({ recording: { ...s.recording, ...patch } })),
  setExportProgress: (v) => set({ exportProgress: v }),
  setSettings: (settings, tools) => set({ settings, tools }),
  setTools: (tools) => set({ tools }),
}));
