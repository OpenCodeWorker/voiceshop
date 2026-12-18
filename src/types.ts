export interface Cue {
  id: string;
  start: number; // seconds on the timeline
  end: number;
  text: string;
}

export interface FxChain {
  preset: string;
  pitch: number; // semitones, -12..12
  formant: number; // semitones, -12..12
  eqLow: number; // dB, -18..18
  eqMid: number; // dB
  eqHigh: number; // dB
  denoise: number; // 0..1
  robot: number; // 0..1
  radio: number; // 0..1
  gainDb: number; // -24..24
  bypass: boolean;
}

export type TrackKind = 'video' | 'original' | 'voice' | 'subtitle';
export type ClipKind = 'video' | 'audio' | 'subtitle';

export interface Track {
  id: string;
  kind: TrackKind;
  name: string;
  muted: boolean;
  locked: boolean;
  armed: boolean; // record arm, voice tracks only
  volume: number; // linear 0..1.5
  height: number; // px
  color: string;
}

export interface Keyframe {
  id: string;
  t: number; // seconds relative to clip start
  v: number; // gain 0..2
}

export interface Clip {
  id: string;
  trackId: string;
  assetId: string | null;
  kind: ClipKind;
  name: string;
  start: number; // timeline seconds
  duration: number; // seconds
  inPoint: number; // source offset seconds
  gain: number; // linear 0..2
  keyframes: Keyframe[];
  fx: FxChain;
  color: string;
  muted?: boolean;
  cues?: Cue[]; // subtitle clips carry the cue list
  recorded?: boolean;
}

export interface Asset {
  id: string;
  name: string;
  kind: 'video' | 'audio';
  path: string;
  audioPath: string | null;
  thumbPath: string | null;
  url?: string | null;
  audioUrl?: string | null;
  thumbUrl?: string | null;
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  hasVideo: boolean;
  peaks?: number[]; // normalised 0..1 envelope for timeline drawing
  origin?: string;
  owner?: string; // client id that created the asset, for party asset transfer
}

export interface Note {
  id: string;
  time: number; // timeline seconds
  text: string;
  author: string;
  color: string;
  createdAt: number;
  resolved?: boolean;
}

export interface Project {
  id: string;
  version: 1;
  name: string;
  fps: number;
  width: number;
  height: number;
  sampleRate: number;
  assets: Asset[];
  tracks: Track[];
  clips: Clip[];
  notes: Note[];
  createdAt: number;
  updatedAt: number;
}

export interface PeerInfo {
  id: string;
  name: string;
  self?: boolean;
  color?: string;
}

export interface Presence {
  peerId: string;
  name: string;
  color: string;
  playhead: number;
  selection: string | null;
  activity: string | null;
  updatedAt: number;
}

export type Op =
  | { t: 'project.meta'; patch: Partial<Pick<Project, 'name' | 'fps' | 'width' | 'height'>> }
  | { t: 'project.replace'; project: Project }
  | { t: 'asset.add'; asset: Asset }
  | { t: 'asset.update'; id: string; patch: Partial<Asset> }
  | { t: 'track.add'; track: Track }
  | { t: 'track.update'; id: string; patch: Partial<Track> }
  | { t: 'track.remove'; id: string }
  | { t: 'clip.add'; clip: Clip }
  | { t: 'clip.update'; id: string; patch: Partial<Clip> }
  | { t: 'clip.remove'; id: string }
  | { t: 'subtitle.set'; clipId: string; cues: Cue[] }
  | { t: 'note.add'; note: Note }
  | { t: 'note.update'; id: string; patch: Partial<Note> }
  | { t: 'note.remove'; id: string };
