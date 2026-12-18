import React from 'react';
import { formatTime, projectDuration } from '../state/project';
import { useStore } from '../state/store';

export default function StatusBar() {
  const project = useStore((s) => s.project);
  const playhead = useStore((s) => s.ui.playhead);
  const playing = useStore((s) => s.ui.playing);
  const zoom = useStore((s) => s.ui.zoom);
  const lastAutosaveAt = useStore((s) => s.lastAutosaveAt);
  const dirty = useStore((s) => s.dirty);
  const party = useStore((s) => s.party);
  const tools = useStore((s) => s.tools);
  const recording = useStore((s) => s.recording);

  return (
    <footer className="statusbar">
      <div className="sb-item mono">{formatTime(playhead, project.fps)}</div>
      <div className="sb-item dim">dur {formatTime(projectDuration(project), project.fps)}</div>
      <div className="sb-item dim">{playing ? '▶ playing' : '❚❚ paused'}</div>
      <div className="sb-item dim">zoom {Math.round(zoom)} px/s</div>
      <div className="sb-spacer" />
      {recording.active ? (
        <div className="sb-item rec"><span className="rec-dot" /> REC {recording.elapsed.toFixed(1)}s</div>
      ) : null}
      {party.role !== 'idle' ? (
        <div className="sb-item party">
          ● {party.role === 'host' ? 'Hosting' : 'In party'} {party.code} · {party.peers.length} peer{party.peers.length === 1 ? '' : 's'}
        </div>
      ) : null}
      <div className="sb-item dim">
        {tools.ffmpeg ? 'FFmpeg ready' : 'FFmpeg missing — set path in Settings'}
      </div>
      <div className="sb-item dim">
        {dirty ? 'unsaved changes' : 'saved'}
        {lastAutosaveAt ? ` · autosaved ${new Date(lastAutosaveAt).toLocaleTimeString()}` : ''}
      </div>
    </footer>
  );
}
