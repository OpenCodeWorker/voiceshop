import React, { useEffect, useState } from 'react';
import { useStore } from '../state/store';

export default function TitleBar() {
  const projectName = useStore((s) => s.project.name);
  const dirty = useStore((s) => s.dirty);
  const projectPath = useStore((s) => s.projectPath);
  const [maximized, setMaximized] = useState(false);

  useEffect(() => window.vshop.win.onMaximized(setMaximized), []);

  return (
    <div className="titlebar" onDoubleClick={() => window.vshop.win.maximize()}>
      <div className="titlebar-brand">
        <span className="brand-dot" />
        <span className="brand-name">VoiceShop</span>
        <span className="brand-sub">dubbing & voiceover studio</span>
      </div>
      <div className="titlebar-doc">
        <span className="doc-name">{projectName}</span>
        {dirty ? <span className="dirty-dot" title="Unsaved changes" /> : null}
        {projectPath ? <span className="doc-path">{projectPath}</span> : <span className="doc-path">unsaved</span>}
      </div>
      <div className="titlebar-controls">
        <button className="win-btn" onClick={() => window.vshop.win.minimize()} title="Minimize">─</button>
        <button className="win-btn" onClick={() => window.vshop.win.maximize()} title={maximized ? 'Restore' : 'Maximize'}>
          {maximized ? '❐' : '▢'}
        </button>
        <button className="win-btn close" onClick={() => window.vshop.win.close()} title="Close">✕</button>
      </div>
    </div>
  );
}
