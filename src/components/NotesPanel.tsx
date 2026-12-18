import React, { useMemo, useState } from 'react';
import { useStore } from '../state/store';
import { CLIENT_ID } from '../lib/client';
import { colorFor } from '../lib/presence';
import { seek } from '../lib/playback';
import { formatTime } from '../state/project';
import type { Note } from '../types';

/**
 * Timecoded comments + free-form notes. Every mutation goes through the op
 * reducer (`note.add` / `note.update` / `note.remove`), so notes sync across
 * a party room exactly like clips do and ride inside the `.vshop` file.
 */
export default function NotesPanel() {
  const notes = useStore((s) => s.project.notes) || [];
  const playhead = useStore((s) => s.ui.playhead);
  const selfName = useStore((s) => s.party.selfName || s.settings.userName || 'Creator');
  const dispatch = useStore((s) => s.dispatch);
  const toast = useStore((s) => s.toast);

  const [draft, setDraft] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editText, setEditText] = useState('');
  const [showResolved, setShowResolved] = useState(true);

  const sorted = useMemo(() => {
    return [...notes]
      .filter((n) => showResolved || !n.resolved)
      .sort((a, b) => a.time - b.time || a.createdAt - b.createdAt);
  }, [notes, showResolved]);

  const resolvedCount = notes.filter((n) => n.resolved).length;

  const addNote = () => {
    const text = draft.trim();
    if (!text) {
      toast('Write the note first.', 'info');
      return;
    }
    const note: Note = {
      id: `note_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      time: Math.max(0, playhead),
      text,
      author: selfName,
      color: colorFor(CLIENT_ID),
      createdAt: Date.now(),
    };
    dispatch({ t: 'note.add', note });
    setDraft('');
    toast(`Note pinned at ${formatTime(note.time)}.`, 'success');
  };

  const startEdit = (note: Note) => {
    setEditingId(note.id);
    setEditText(note.text);
  };

  const commitEdit = (note: Note) => {
    const text = editText.trim();
    setEditingId(null);
    if (!text || text === note.text) return;
    dispatch({ t: 'note.update', id: note.id, patch: { text } });
  };

  const toggleResolved = (note: Note) => {
    dispatch({ t: 'note.update', id: note.id, patch: { resolved: !note.resolved } });
  };

  const remove = (note: Note) => {
    dispatch({ t: 'note.remove', id: note.id });
  };

  const jumpTo = (note: Note) => {
    seek(note.time);
  };

  return (
    <div className="notes-panel">
      <div className="notes-compose">
        <div className="dim small">
          Pin a note at the playhead — <span className="mono">{formatTime(playhead)}</span>
        </div>
        <textarea
          rows={2}
          value={draft}
          placeholder="Comment, reminder, line to redo…"
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              addNote();
            }
          }}
        />
        <div className="notes-compose-actions">
          <span className="dim small">Ctrl+Enter to pin</span>
          <button className="btn small primary" onClick={addNote} disabled={!draft.trim()}>
            Add note
          </button>
        </div>
      </div>

      <div className="notes-list-head">
        <span className="dim small">
          {notes.length} note{notes.length === 1 ? '' : 's'}
          {resolvedCount ? ` · ${resolvedCount} resolved` : ''}
        </span>
        <label className="check-inline small">
          <input type="checkbox" checked={showResolved} onChange={(e) => setShowResolved(e.target.checked)} />
          <span className="dim">show resolved</span>
        </label>
      </div>

      {sorted.length === 0 ? (
        <div className="notes-empty dim small">
          No notes yet. Comments pinned here appear on the timeline ruler and sync with the room.
        </div>
      ) : (
        <div className="notes-list">
          {sorted.map((note) => (
            <div
              key={note.id}
              className={`note-card${note.resolved ? ' resolved' : ''}`}
              style={{ borderLeftColor: note.color || '#5b8def' }}
            >
              <div className="note-head">
                <button className="note-time mono" onClick={() => jumpTo(note)} title="Jump to this time">
                  {formatTime(note.time)}
                </button>
                <span className="dim small note-author">{note.author || 'Creator'}</span>
                <span className="tb-spacer" />
                <button
                  className="icon-btn small"
                  onClick={() => toggleResolved(note)}
                  title={note.resolved ? 'Reopen note' : 'Mark resolved'}
                >
                  {note.resolved ? '↺' : '✓'}
                </button>
                <button className="icon-btn small" onClick={() => remove(note)} title="Delete note">
                  ×
                </button>
              </div>
              {editingId === note.id ? (
                <textarea
                  className="note-edit"
                  rows={2}
                  autoFocus
                  value={editText}
                  onChange={(e) => setEditText(e.target.value)}
                  onBlur={() => commitEdit(note)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      commitEdit(note);
                    }
                    if (e.key === 'Escape') setEditingId(null);
                  }}
                />
              ) : (
                <div className="note-text" onDoubleClick={() => startEdit(note)} title="Double-click to edit">
                  {note.text}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
