import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FX_PRESETS } from '../audio/presets';
import { getEngine } from '../audio/engine';
import { ingestAssets } from '../lib/importer';
import { shareAsset } from '../lib/assetsSync';
import { pickRecorderMime, sleep, useMicDevices } from '../lib/mic';
import { pausePlayback, play } from '../lib/playback';
import { KIND_COLORS, freshFx, makeClip, projectDuration } from '../state/project';
import { useStore } from '../state/store';
import type { FxChain, Track } from '../types';

function LevelMeter({ level }: { level: number }) {
  const pct = Math.max(0, Math.min(100, Math.round(level * 100)));
  const bars = 20;
  const lit = Math.round((pct / 100) * bars);
  return (
    <div className="meter">
      {Array.from({ length: bars }).map((_, i) => (
        <span
          key={i}
          className={`meter-bar ${i < lit ? (i > bars - 4 ? 'hot' : i > bars - 8 ? 'warm' : 'ok') : ''}`}
        />
      ))}
    </div>
  );
}

export default function RecordingPanel() {
  const project = useStore((s) => s.project);
  const recording = useStore((s) => s.recording);
  const setRecording = useStore((s) => s.setRecording);
  const dispatch = useStore((s) => s.dispatch);
  const toast = useStore((s) => s.toast);
  const { devices, refresh } = useMicDevices();

  const [preset, setPreset] = useState('none');
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const rafRef = useRef(0);
  const startTimeRef = useRef(0);
  const busyRef = useRef(false);
  const targetRef = useRef<Track | null>(null);
  const startAtRef = useRef(0);

  const voiceTracks = project.tracks.filter((t) => t.kind === 'voice');
  const armed = voiceTracks.find((t) => t.armed) ?? voiceTracks[0];

  const fxForPreset = useCallback((name: string): FxChain => {
    if (name === 'none' || !FX_PRESETS[name]) return freshFx();
    return { ...FX_PRESETS[name].fx, preset: name };
  }, []);

  const armTrack = (id: string) => {
    for (const tr of voiceTracks) {
      if (tr.armed !== (tr.id === id)) dispatch({ t: 'track.update', id: tr.id, patch: { armed: tr.id === id } });
    }
  };

  const tick = useCallback(() => {
    const now = performance.now();
    const elapsed = (now - startTimeRef.current) / 1000;
    const level = getEngine().micLevel();
    setRecording({ elapsed, level });
    rafRef.current = requestAnimationFrame(tick);
  }, [setRecording]);

  const finalize = useCallback(
    async (target: Track, presetName: string, startAt: number) => {
      try {
        const chunks = chunksRef.current;
        chunksRef.current = [];
        const mime = recorderRef.current?.mimeType || 'audio/webm';
        const blob = new Blob(chunks, { type: mime });
        if (!blob.size) {
          toast('Recording came back empty.', 'error');
          return;
        }
        const buf = await blob.arrayBuffer();
        const asset = await window.vshop.media.saveRecording(buf, `Take ${new Date().toLocaleTimeString()}`);
        const [ready] = await ingestAssets([asset]);
        if (!ready) return;
        const clip = makeClip({
          trackId: target.id,
          assetId: ready.id,
          kind: 'audio',
          name: ready.name,
          start: startAt,
          duration: Math.max(0.1, ready.duration || 1),
          inPoint: 0,
          fx: fxForPreset(presetName),
          color: KIND_COLORS.voice,
          recorded: true,
        });
        const st = useStore.getState();
        st.dispatch({ t: 'clip.add', clip });
        st.setUI({ selectedClipId: clip.id, selectedTrackId: target.id });
        st.toast(`Take saved: ${clip.duration.toFixed(1)}s on ${target.name}`, 'success');
        shareAsset(ready);
      } catch (err) {
        toast(`Saving the take failed: ${(err as Error).message}`, 'error');
      } finally {
        busyRef.current = false;
        const engine = getEngine();
        engine.updateMonitor(false, freshFx());
        engine.closeMic();
        setRecording({ active: false, elapsed: 0, level: 0, countdownLeft: 0 });
      }
    },
    [fxForPreset, setRecording, toast],
  );

  const startRecording = async () => {
    if (busyRef.current) return;
    const target = armed;
    if (!target) {
      toast('Add a voiceover track before recording.', 'error');
      return;
    }
    busyRef.current = true;
    try {
      pausePlayback();
      const engine = getEngine();
      const stream = await engine.openMic(recording.deviceId);
      refresh();
      const monitorFx = fxForPreset(preset);
      engine.updateMonitor(recording.monitor, { ...monitorFx, bypass: false });

      if (recording.countdown) {
        for (let n = 3; n >= 1; n -= 1) {
          setRecording({ countdownLeft: n });
          await sleep(1000);
        }
        setRecording({ countdownLeft: 0 });
      }

      const mime = pickRecorderMime();
      const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
      chunkCollector(mr, chunksRef);
      recorderRef.current = mr;

      const st = useStore.getState();
      startAtRef.current = st.ui.playhead;
      targetRef.current = target;

      mr.onstop = () => {
        void finalize(target, preset, startAtRef.current);
      };

      mr.start(250);
      startTimeRef.current = performance.now();
      setRecording({ active: true, trackId: target.id, elapsed: 0 });
      cancelAnimationFrame(rafRef.current);
      rafRef.current = requestAnimationFrame(tick);

      // Roll picture + existing tracks so the VO sits in sync with playback.
      if (projectDuration(st.project) > startAtRef.current + 0.05) {
        await play(startAtRef.current);
      }
    } catch (err) {
      busyRef.current = false;
      setRecording({ active: false, countdownLeft: 0 });
      getEngine().closeMic();
      toast(`Microphone unavailable: ${(err as Error).message}`, 'error');
    }
  };

  const stopRecording = () => {
    const mr = recorderRef.current;
    cancelAnimationFrame(rafRef.current);
    pausePlayback();
    if (mr && mr.state !== 'inactive') mr.stop();
    setRecording({ active: false, elapsed: 0, level: 0 });
  };

  useEffect(() => {
    return () => {
      cancelAnimationFrame(rafRef.current);
      const mr = recorderRef.current;
      if (mr && mr.state !== 'inactive') {
        try {
          mr.stop();
        } catch {
          /* unmount race */
        }
      }
      getEngine().closeMic();
    };
  }, []);

  return (
    <div className="inspector-body">
      <div className="insp-section">
        <div className="insp-title">Voice recording</div>
        <label className="field">
          <span>Microphone</span>
          <select
            value={recording.deviceId}
            disabled={recording.active}
            onChange={(e) => setRecording({ deviceId: e.target.value })}
          >
            <option value="">System default</option>
            {devices.map((d, i) => (
              <option key={d.deviceId || i} value={d.deviceId}>
                {d.label || `Microphone ${i + 1}`}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Record to track</span>
          <select value={armed?.id || ''} disabled={recording.active} onChange={(e) => armTrack(e.target.value)}>
            {voiceTracks.map((t) => (
              <option key={t.id} value={t.id}>{t.name}</option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>Voice preset</span>
          <select value={preset} disabled={recording.active} onChange={(e) => setPreset(e.target.value)}>
            {Object.entries(FX_PRESETS).map(([key, p]) => (
              <option key={key} value={key}>{p.label}</option>
            ))}
          </select>
        </label>
        <div className="check-row">
          <label className="check">
            <input
              type="checkbox"
              checked={recording.countdown}
              disabled={recording.active}
              onChange={(e) => setRecording({ countdown: e.target.checked })}
            />
            3-2-1 countdown
          </label>
          <label className="check" title="Use headphones — mic monitoring through speakers feeds back">
            <input
              type="checkbox"
              checked={recording.monitor}
              disabled={recording.active}
              onChange={(e) => setRecording({ monitor: e.target.checked })}
            />
            Monitor with FX (headphones)
          </label>
        </div>
      </div>

      <div className="rec-stage">
        {recording.countdownLeft > 0 ? <div className="rec-countdown">{recording.countdownLeft}</div> : null}
        <LevelMeter level={recording.active ? recording.level : 0} />
        <div className="rec-status">
          {recording.active ? (
            <>
              <span className="rec-dot" /> REC {recording.elapsed.toFixed(1)}s · {armed?.name}
            </>
          ) : (
            <span className="dim">Idle · records from the playhead, in sync with playback</span>
          )}
        </div>
        <button
          className={`rec-btn ${recording.active ? 'stop' : ''}`}
          disabled={recording.countdownLeft > 0 || (busyRef.current && !recording.active)}
          onClick={recording.active ? stopRecording : startRecording}
        >
          {recording.active ? '■ Stop recording' : '● Arm & record'}
        </button>
        <div className="insp-hint small">
          The raw take is written as a WAV asset the moment you stop. The chosen preset is attached to the new clip as a
          non-destructive FX chain you can tweak in the Inspector.
        </div>
      </div>
    </div>
  );
}

function chunkCollector(mr: MediaRecorder, ref: React.MutableRefObject<Blob[]>) {
  ref.current = [];
  mr.ondataavailable = (event) => {
    if (event.data && event.data.size > 0) ref.current.push(event.data);
  };
}
