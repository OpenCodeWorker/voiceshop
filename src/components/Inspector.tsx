import React from 'react';
import FxEditor from './FxEditor';
import { clampFx } from '../audio/presets';
import { gainAt, getEngine } from '../audio/engine';
import { pausePlayback } from '../lib/playback';
import { KIND_LABELS } from '../state/project';
import { useStore } from '../state/store';
import type { Clip, FxChain } from '../types';

const RESOLUTIONS = [
  { label: '1920 × 1080', w: 1920, h: 1080 },
  { label: '1280 × 720', w: 1280, h: 720 },
  { label: '1080 × 1920 (vertical)', w: 1080, h: 1920 },
  { label: '1080 × 1080 (square)', w: 1080, h: 1080 },
  { label: '3840 × 2160 (4K)', w: 3840, h: 2160 },
];

export function ProjectInspector() {
  const project = useStore((s) => s.project);
  const dispatch = useStore((s) => s.dispatch);

  return (
    <div className="inspector-body">
      <div className="insp-section">
        <div className="insp-title">Project</div>
        <label className="field">
          <span>Name</span>
          <input
            value={project.name}
            onChange={(e) => dispatch({ t: 'project.meta', patch: { name: e.target.value } })}
          />
        </label>
        <label className="field">
          <span>Frame rate</span>
          <select
            value={project.fps}
            onChange={(e) => dispatch({ t: 'project.meta', patch: { fps: Number(e.target.value) } })}
          >
            {[24, 25, 30, 50, 60].map((f) => (
              <option key={f} value={f}>{f} fps</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Canvas</span>
          <select
            value={`${project.width}x${project.height}`}
            onChange={(e) => {
              const [w, h] = e.target.value.split('x').map(Number);
              dispatch({ t: 'project.meta', patch: { width: w, height: h } });
            }}
          >
            {RESOLUTIONS.map((r) => (
              <option key={r.label} value={`${r.w}x${r.h}`}>{r.label}</option>
            ))}
            {!RESOLUTIONS.some((r) => r.w === project.width && r.h === project.height) ? (
              <option value={`${project.width}x${project.height}`}>{project.width} × {project.height}</option>
            ) : null}
          </select>
        </label>
      </div>
      <div className="insp-hint">
        Select a clip on the timeline to edit its gain, keyframes and voice FX. Double-click a clip to drop a volume keyframe.
      </div>
      <div className="insp-stats">
        <div><span>Tracks</span><b>{project.tracks.length}</b></div>
        <div><span>Clips</span><b>{project.clips.length}</b></div>
        <div><span>Assets</span><b>{project.assets.length}</b></div>
        <div><span>Sample rate</span><b>{project.sampleRate} Hz</b></div>
      </div>
    </div>
  );
}

export default function Inspector() {
  const clip = useStore((s) => (s.ui.selectedClipId ? s.project.clips.find((c) => c.id === s.ui.selectedClipId) ?? null : null));
  const track = useStore((s) => (clip ? s.project.tracks.find((t) => t.id === clip.trackId) ?? null : null));
  const asset = useStore((s) => (clip?.assetId ? s.project.assets.find((a) => a.id === clip.assetId) ?? null : null));
  const dispatch = useStore((s) => s.dispatch);
  const toast = useStore((s) => s.toast);

  if (!clip) return <ProjectInspector />;

  const update = (patch: Partial<Clip>) => dispatch({ t: 'clip.update', id: clip.id, patch });

  const setFx = (fx: FxChain) => update({ fx });

  const audition = async () => {
    if (!asset?.audioUrl) {
      toast('This clip has no audio to audition.', 'info');
      return;
    }
    pausePlayback();
    try {
      await getEngine().previewClip(clip, asset);
    } catch (err) {
      toast(`Audition failed: ${(err as Error).message}`, 'error');
    }
  };

  return (
    <div className="inspector-body">
      <div className="insp-section">
        <div className="insp-title">
          Clip <span className="chip">{KIND_LABELS[track?.kind || 'voice']}</span>
          {clip.recorded ? <span className="chip rec">recorded</span> : null}
        </div>
        <label className="field">
          <span>Name</span>
          <input value={clip.name} onChange={(e) => update({ name: e.target.value })} />
        </label>
        <div className="field-grid">
          <label className="field">
            <span>Start (s)</span>
            <input
              type="number"
              step={0.01}
              min={0}
              value={Number(clip.start.toFixed(3))}
              onChange={(e) => update({ start: Math.max(0, Number(e.target.value) || 0) })}
            />
          </label>
          <label className="field">
            <span>Duration (s)</span>
            <input
              type="number"
              step={0.01}
              min={0.05}
              value={Number(clip.duration.toFixed(3))}
              onChange={(e) => update({ duration: Math.max(0.05, Number(e.target.value) || 0.05) })}
            />
          </label>
          <label className="field">
            <span>In-point (s)</span>
            <input
              type="number"
              step={0.01}
              min={0}
              value={Number(clip.inPoint.toFixed(3))}
              onChange={(e) => update({ inPoint: Math.max(0, Number(e.target.value) || 0) })}
            />
          </label>
          <label className="field">
            <span>Source (s)</span>
            <input value={asset ? asset.duration.toFixed(2) : '—'} readOnly />
          </label>
        </div>
        <label className="fx-row">
          <span className="fx-label">Clip gain</span>
          <input
            type="range"
            min={0}
            max={2}
            step={0.01}
            value={clip.gain}
            onChange={(e) => update({ gain: Number(e.target.value) })}
          />
          <span className="fx-value">{Math.round(clip.gain * 100)}%</span>
        </label>
        <label className="check small">
          <input type="checkbox" checked={Boolean(clip.muted)} onChange={(e) => update({ muted: e.target.checked })} />
          Mute this clip
        </label>
      </div>

      <div className="insp-section">
        <div className="insp-title">Volume keyframes</div>
        {clip.keyframes.length === 0 ? (
          <div className="insp-hint small">None. Double-click anywhere on the clip to add one, drag it vertically to shape the gain.</div>
        ) : (
          <div className="kf-list">
            {[...clip.keyframes]
              .sort((a, b) => a.t - b.t)
              .map((kf) => (
                <div className="kf-row" key={kf.id}>
                  <span>t = {kf.t.toFixed(2)}s</span>
                  <input
                    type="range"
                    min={0}
                    max={2}
                    step={0.01}
                    value={kf.v}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      update({ keyframes: clip.keyframes.map((k) => (k.id === kf.id ? { ...k, v } : k)) });
                    }}
                  />
                  <span>{Math.round(gainAt({ ...clip, keyframes: [kf] }, kf.t) * 100)}%</span>
                  <button
                    className="icon-btn danger"
                    title="Remove keyframe"
                    onClick={() => update({ keyframes: clip.keyframes.filter((k) => k.id !== kf.id) })}
                  >
                    ✕
                  </button>
                </div>
              ))}
          </div>
        )}
      </div>

      {clip.kind === 'audio' ? (
        <div className="insp-section">
          <div className="insp-title">
            Voice changer / audio FX
            <button className="btn small" onClick={audition}>▶ Audition with FX</button>
          </div>
          <FxEditor fx={clip.fx} onChange={setFx} />
          <div className="insp-hint small">
            FX is non-destructive: it is re-applied on every preview and in the exported mix. Original take stays on disk.
          </div>
        </div>
      ) : null}
    </div>
  );
}
