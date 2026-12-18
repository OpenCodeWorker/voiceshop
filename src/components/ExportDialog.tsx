import React, { useEffect, useRef, useState } from 'react';
import { buildVideoClipList, renderMix } from '../audio/render';
import { projectDuration } from '../state/project';
import { useStore } from '../state/store';

const RESOLUTIONS = [
  { label: 'Project canvas', w: 0, h: 0 },
  { label: '1920 × 1080 (16:9)', w: 1920, h: 1080 },
  { label: '1280 × 720 (16:9)', w: 1280, h: 720 },
  { label: '1080 × 1920 (vertical)', w: 1080, h: 1920 },
  { label: '1080 × 1080 (square)', w: 1080, h: 1080 },
  { label: '3840 × 2160 (4K)', w: 3840, h: 2160 },
];

export default function ExportDialog() {
  const project = useStore((s) => s.project);
  const setUI = useStore((s) => s.setUI);
  const toast = useStore((s) => s.toast);
  const [exportUi, setExportUi] = useState<{ phase: string; pct: number } | null>(null);
  const setStoreProgress = useStore((s) => s.setExportProgress);

  const [resIndex, setResIndex] = useState(0);
  const [fps, setFps] = useState(project.fps);
  const [preset, setPreset] = useState('medium');
  const [mode, setMode] = useState<'quality' | 'bitrate'>('quality');
  const [crf, setCrf] = useState(20);
  const [bitrateMbps, setBitrateMbps] = useState(8);
  const [mixOriginal, setMixOriginal] = useState(true);
  const [mixVoice, setMixVoice] = useState(true);
  const [ducking, setDucking] = useState(true);
  const [duckDb, setDuckDb] = useState(-14);
  const [masterGain, setMasterGain] = useState(1);
  const [audioOnly, setAudioOnly] = useState(false);

  const durationRef = useRef(0);
  const closedRef = useRef(false);

  const res = RESOLUTIONS[resIndex];
  const width = res.w || project.width;
  const height = res.h || project.height;
  const hasVideo = project.clips.some((c) => c.kind === 'video');
  const busy = exportUi !== null;

  useEffect(() => {
    closedRef.current = false;
    const off = window.vshop.render.onProgress(({ seconds }) => {
      if (closedRef.current) return;
      const total = durationRef.current || 1;
      const pct = 12 + Math.min(1, seconds / total) * 87;
      const next = { phase: 'Encoding with FFmpeg…', pct };
      setExportUi(next);
      setStoreProgress(next);
    });
    return () => {
      closedRef.current = true;
      off();
      setStoreProgress(null);
    };
  }, [setStoreProgress]);

  const close = () => {
    if (busy) return;
    setUI({ showExport: false });
  };

  const run = async () => {
    if (busy) return;
    const st = useStore.getState();
    const suggested = `${(st.project.name || 'voiceshop-export').replace(/[^\w\-]+/g, '_')}.${audioOnly || !hasVideo ? 'm4a' : 'mp4'}`;
    const output = await window.vshop.dialog.saveOutput(suggested);
    if (!output) return;

    const isAudioOnly = audioOnly || !hasVideo || /\.(m4a|wav)$/i.test(output);
    setExportUi({ phase: 'Rendering audio mix (FX + ducking)…', pct: 3 });
    setStoreProgress({ phase: 'Rendering audio mix', pct: 3 });

    try {
      const dur = Math.max(0.05, projectDuration(st.project));
      durationRef.current = dur;
      const { wav } = await renderMix(st.project, { ducking, duckDb, masterGain, mixOriginal, mixVoice });
      if (closedRef.current) return;
      setExportUi({ phase: 'Encoding with FFmpeg…', pct: 12 });
      setStoreProgress({ phase: 'Encoding with FFmpeg', pct: 12 });

      const result = await window.vshop.render.export({
        wav,
        options: {
          videoClips: buildVideoClipList(st.project),
          output,
          width,
          height,
          fps,
          preset,
          crf,
          bitrate: mode === 'bitrate' ? `${Math.round(bitrateMbps * 1000)}k` : '',
          duration: dur,
          audioOnly: isAudioOnly,
        },
      });

      toast(`Export finished: ${result.output.split(/[\\/]/).pop()}`, 'success');
      void window.vshop.shell.reveal(result.output);
      setExportUi(null);
      setStoreProgress(null);
      setUI({ showExport: false });
    } catch (err) {
      const msg = (err as Error).message || 'export failed';
      if (!/cancelled/i.test(msg)) toast(`Export failed: ${msg}`, 'error');
      setExportUi(null);
      setStoreProgress(null);
    }
  };

  const cancel = async () => {
    await window.vshop.render.cancel();
    setExportUi(null);
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal export-modal">
        <div className="modal-head">
          <span>Export movie</span>
          <button className="icon-btn" onClick={close} disabled={busy}>✕</button>
        </div>
        <div className="modal-body">
          <div className="export-grid">
            <label className="field">
              <span>Resolution</span>
              <select value={resIndex} disabled={busy} onChange={(e) => setResIndex(Number(e.target.value))}>
                {RESOLUTIONS.map((r, i) => (
                  <option key={r.label} value={i}>
                    {r.label}{i === 0 ? ` (${project.width}×${project.height})` : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Frame rate</span>
              <select value={fps} disabled={busy} onChange={(e) => setFps(Number(e.target.value))}>
                {[24, 25, 30, 50, 60].map((f) => (
                  <option key={f} value={f}>{f} fps</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>x264 preset</span>
              <select value={preset} disabled={busy} onChange={(e) => setPreset(e.target.value)}>
                {['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow'].map((p) => (
                  <option key={p} value={p}>{p}</option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>Rate control</span>
              <select value={mode} disabled={busy} onChange={(e) => setMode(e.target.value as 'quality' | 'bitrate')}>
                <option value="quality">Quality (CRF)</option>
                <option value="bitrate">Target bitrate</option>
              </select>
            </label>
            {mode === 'quality' ? (
              <label className="fx-row span2">
                <span className="fx-label">CRF {crf} <span className="dim">(lower = better)</span></span>
                <input type="range" min={14} max={32} step={1} value={crf} disabled={busy} onChange={(e) => setCrf(Number(e.target.value))} />
              </label>
            ) : (
              <label className="fx-row span2">
                <span className="fx-label">Bitrate {bitrateMbps} Mbps</span>
                <input type="range" min={1} max={40} step={0.5} value={bitrateMbps} disabled={busy} onChange={(e) => setBitrateMbps(Number(e.target.value))} />
              </label>
            )}
          </div>

          <div className="export-section-title">Audio mix</div>
          <div className="export-checks">
            <label className="check">
              <input type="checkbox" checked={mixOriginal} disabled={busy} onChange={(e) => setMixOriginal(e.target.checked)} />
              Original audio tracks
            </label>
            <label className="check">
              <input type="checkbox" checked={mixVoice} disabled={busy} onChange={(e) => setMixVoice(e.target.checked)} />
              Voiceover / SFX tracks
            </label>
            <label className="check">
              <input type="checkbox" checked={ducking} disabled={busy} onChange={(e) => setDucking(e.target.checked)} />
              Duck original under voiceover
            </label>
          </div>
          <label className="fx-row">
            <span className="fx-label">Duck depth {duckDb} dB</span>
            <input type="range" min={-30} max={-3} step={1} value={duckDb} disabled={busy || !ducking} onChange={(e) => setDuckDb(Number(e.target.value))} />
          </label>
          <label className="fx-row">
            <span className="fx-label">Master gain {Math.round(masterGain * 100)}%</span>
            <input type="range" min={0} max={2} step={0.01} value={masterGain} disabled={busy} onChange={(e) => setMasterGain(Number(e.target.value))} />
          </label>
          <label className="check">
            <input type="checkbox" checked={audioOnly || !hasVideo} disabled={busy || !hasVideo} onChange={(e) => setAudioOnly(e.target.checked)} />
            Audio only {hasVideo ? '' : '(no video clips on the timeline)'}
          </label>

          {exportUi ? (
            <div className="export-progress">
              <div className="export-progress-head">
                <span>{exportUi.phase}</span>
                <span>{Math.round(exportUi.pct)}%</span>
              </div>
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${Math.max(0, Math.min(100, exportUi.pct))}%` }} />
              </div>
            </div>
          ) : null}
        </div>
        <div className="modal-foot">
          {busy ? (
            <button className="btn danger" onClick={cancel}>Cancel render</button>
          ) : (
            <button className="btn" onClick={close}>Close</button>
          )}
          <button className="btn primary" onClick={run} disabled={busy}>
            {busy ? 'Rendering…' : 'Choose output & render'}
          </button>
        </div>
      </div>
    </div>
  );
}
