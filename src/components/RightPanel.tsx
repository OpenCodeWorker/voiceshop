import React, { useState } from 'react';
import Inspector from './Inspector';
import VoiceLab from './VoiceLab';
import RecordingPanel from './RecordingPanel';
import NotesPanel from './NotesPanel';
import { useStore } from '../state/store';

type Tab = 'clip' | 'voice' | 'record' | 'notes';

export default function RightPanel() {
  const [tab, setTab] = useState<Tab>('clip');
  const recording = useStore((s) => s.recording.active);
  const selectedClipId = useStore((s) => s.ui.selectedClipId);
  const noteCount = useStore((s) => s.project.notes?.length || 0);

  return (
    <aside className="right-panel panel">
      <div className="tabs">
        <button className={tab === 'clip' ? 'active' : ''} onClick={() => setTab('clip')}>
          Inspector{selectedClipId ? ' •' : ''}
        </button>
        <button className={tab === 'voice' ? 'active' : ''} onClick={() => setTab('voice')}>Voice lab</button>
        <button className={`${tab === 'record' ? 'active' : ''} ${recording ? 'recording' : ''}`} onClick={() => setTab('record')}>
          Record{recording ? ' ●' : ''}
        </button>
        <button className={tab === 'notes' ? 'active' : ''} onClick={() => setTab('notes')}>
          Notes{noteCount ? ` (${noteCount})` : ''}
        </button>
      </div>
      <div className="tab-body">
        {tab === 'clip' ? <Inspector /> : null}
        {tab === 'voice' ? <VoiceLab /> : null}
        {tab === 'record' ? <RecordingPanel /> : null}
        {tab === 'notes' ? <NotesPanel /> : null}
      </div>
    </aside>
  );
}
