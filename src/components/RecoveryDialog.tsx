import React, { useEffect, useState } from 'react';
import { discardAutosave, restoreAutosave } from '../lib/persist';
import { useStore } from '../state/store';

interface Slot {
  slot: string;
  name: string;
  savedAt: number;
  size: number;
}

export default function RecoveryDialog() {
  const setUI = useStore((s) => s.setUI);
  const [slots, setSlots] = useState<Slot[]>([]);
  const [loading, setLoading] = useState(true);

  const load = async () => {
    setLoading(true);
    try {
      const list = await window.vshop.project.listAutosaves();
      setSlots(list);
    } catch {
      setSlots([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const close = () => setUI({ showRecovery: false });

  return (
    <div className="modal-backdrop">
      <div className="modal">
        <div className="modal-head">
          <span>Autosave recovery</span>
          <button className="icon-btn" onClick={close}>✕</button>
        </div>
        <div className="modal-body">
          {loading ? <p className="dim">Scanning autosave slots…</p> : null}
          {!loading && slots.length === 0 ? (
            <p className="dim">No autosaves found. Start a project, make an edit, and VoiceShop will background-save it automatically.</p>
          ) : null}
          <div className="recovery-list">
            {slots.map((s) => (
              <div className="recovery-row" key={s.slot}>
                <div>
                  <div className="rec-name">{s.name || 'Untitled project'}</div>
                  <div className="dim small">
                    {new Date(s.savedAt).toLocaleString()} · {(s.size / 1024).toFixed(0)} KB
                  </div>
                </div>
                <div className="row gap">
                  <button className="btn primary small" onClick={() => void restoreAutosave(s.slot)}>Restore</button>
                  <button
                    className="btn danger small"
                    onClick={async () => {
                      await discardAutosave(s.slot);
                      await load();
                    }}
                  >
                    Discard
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={close}>Close</button>
        </div>
      </div>
    </div>
  );
}
