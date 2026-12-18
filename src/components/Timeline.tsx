import React, { useCallback, useEffect, useMemo, useRef } from 'react';
import { gainAt } from '../audio/engine';
import { KIND_LABELS, clipEnd, makeKeyframe, projectDuration, uid } from '../state/project';
import { useStore } from '../state/store';
import { scrubBegin, scrubEnd, scrubMove } from '../lib/playback';
import type { Clip, Project, Track } from '../types';

const HEADER_W = 188;
const RULER_H = 26;
const MIN_ZOOM = 10;
const MAX_ZOOM = 400;

function snapCandidates(project: Project, excludeClipId: string, playhead: number): number[] {
  const out = [0, playhead];
  for (const c of project.clips) {
    if (c.id === excludeClipId) continue;
    out.push(c.start, clipEnd(c));
    if (c.cues) for (const cue of c.cues) out.push(cue.start, cue.end);
  }
  return out;
}

function snapValue(value: number, candidates: number[], toleranceSec: number): number {
  let best = value;
  let bestDist = toleranceSec;
  for (const c of candidates) {
    const d = Math.abs(c - value);
    if (d < bestDist) {
      bestDist = d;
      best = c;
    }
  }
  return best;
}

function Waveform({
  peaks,
  inPoint,
  duration,
  sourceDuration,
  width,
  height,
  color,
}: {
  peaks?: number[];
  inPoint: number;
  duration: number;
  sourceDuration: number;
  width: number;
  height: number;
  color: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const w = Math.max(1, Math.floor(width));
    const h = Math.max(1, Math.floor(height));
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);
    if (!peaks || !peaks.length || !sourceDuration) {
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      ctx.fillRect(0, h / 2, w, 1);
      return;
    }
    const mid = h / 2;
    ctx.fillStyle = color;
    const from = (inPoint / sourceDuration) * peaks.length;
    const span = (duration / sourceDuration) * peaks.length;
    const stepPx = 2;
    for (let x = 0; x < w; x += stepPx) {
      const idx = Math.floor(from + (x / w) * span);
      const a = peaks[Math.max(0, Math.min(peaks.length - 1, idx))] || 0;
      const b = peaks[Math.max(0, Math.min(peaks.length - 1, idx + 1))] || a;
      const amp = Math.max(a, b) * (mid - 1);
      ctx.fillRect(x, mid - amp, stepPx - 1, amp * 2);
    }
  }, [peaks, inPoint, duration, sourceDuration, width, height, color]);
  return <canvas ref={ref} className="clip-wave" style={{ width, height }} />;
}

/** Small thumbnail strip for video clips. */
function VideoStrip({ thumbUrl, width, height }: { thumbUrl?: string | null; width: number; height: number }) {
  if (!thumbUrl) return null;
  const tiles = Math.max(1, Math.ceil(width / 96));
  return (
    <div className="clip-strip" style={{ height }}>
      {Array.from({ length: Math.min(tiles, 24) }).map((_, i) => (
        <img key={i} src={thumbUrl} alt="" draggable={false} />
      ))}
    </div>
  );
}

interface ClipViewProps {
  clip: Clip;
  track: Track;
  zoom: number;
}

