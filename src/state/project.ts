import type { Clip, Cue, FxChain, Keyframe, Op, Project, Track, TrackKind } from '../types';
import { DEFAULT_FX } from '../audio/presets';

let counter = 0;
export function uid(prefix = 'id'): string {
  counter = (counter + 1) % 1_000_000;
  return `${prefix}_${Date.now().toString(36)}${counter.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export const KIND_COLORS: Record<TrackKind, string> = {
  video: '#3b6ea5',
  original: '#3f7a5c',
  voice: '#8a5bb8',
  subtitle: '#a8792f',
};

export const KIND_LABELS: Record<TrackKind, string> = {
  video: 'Video',
  original: 'Original audio',
  voice: 'Voiceover',
  subtitle: 'Subtitles',
};

export function freshFx(): FxChain {
  return { ...DEFAULT_FX };
}

export function makeTrack(kind: TrackKind, name: string, over: Partial<Track> = {}): Track {
  return {
    id: uid('trk'),
    kind,
    name,
    muted: false,
    locked: false,
    armed: false,
    volume: 1,
    height: kind === 'video' ? 64 : kind === 'subtitle' ? 40 : 56,
    color: KIND_COLORS[kind],
    ...over,
  };
}

export function createProject(name = 'Untitled dubbing project'): Project {
  const now = Date.now();
  const tracks: Track[] = [
    makeTrack('video', 'V1 · Video', { height: 68 }),
    makeTrack('original', 'A1 · Original audio'),
    makeTrack('voice', 'VO1 · Voiceover', { armed: true }),
    makeTrack('voice', 'VO2 · Voiceover'),
    makeTrack('subtitle', 'S1 · Subtitles', { height: 40 }),
  ];
  return {
    id: uid('prj'),
    version: 1,
    name,
    fps: 30,
    width: 1920,
    height: 1080,
    sampleRate: 48000,
    assets: [],
    tracks,
    clips: [],
    notes: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function makeClip(over: Partial<Clip> & Pick<Clip, 'trackId' | 'kind'>): Clip {
  return {
    id: uid('clip'),
    assetId: null,
    name: 'Clip',
    start: 0,
    duration: 1,
    inPoint: 0,
    gain: 1,
    keyframes: [],
    fx: freshFx(),
    color: KIND_COLORS[over.kind === 'video' ? 'video' : over.kind === 'subtitle' ? 'subtitle' : 'voice'],
    ...over,
  };
}

export function clipEnd(clip: Clip): number {
  return clip.start + Math.max(0, clip.duration);
}

export function projectDuration(project: Project): number {
  let end = 0;
  for (const clip of project.clips) {
    if (clip.kind === 'subtitle') continue;
    const e = clipEnd(clip);
    if (e > end) end = e;
  }
  return end;
}

export function subtitleCues(project: Project): Cue[] {
  const clip = project.clips.find((c) => c.kind === 'subtitle');
  return clip?.cues ? [...clip.cues].sort((a, b) => a.start - b.start) : [];
}

export function cloneProject(project: Project): Project {
  return JSON.parse(JSON.stringify(project)) as Project;
}

function sortClips(clips: Clip[]): Clip[] {
  return [...clips].sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
}

/**
 * Pure project reducer. Both the host and guests run every op through this
 * function so a synced session converges to the same timeline.
 */
export function applyOp(project: Project, op: Op): Project {
  switch (op.t) {
    case 'project.meta':
      return { ...project, ...op.patch, updatedAt: Date.now() };
    case 'project.replace':
      return cloneProject(op.project);
    case 'asset.add': {
      if (project.assets.some((a) => a.id === op.asset.id)) return project;
      return { ...project, assets: [...project.assets, op.asset], updatedAt: Date.now() };
    }
    case 'asset.update': {
      if (!project.assets.some((a) => a.id === op.id)) return project;
      return {
        ...project,
        assets: project.assets.map((a) => (a.id === op.id ? { ...a, ...op.patch } : a)),
        updatedAt: Date.now(),
      };
    }
    case 'note.add': {
      const notes = project.notes || [];
      if (notes.some((n) => n.id === op.note.id)) return project;
      return { ...project, notes: [...notes, op.note], updatedAt: Date.now() };
    }
    case 'note.update': {
      const notes = project.notes || [];
      if (!notes.some((n) => n.id === op.id)) return project;
      return {
        ...project,
        notes: notes.map((n) => (n.id === op.id ? { ...n, ...op.patch } : n)),
        updatedAt: Date.now(),
      };
    }
    case 'note.remove': {
      const notes = project.notes || [];
      if (!notes.some((n) => n.id === op.id)) return project;
      return { ...project, notes: notes.filter((n) => n.id !== op.id), updatedAt: Date.now() };
    }
    case 'track.add':
      if (project.tracks.some((t) => t.id === op.track.id)) return project;
      return { ...project, tracks: [...project.tracks, op.track], updatedAt: Date.now() };
    case 'track.update':
      return {
        ...project,
        tracks: project.tracks.map((t) => (t.id === op.id ? { ...t, ...op.patch, id: t.id, kind: t.kind } : t)),
        updatedAt: Date.now(),
      };
    case 'track.remove': {
      const tracks = project.tracks.filter((t) => t.id !== op.id);
      const clips = project.clips.filter((c) => c.trackId !== op.id);
      return { ...project, tracks, clips, updatedAt: Date.now() };
    }
    case 'clip.add':
      if (project.clips.some((c) => c.id === op.clip.id)) return project;
      return { ...project, clips: sortClips([...project.clips, op.clip]), updatedAt: Date.now() };
    case 'clip.update':
      return {
        ...project,
        clips: sortClips(
          project.clips.map((c) => (c.id === op.id ? { ...c, ...op.patch, id: c.id, trackId: op.patch.trackId ?? c.trackId } : c)),
        ),
        updatedAt: Date.now(),
      };
    case 'clip.remove':
      return { ...project, clips: project.clips.filter((c) => c.id !== op.id), updatedAt: Date.now() };
    case 'subtitle.set':
      return {
        ...project,
        clips: project.clips.map((c) => (c.id === op.clipId ? { ...c, cues: op.cues } : c)),
        updatedAt: Date.now(),
      };
    default:
      return project;
  }
}

/**
 * Keep a clip inside the track it belongs to: start never goes negative and
 * trims never pass the source bounds.
 */
export function clampClip(clip: Clip, sourceDuration: number | null): Clip {
  const duration = Math.max(0.05, clip.duration);
  const start = Math.max(0, clip.start);
  let inPoint = Math.max(0, clip.inPoint);
  let dur = duration;
  if (sourceDuration && sourceDuration > 0) {
    if (inPoint > sourceDuration - 0.05) inPoint = Math.max(0, sourceDuration - 0.05);
    dur = Math.min(dur, Math.max(0.05, sourceDuration - inPoint));
  }
  const keyframes = clip.keyframes
    .map((k) => ({ ...k, t: Math.max(0, Math.min(dur, k.t)), v: Math.max(0, Math.min(2, k.v)) }))
    .sort((a, b) => a.t - b.t);
  return { ...clip, start, duration: dur, inPoint, keyframes };
}

export function formatTime(seconds: number, fps = 30): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const total = Math.floor(safe + 1e-6);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const frames = Math.floor((safe - total) * fps + 1e-6);
  const pad = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}:${pad(frames)}`;
}

export function makeKeyframe(t: number, v: number): Keyframe {
  return { id: uid('kf'), t, v };
}
