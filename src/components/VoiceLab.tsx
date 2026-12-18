import React, { useEffect, useRef, useState } from 'react';
import FxEditor from './FxEditor';
import { FX_PRESETS, clampFx } from '../audio/presets';
import { getEngine } from '../audio/engine';
import { useMicDevices } from '../lib/mic';
import { useStore } from '../state/store';
import type { FxChain } from '../types';

export default function VoiceLab() {
  const toast = useStore((s) => s.toast);
  const dispatch = useStore((s) => s.dispatch);
  const selectedClip = useStore((s) => (s.ui.selectedClipId ? s.project.clips.find((c) => c.id === s.ui.selectedClipId) ?? null : null));
  const { devices, refresh } = useMicDevices();

  const [deviceId, setDeviceId] = useState('');
  const [open, setOpen] = useState(false);
  const [monitor, setMonitor] = useState(true);
  const [level, setLevel] = useState(0);
  const [fx, setFx] = useState<FxChain>({ ...FX_PRESETS.deep.fx, preset: 'deep' });
  const rafRef = useRef(0);
  const fxRef = useRef(fx);
  fxRef.current = fx;

  useEffect(() => {
    if (!open) {
      cancelAnimationFrame(rafRef.current);
      return undefined;
    }
    const tick = () => {
      setLevel(getEngine().micLevel());
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafRef.current);
  }, [open]);

  useEffect(() => {
    if (open) getEngine().updateMonitor(monitor, fx);
  }, [fx, monitor, open]);

  useEffect(() => {
    return () => {
      cancelAnimationFrame(rafRef.current);
      const engine = getEngine();
      engine.updateMonitor(false, fxRef.current);
      engine.closeMic();
    };
  }, []);

  const toggleMic = async () => {
    const engine = getEngine();
    if (open) {
      engine.closeMic();
      setOpen(false);
      setLevel(0);
      return;
    }
    try {
      await engine.openMic(deviceId);
      refresh();
      engine.updateMonitor(monitor, fxRef.current);
      setOpen(true);
    } catch (err) {
      toast(`Microphone unavailable: ${(err as Error).message}`, 'error');
    }
  };

  const applyToClip = () => {
    if (!selectedClip || selectedClip.kind !== 'audio') {
      toast('Select an audio clip first.', 'info');
      return;
    }
    dispatch({ t: 'clip.update', id: selectedClip.id, patch: { fx: clampFx(fx) } });
    toast(`Applied “${fx.preset}” to ${selectedClip.name}.`, 'success');
  };

  return (
    <div className="inspector-body">
      <div className="insp-section">
        <div className="insp-title">Live voice changer</div>
        <label className="field">
          <span>Input</span>
          <select value={deviceId} disabled={open} onChange={(e) => setDeviceId(e.target.value)}>
            <option value="">System default</option>
            {devices.map((d, i) => (
              <option key={d.deviceId || i} value={d.deviceId}>{d.label || `Microphone ${i + 1}`}</option>
            ))}
          </select>
        </label>
        <div className="row gap">
          <button className={`btn ${open ? 'danger' : 'primary'}`} onClick={toggleMic}>
            {open ? 'Close mic' : 'Open mic'}
          </button>
          <label className="check" title="Hear the processed voice. Use headphones.">
            <input type="checkbox" checked={monitor} onChange={(e) => setMonitor(e.target.checked)} />
            Monitor through FX
          </label>
        </div>
        <div className="meter-row">
          <div className="meter">
            {Array.from({ length: 20 }).map((_, i) => (
              <span
                key={i}
                className={`meter-bar ${open && level * 20 > i ? (i > 16 ? 'hot' : i > 12 ? 'warm' : 'ok') : ''}`}
              />
            ))}
          </div>
          <span className="dim small">{open ? `${Math.round(level * 100)}%` : 'mic closed'}</span>
        </div>
      </div>

      <div className="insp-section">
        <FxEditor
          fx={fx}
          onChange={(next) => setFx(clampFx(next))}
        />
      </div>

      <div className="insp-section">
        <button className="btn primary wide" onClick={applyToClip} disabled={!selectedClip || selectedClip.kind !== 'audio'}>
          Apply chain to selected clip
        </button>
        <div className="insp-hint small">
          {selectedClip ? `Selected: ${selectedClip.name}` : 'No clip selected.'} Live monitoring runs the exact same worklet DSP
          used for clip playback and export, so what you hear is what renders.
        </div>
      </div>
    </div>
  );
}
