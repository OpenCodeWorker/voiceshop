import React from 'react';
import { applySubtitleText, importFromDialog, placeAsset } from '../lib/importer';
import { openProject, saveProject } from '../lib/persist';
import { createProject } from '../state/project';
import { useStore } from '../state/store';

export default function Toolbar() {
  const setUI = useStore((s) => s.setUI);
  const toast = useStore((s) => s.toast);
  const tool = useStore((s) => s.ui.tool);
  const snap = useStore((s) => s.ui.snap);
  const tele = useStore((s) => s.ui.teleprompter);
  const partyRole = useStore((s) => s.party.role);
  const dirty = useStore((s) => s.dirty);
  const updateAvailable = useStore((s) => Boolean(s.updateInfo?.updateAvailable));

  const newProject = () => {
    const st = useStore.getState();
    if (st.dirty && !window.confirm('Discard unsaved changes and start a new project?')) return;
    st.replaceProject(createProject(), null, false);
    toast('New project on the bench.', 'info');
  };

  const onImport = async () => {
    try {
      const list = await importFromDialog();
      if (list.length) {
        for (const asset of list) placeAsset(asset, useStore.getState().ui.playhead);
        toast(`Imported ${list.length} file${list.length > 1 ? 's' : ''}.`, 'success');
      }
    } catch (err) {
      toast(`Import failed: ${(err as Error).message}`, 'error');
    }
  };

  const onImportSubs = async () => {
    const picked = await window.vshop.dialog.openSubtitles();
    if (!picked) return;
    const n = applySubtitleText(picked.text, picked.name);
    if (n > 0) toast(`Loaded ${n} subtitle cue${n > 1 ? 's' : ''}.`, 'success');
  };

  return (
    <header className="toolbar">
      <div className="tb-group">
        <button className="tb-btn" onClick={newProject} title="New project">New</button>
        <button className="tb-btn" onClick={() => void openProject()} title="Open project (Ctrl+O)">Open</button>
        <button className="tb-btn" onClick={() => void saveProject(false)} title="Save project (Ctrl+S)">
          Save{dirty ? ' •' : ''}
        </button>
      </div>
      <div className="tb-sep" />
      <div className="tb-group">
        <button className="tb-btn accent" onClick={onImport}>+ Media</button>
        <button className="tb-btn" onClick={() => setUI({ showDownload: true })} title="Download video or playlist by URL (up to 4K)">
          ⇩ Download
        </button>
        <button className="tb-btn" onClick={onImportSubs}>Subtitles (.srt/.vtt)</button>
      </div>
      <div className="tb-sep" />
      <div className="tb-group">
        <button className={`tb-btn ${tool === 'select' ? 'active' : ''}`} onClick={() => setUI({ tool: 'select' })} title="Select tool (V)">Select</button>
        <button className={`tb-btn ${tool === 'razor' ? 'active' : ''}`} onClick={() => setUI({ tool: 'razor' })} title="Razor tool (C)">Razor</button>
        <button className={`tb-btn ${snap ? 'active' : ''}`} onClick={() => setUI({ snap: !snap })} title="Snapping">Snap</button>
        <button className={`tb-btn ${tele ? 'active' : ''}`} onClick={() => setUI({ teleprompter: !tele })} title="Teleprompter overlay">Teleprompter</button>
      </div>
      <div className="tb-spacer" />
      <div className="tb-group">
        <button className="tb-btn" onClick={() => setUI({ showParty: true })} title="Host or join a party">
          Party{partyRole !== 'idle' ? ' ● live' : ''}
        </button>
        {updateAvailable ? (
          <button className="tb-btn update-pill" onClick={() => setUI({ showSettings: true })} title="Update available">
            ⟳ Update
          </button>
        ) : null}
        <button className="tb-btn primary" onClick={() => setUI({ showExport: true })}>Export ▸</button>
        <button className="tb-btn" onClick={() => setUI({ showSettings: true })} title="Settings">⚙</button>
      </div>
    </header>
  );
}