function ClipView({ clip, track, zoom }: ClipViewProps) {
  const selected = useStore((s) => s.ui.selectedClipId === clip.id);
  const tool = useStore((s) => s.ui.tool);
  const presences = useStore((s) => s.presences);
  const showActivity = useStore((s) => s.party.showActivity);
  const asset = useStore((s) => (clip.assetId ? s.project.assets.find((a) => a.id === clip.assetId) : undefined));

  const width = Math.max(6, clip.duration * zoom);
  const height = track.height - 6;

  const selectedBy = showActivity
    ? Object.values(presences).find((p) => p.selection === clip.id)
    : undefined;

  const onPointerDown = (e: React.PointerEvent, mode: 'move' | 'trim-l' | 'trim-r') => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const store = useStore.getState();
    if (track.locked) {
      store.toast('Track is locked.', 'info');
      return;
    }
    if (store.ui.tool === 'razor' && mode === 'move') {
      const laneRect = (e.currentTarget.parentElement as HTMLElement).getBoundingClientRect();
      const localX = e.clientX - laneRect.left;
      splitClipAt(clip, Math.max(0, Math.min(clip.duration, localX / store.ui.zoom)));
      return;
    }
    store.setUI({ selectedClipId: clip.id, selectedTrackId: track.id });
    store.setUI({ activity: mode === 'move' ? `moving “${clip.name}”` : `trimming “${clip.name}”` });

    const startX = e.clientX;
    const orig = { ...clip, keyframes: [...clip.keyframes] };
    const zoomAtStart = store.ui.zoom;
    const sourceDur = asset?.duration ?? null;
    let lastPatch: Partial<Clip> = {};

    const onMove = (ev: PointerEvent) => {
      const dx = (ev.clientX - startX) / zoomAtStart;
      const st = useStore.getState();
      const snaps = st.ui.snap ? snapCandidates(st.project, clip.id, st.ui.playhead) : [];
      const tol = 8 / zoomAtStart;
      const patch: Partial<Clip> = {};

      if (mode === 'move') {
        let ns = Math.max(0, orig.start + dx);
        ns = snapValue(ns, snaps, tol);
        patch.start = Math.max(0, ns);
      } else if (mode === 'trim-r') {
        let end = orig.start + Math.max(0.05, orig.duration + dx);
        if (sourceDur && sourceDur > 0) end = Math.min(end, orig.start + (sourceDur - orig.inPoint));
        end = snapValue(end, snaps, tol);
        patch.duration = Math.max(0.05, end - orig.start);
        if (sourceDur && sourceDur > 0) patch.duration = Math.min(patch.duration, sourceDur - orig.inPoint);
      } else {
        let minDx = -orig.inPoint;
        let maxDx = orig.duration - 0.05;
        let d = Math.max(minDx, Math.min(maxDx, dx));
        let ns = orig.start + d;
        const snapped = snapValue(ns, snaps, tol);
        d = snapped - orig.start;
        d = Math.max(minDx, Math.min(maxDx, d));
        ns = Math.max(0, orig.start + d);
        d = ns - orig.start;
        patch.start = ns;
        patch.inPoint = Math.max(0, orig.inPoint + d);
        patch.duration = orig.duration - d;
      }
      lastPatch = patch;
      st.dispatch({ t: 'clip.update', id: clip.id, patch });
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      const st = useStore.getState();
      st.setUI({ activity: null });
      if (Object.keys(lastPatch).length) {
        st.dispatch({ t: 'clip.update', id: clip.id, patch: lastPatch });
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    if (clip.kind === 'subtitle') return;
    const st = useStore.getState();
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const localT = Math.max(0, Math.min(clip.duration, (e.clientX - rect.left) / st.ui.zoom));
    const kf = makeKeyframe(localT, gainAt(clip, localT));
    st.dispatch({ t: 'clip.update', id: clip.id, patch: { keyframes: [...clip.keyframes, kf] } });
  };

  const onKeyframeDown = (e: React.PointerEvent, kfId: string) => {
    e.stopPropagation();
    e.preventDefault();
    const st = useStore.getState();
    const kf = clip.keyframes.find((k) => k.id === kfId);
    if (!kf) return;
    const el = e.currentTarget.parentElement as HTMLElement;
    const rect = el.getBoundingClientRect();
    const startY = e.clientY;

    const onMove = (ev: PointerEvent) => {
      const dy = (startY - ev.clientY) / Math.max(10, rect.height);
      const nextV = Math.max(0, Math.min(2, kf.v + dy * 2));
      const keyframes = clip.keyframes.map((k) => (k.id === kfId ? { ...k, v: nextV } : k));
      st.dispatch({ t: 'clip.update', id: clip.id, patch: { keyframes } });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const onKeyframeDouble = (e: React.MouseEvent, kfId: string) => {
    e.stopPropagation();
    const st = useStore.getState();
    st.dispatch({
      t: 'clip.update',
      id: clip.id,
      patch: { keyframes: clip.keyframes.filter((k) => k.id !== kfId) },
    });
  };

  const kfPoints = useMemo(() => {
    const pts: { id: string | null; t: number; v: number }[] = [];
    pts.push({ id: null, t: 0, v: clip.keyframes.length ? gainAt(clip, 0) : clip.gain });
    for (const k of [...clip.keyframes].sort((a, b) => a.t - b.t)) pts.push({ id: k.id, t: k.t, v: k.v });
    pts.push({ id: null, t: clip.duration, v: clip.keyframes.length ? gainAt(clip, clip.duration) : clip.gain });
    return pts;
  }, [clip]);

  const clipClass = [
    'clip',
    `clip-${clip.kind}`,
    selected ? 'selected' : '',
    clip.muted ? 'muted' : '',
    clip.recorded ? 'recorded' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const fxBadge =
    clip.kind === 'audio' && clip.fx && !clip.fx.bypass && (clip.fx.preset !== 'none' || Math.abs(clip.fx.pitch) > 0.01)
      ? clip.fx.preset === 'custom' || clip.fx.preset === 'none'
        ? 'FX'
        : clip.fx.preset.toUpperCase()
      : null;

  return (
    <div
      className={clipClass}
      style={{
        left: clip.start * zoom,
        width,
        height,
        background: clip.color,
        boxShadow: selectedBy ? `0 0 0 2px ${selectedBy.color}` : undefined,
      }}
      onPointerDown={(e) => onPointerDown(e, 'move')}
      onDoubleClick={onDoubleClick}
      title={`${clip.name} · ${clip.duration.toFixed(2)}s · gain ${clip.gain.toFixed(2)}`}
    >
      <div className="clip-head">
        {clip.recorded ? <span className="clip-rec" /> : null}
        <span className="clip-name">{clip.name}</span>
        {fxBadge ? <span className="clip-badge">{fxBadge}</span> : null}
        {clip.keyframes.length ? <span className="clip-badge kf">KF {clip.keyframes.length}</span> : null}
      </div>

      {clip.kind === 'audio' && asset ? (
        <Waveform
          peaks={asset.peaks}
          inPoint={clip.inPoint}
          duration={clip.duration}
          sourceDuration={asset.duration}
          width={Math.min(width, 8000)}
          height={Math.max(4, height - 22)}
          color="rgba(255,255,255,0.55)"
        />
      ) : null}

      {clip.kind === 'video' && asset ? (
        <VideoStrip thumbUrl={asset.thumbUrl} width={width} height={Math.max(8, height - 18)} />
      ) : null}

      {clip.kind === 'subtitle' && clip.cues ? (
        <div className="clip-cues">
          {clip.cues.slice(0, 40).map((cue) => (
            <span
              key={cue.id}
              className="cue-chip"
              style={{ left: cue.start * zoom, width: Math.max(4, (cue.end - cue.start) * zoom) }}
              title={cue.text}
            />
          ))}
        </div>
      ) : null}

      {clip.kind !== 'subtitle' && clip.keyframes.length > 0 ? (
        <svg className="clip-kf" width={width} height={height} style={{ pointerEvents: 'none' }}>
          <polyline
            points={kfPoints.map((p) => `${p.t * zoom},${height - 4 - (p.v / 2) * (height - 10)}`).join(' ')}
            fill="none"
            stroke="#ffd166"
            strokeWidth={1.5}
          />
          {kfPoints
            .filter((p) => p.id)
            .map((p) => (
              <circle
                key={p.id}
                cx={p.t * zoom}
                cy={height - 4 - (p.v / 2) * (height - 10)}
                r={4}
                fill="#ffd166"
                stroke="#1a1d22"
                style={{ pointerEvents: 'all', cursor: 'ns-resize' }}
                onPointerDown={(e) => onKeyframeDown(e, p.id!)}
                onDoubleClick={(e) => onKeyframeDouble(e, p.id!)}
              />
            ))}
        </svg>
      ) : null}

      {clip.kind !== 'subtitle' ? (
        <>
          <div className="trim trim-l" onPointerDown={(e) => onPointerDown(e, 'trim-l')} />
          <div className="trim trim-r" onPointerDown={(e) => onPointerDown(e, 'trim-r')} />
        </>
      ) : null}

      {tool === 'razor' ? <div className="razor-hint" /> : null}
    </div>
  );
}

function splitClipAt(clip: Clip, localT: number): void {
  const st = useStore.getState();
  if (localT < 0.05 || localT > clip.duration - 0.05) {
    st.toast('Razor must land inside the clip.', 'info');
    return;
  }
  const leftDur = localT;
  const rightDur = clip.duration - localT;
  const leftKeyframes = clip.keyframes.filter((k) => k.t <= localT + 1e-4);
  const rightKeyframes = clip.keyframes
    .filter((k) => k.t > localT + 1e-4)
    .map((k) => ({ ...k, t: k.t - localT }));

  const left: Clip = { ...clip, id: uid('clip'), duration: leftDur, keyframes: leftKeyframes };
  const right: Clip = {
    ...clip,
    id: uid('clip'),
    start: clip.start + localT,
    inPoint: clip.inPoint + localT,
    duration: rightDur,
    keyframes: rightKeyframes,
  };
  if (clip.kind === 'subtitle' && clip.cues) {
    left.cues = clip.cues.filter((c) => c.end <= clip.start + localT);
    right.cues = clip.cues
      .filter((c) => c.end > clip.start + localT)
      .map((c) => ({ ...c, id: uid('cue') }));
  }
  st.dispatch({ t: 'clip.remove', id: clip.id });
  st.dispatch({ t: 'clip.add', clip: left });
  st.dispatch({ t: 'clip.add', clip: right });
  st.setUI({ selectedClipId: left.id });
}

function TrackHeader({ track }: { track: Track }) {
  const dispatch = useStore((s) => s.dispatch);
  const setUI = useStore((s) => s.setUI);
  const selected = useStore((s) => s.ui.selectedTrackId === track.id);
  const canRemove = useStore((s) => s.project.tracks.length > 1);

  const arm = () => {
    const st = useStore.getState();
    for (const tr of st.project.tracks) {
      if (tr.id === track.id) continue;
      if (tr.armed) st.dispatch({ t: 'track.update', id: tr.id, patch: { armed: false } });
    }
    st.dispatch({ t: 'track.update', id: track.id, patch: { armed: !track.armed } });
    st.setUI({ selectedTrackId: track.id });
  };

  return (
    <div
      className={`track-head ${selected ? 'selected' : ''}`}
      style={{ height: track.height }}
      onClick={() => setUI({ selectedTrackId: track.id })}
    >
      <div className="track-color" style={{ background: track.color }} />
      <div className="track-head-body">
        <div className="track-name" title={`${track.name} · ${KIND_LABELS[track.kind]}`}>
          {track.name}
        </div>
        <div className="track-btns">
          <button
            className={`tbtn ${track.muted ? 'on mute' : ''}`}
            title="Mute"
            onClick={(e) => {
              e.stopPropagation();
              dispatch({ t: 'track.update', id: track.id, patch: { muted: !track.muted } });
            }}
          >
            M
          </button>
          {track.kind === 'voice' ? (
            <button
              className={`tbtn ${track.armed ? 'on rec' : ''}`}
              title="Arm for recording"
              onClick={(e) => {
                e.stopPropagation();
                arm();
              }}
            >
              ●
            </button>
          ) : null}
          <button
            className={`tbtn ${track.locked ? 'on' : ''}`}
            title="Lock"
            onClick={(e) => {
              e.stopPropagation();
              dispatch({ t: 'track.update', id: track.id, patch: { locked: !track.locked } });
            }}
          >
            {track.locked ? '🔒' : '🔓'}
          </button>
          {track.kind === 'voice' || track.kind === 'original' ? (
            <input
              className="track-vol"
              type="range"
              min={0}
              max={1.5}
              step={0.01}
              value={track.volume}
              title={`Volume ${Math.round(track.volume * 100)}%`}
              onClick={(e) => e.stopPropagation()}
              onChange={(e) => dispatch({ t: 'track.update', id: track.id, patch: { volume: Number(e.target.value) } })}
            />
          ) : null}
          {canRemove ? (
            <button
              className="tbtn danger"
              title="Delete track"
              onClick={(e) => {
                e.stopPropagation();
                dispatch({ t: 'track.remove', id: track.id });
              }}
            >
              ✕
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function TrackLane({ track, zoom }: { track: Track; zoom: number }) {
  const clips = useStore((s) => s.project.clips);
  const setUI = useStore((s) => s.setUI);
  const laneClips = clips.filter((c) => c.trackId === track.id);
  return (
    <div
      className={`track-lane lane-${track.kind} ${track.locked ? 'locked' : ''}`}
      style={{ height: track.height }}
      onPointerDown={() => setUI({ selectedClipId: null })}
    >
      {laneClips.map((clip) => (
        <ClipView key={clip.id} clip={clip} track={track} zoom={zoom} />
      ))}
    </div>
  );
}

function Ruler({ width, zoom, duration }: { width: number; zoom: number; duration: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(RULER_H * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, RULER_H);
    ctx.fillStyle = '#161b22';
    ctx.fillRect(0, 0, width, RULER_H);

    // Pick a tick spacing from the zoom so labels never collide.
    const targets = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
    let major = 1;
    for (const t of targets) {
      if (t * zoom >= 72) {
        major = t;
        break;
      }
    }
    const minor = major / 4;
    const total = Math.max(duration + 30, width / zoom);
    ctx.font = '10px ui-monospace, Consolas, monospace';
    ctx.textBaseline = 'top';

    for (let t = 0; t <= total; t += minor) {
      const x = Math.round(t * zoom) + 0.5;
      if (x > width) break;
      const isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-6;
      ctx.strokeStyle = isMajor ? '#4a5566' : '#2b3340';
      ctx.beginPath();
      ctx.moveTo(x, isMajor ? 8 : 16);
      ctx.lineTo(x, RULER_H);
      ctx.stroke();
      if (isMajor) {
        const m = Math.floor(t / 60);
        const s = t - m * 60;
        const label = m > 0 ? `${m}:${s < 10 ? '0' : ''}${Math.round(s * 10) / 10}` : `${Math.round(t * 10) / 10}s`;
        ctx.fillStyle = '#8b97a7';
        ctx.fillText(label, x + 4, 4);
      }
    }
  }, [width, zoom, duration]);

  const timeAt = (clientX: number): number => {
    const el = ref.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    const zoomNow = useStore.getState().ui.zoom;
    return Math.max(0, (clientX - rect.left) / zoomNow);
  };

  return (
    <canvas
      ref={ref}
      className="tl-ruler"
      style={{ width, height: RULER_H }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          /* synthetic pointer */
        }
        let last = timeAt(e.clientX);
        scrubBegin(last);
        useStore.getState().setUI({ activity: 'scrubbing' });
        const move = (ev: PointerEvent) => {
          last = timeAt(ev.clientX);
          scrubMove(last);
        };
        const up = (ev: PointerEvent) => {
          last = timeAt(ev.clientX);
          cleanup();
          scrubEnd(last);
        };
        const cancel = () => {
          cleanup();
          scrubEnd(last);
        };
        const cleanup = () => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          window.removeEventListener('pointercancel', cancel);
          useStore.getState().setUI({ activity: null });
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', cancel);
      }}
      onWheel={(e) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        const st = useStore.getState();
        st.setUI({ zoom: Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, st.ui.zoom * (e.deltaY < 0 ? 1.15 : 0.87))) });
      }}
    />
  );
}

function PlayheadLine({ zoom }: { zoom: number }) {
  const playhead = useStore((s) => s.ui.playhead);
  return <div className="tl-playhead" style={{ transform: `translateX(${HEADER_W + playhead * zoom}px)` }} />;
}

function PresenceLayer({ zoom }: { zoom: number }) {
  const presences = useStore((s) => s.presences);
  const show = useStore((s) => s.party.showActivity);
  const role = useStore((s) => s.party.role);
  if (!show || role === 'idle') return null;
  return (
    <>
      {Object.values(presences).map((p) => (
        <div
          key={p.peerId}
          className="tl-peer-head"
          style={{ transform: `translateX(${HEADER_W + p.playhead * zoom}px)`, color: p.color }}
        >
          <div className="tl-peer-line" style={{ background: p.color }} />
          <div className="tl-peer-tag" style={{ background: p.color }}>
            {p.name}
            {p.activity ? ` · ${p.activity}` : ''}
          </div>
        </div>
      ))}
    </>
  );
}

export default function Timeline() {
  const project = useStore((s) => s.project);
  const zoom = useStore((s) => s.ui.zoom);
  const snap = useStore((s) => s.ui.snap);
  const tool = useStore((s) => s.ui.tool);
  const dispatch = useStore((s) => s.dispatch);
  const setUI = useStore((s) => s.setUI);
  const selectedClipId = useStore((s) => s.ui.selectedClipId);

  const scrollRef = useRef<HTMLDivElement>(null);
  const duration = projectDuration(project);
  const contentWidth = Math.max(1200, Math.ceil((duration + 20) * zoom));
  const totalHeight = RULER_H + project.tracks.reduce((a, t) => a + t.height, 0) + 8;

  const deleteSelected = useCallback(() => {
    if (!selectedClipId) return;
    dispatch({ t: 'clip.remove', id: selectedClipId });
    setUI({ selectedClipId: null });
  }, [dispatch, selectedClipId, setUI]);

  // Delete/Backspace removes the selected clip unless the user is typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        deleteSelected();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [deleteSelected]);

  const addTrack = (kind: 'voice' | 'video') => {
    const count = project.tracks.filter((t) => t.kind === kind).length + 1;
    const track: Track = {
      id: uid('trk'),
      kind,
      name: kind === 'voice' ? `VO${count} · Voiceover` : `V${count} · Video`,
      muted: false,
      locked: false,
      armed: false,
      volume: 1,
      height: kind === 'video' ? 68 : 56,
      color: kind === 'video' ? '#3b6ea5' : '#8a5bb8',
    };
    dispatch({ t: 'track.add', track });
  };

  const splitAtPlayhead = () => {
    const st = useStore.getState();
    const clip = st.project.clips.find((c) => c.id === st.ui.selectedClipId);
    if (!clip) {
      st.toast('Select a clip to split.', 'info');
      return;
    }
    splitClipAt(clip, st.ui.playhead - clip.start);
  };

  return (
    <section className="timeline">
      <div className="tl-toolbar">
        <div className="tl-title">Timeline</div>
        <div className="seg">
          <button className={tool === 'select' ? 'active' : ''} onClick={() => setUI({ tool: 'select' })} title="Select (V)">
            ⬉ Select
          </button>
          <button className={tool === 'razor' ? 'active' : ''} onClick={() => setUI({ tool: 'razor' })} title="Razor (C)">
            ✂ Razor
          </button>
        </div>
        <button className="btn" onClick={splitAtPlayhead} title="Split selected clip at playhead (B)">
          Split at playhead
        </button>
        <label className="check">
          <input type="checkbox" checked={snap} onChange={(e) => setUI({ snap: e.target.checked })} />
          Snap
        </label>
        <div className="tl-spacer" />
        <button className="btn" onClick={() => addTrack('voice')}>+ Voice track</button>
        <button className="btn" onClick={() => addTrack('video')}>+ Video track</button>
        <label className="zoom">
          Zoom
          <input
            type="range"
            min={MIN_ZOOM}
            max={MAX_ZOOM}
            step={1}
            value={zoom}
            onChange={(e) => setUI({ zoom: Number(e.target.value) })}
          />
          <span className="zoom-val">{Math.round(zoom)}px/s</span>
        </label>
      </div>

      <div className="tl-scroll" ref={scrollRef}>
        <div className="tl-inner" style={{ width: HEADER_W + contentWidth, height: totalHeight }}>
          <div className="tl-row tl-ruler-row">
            <div className="tl-corner" style={{ width: HEADER_W, height: RULER_H }}>
              <span>{formatDur(duration)}</span>
            </div>
            <Ruler width={contentWidth} zoom={zoom} duration={duration} />
          </div>
          {project.tracks.map((track) => (
            <div className="tl-row" key={track.id}>
              <TrackHeader track={track} />
              <TrackLane track={track} zoom={zoom} />
            </div>
          ))}
          <PlayheadLine zoom={zoom} />
          <PresenceLayer zoom={zoom} />
        </div>
      </div>
    </section>
  );
}

function formatDur(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}
