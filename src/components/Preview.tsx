import React, { useEffect, useMemo, useRef } from 'react';
import { activeCue, nextCue } from '../lib/subtitles';
import { formatTime, projectDuration, subtitleCues } from '../state/project';
import { useStore } from '../state/store';
import { seek, togglePlayback } from '../lib/playback';
import type { Clip, Project } from '../types';

export function videoClipAt(project: Project, t: number): Clip | null {
  const videoTracks = new Set(project.tracks.filter((tr) => tr.kind === 'video').map((tr) => tr.id));
  const hits = project.clips
    .filter((c) => c.kind === 'video' && !c.muted && videoTracks.has(c.trackId))
    .filter((c) => t >= c.start - 1e-3 && t < c.start + c.duration)
    .sort((a, b) => {
      const ia = project.tracks.findIndex((tr) => tr.id === a.trackId);
      const ib = project.tracks.findIndex((tr) => tr.id === b.trackId);
      return ia - ib;
    });
  return hits[0] || null;
}

function Teleprompter() {
  const project = useStore((s) => s.project);
  const playhead = useStore((s) => s.ui.playhead);
  const cues = useMemo(() => subtitleCues(project), [project]);
  const active = activeCue(cues, playhead);
  const next = nextCue(cues, playhead);

  if (!cues.length) {
    return (
      <div className="teleprompter empty">
        <div className="tele-label">Teleprompter</div>
        <div className="tele-empty">Import an .srt or .vtt to cue voice actors here.</div>
      </div>
    );
  }

  const untilNext = next ? Math.max(0, next.start - playhead) : null;

  return (
    <div className="teleprompter">
      <div className="tele-label">Teleprompter · cue {active ? cues.findIndex((c) => c.id === active.id) + 1 : '—'} / {cues.length}</div>
      <div className={`tele-active ${active ? 'live' : ''}`}>{active ? active.text : '— stand by —'}</div>
      {next ? (
        <div className="tele-next">
          <span className="tele-next-tag">NEXT{untilNext !== null ? ` in ${untilNext.toFixed(1)}s` : ''}</span>
          <span className="tele-next-text">{next.text}</span>
        </div>
      ) : active ? (
        <div className="tele-next"><span className="tele-next-tag">END OF SCRIPT</span></div>
      ) : null}
    </div>
  );
}

export default function Preview() {
  const project = useStore((s) => s.project);
  const playhead = useStore((s) => s.ui.playhead);
  const playing = useStore((s) => s.ui.playing);
  const teleprompter = useStore((s) => s.ui.teleprompter);
  const setUI = useStore((s) => s.setUI);
  const videoRef = useRef<HTMLVideoElement>(null);
  const targetRef = useRef(0);
  const playingRef = useRef(false);
  // Last seek request sent to the <video>; used to avoid re-issuing the same
  // seek every frame while paused/scrubbing.
  const seekTargetRef = useRef<number | null>(null);

  const active = useMemo(() => videoClipAt(project, playhead), [project, playhead]);
  const asset = useMemo(
    () => (active?.assetId ? project.assets.find((a) => a.id === active.assetId) ?? null : null),
    [project.assets, active?.assetId],
  );
  const duration = projectDuration(project);

  // Swap the video source only when the clip's asset changes.
  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    if (!asset?.url) {
      v.pause();
      seekTargetRef.current = null;
      if (v.getAttribute('src')) {
        v.removeAttribute('src');
        delete v.dataset.assetId;
        v.load();
      }
      return;
    }
    if (v.dataset.assetId !== asset.id) {
      v.dataset.assetId = asset.id;
      seekTargetRef.current = null;
      v.src = asset.url;
      v.load();
    }
  }, [asset?.id, asset?.url]);

  const requestVideoSeek = (target: number) => {
    const v = videoRef.current;
    if (!v) return;
    try {
      v.currentTime = target;
      seekTargetRef.current = target;
    } catch {
      /* metadata not ready; onLoadedMetadata retries */
    }
  };

  useEffect(() => {
    const v = videoRef.current;
    if (!v || !active) return;
    const target = Math.max(0, active.inPoint + (playhead - active.start));
    targetRef.current = target;
    playingRef.current = playing;
    if (v.readyState >= 1) {
      if (playing) {
        // While a seek is in flight, v.currentTime still reports the old
        // position. Comparing drift every frame would re-issue currentTime
        // each tick, cancelling the pending seek forever and freezing the
        // picture. Wait for the seek to land, then correct only if still off.
        if (!v.seeking) {
          const drift = Math.abs(v.currentTime - target);
          if (drift > 0.22) requestVideoSeek(target);
        }
      } else {
        const pending = seekTargetRef.current;
        const sameRequest = pending !== null && Math.abs(pending - target) < 0.004;
        if (!sameRequest && Math.abs(v.currentTime - target) > 0.02) {
          requestVideoSeek(target);
        }
      }
    }
    if (playing) {
      if (v.paused) v.play().catch(() => {});
    } else if (!v.paused) {
      v.pause();
    }
  }, [playhead, playing, active?.id, active?.inPoint, active?.start]);

  const onLoadedMetadata = () => {
    const v = videoRef.current;
    if (!v) return;
    requestVideoSeek(targetRef.current);
    if (playingRef.current) v.play().catch(() => {});
  };

  const onSeeked = () => {
    // The element has landed; clear the pending marker so paused scrubs can
    // request the next position cleanly.
    seekTargetRef.current = null;
  };

  const hasAnything = project.clips.length > 0;

  return (
    <section className="preview">
      <div className="preview-stage">
        <div className="preview-frame">
          <video
            ref={videoRef}
            className="preview-video"
            muted
            playsInline
            preload="auto"
            onLoadedMetadata={onLoadedMetadata}
            onSeeked={onSeeked}
            style={{ display: active && asset ? 'block' : 'none' }}
          />
          {!active || !asset ? (
            <div className="preview-empty">
              <div className="preview-empty-title">{hasAnything ? 'No video at playhead' : 'Import a video or drop in audio to start dubbing'}</div>
              <div className="preview-empty-sub">
                {active ? (asset ? '' : 'missing asset') : 'MP4 · MOV · MKV · WAV · MP3'}
              </div>
            </div>
          ) : null}
          {teleprompter ? <Teleprompter /> : null}
        </div>
      </div>

      <div className="transport">
        <button className="tbtn-lg" title="Go to start" onClick={() => seek(0)}>⏮</button>
        <button className="tbtn-lg" title="Back 1s" onClick={() => seek(Math.max(0, playhead - 1))}>−1s</button>
        <button className="play-btn" title="Play / Pause (Space)" onClick={togglePlayback}>
          {playing ? '❚❚' : '▶'}
        </button>
        <button className="tbtn-lg" title="Forward 1s" onClick={() => seek(playhead + 1)}>+1s</button>
        <div className="time-readout">
          <span className="tc">{formatTime(playhead, project.fps)}</span>
          <span className="tc-dim">/ {formatTime(duration, project.fps)}</span>
        </div>
        <div className="transport-spacer" />
        <label className="check">
          <input
            type="checkbox"
            checked={teleprompter}
            onChange={(e) => setUI({ teleprompter: e.target.checked })}
          />
          Teleprompter overlay
        </label>
        <span className="preview-res">{project.width}×{project.height} · {project.fps}fps</span>
      </div>
    </section>
  );
}
