import React, { useEffect, useRef, useState } from 'react';
import { useStore } from '../state/store';
import { ingestAssets, placeAsset } from '../lib/importer';
import { shareAsset } from '../lib/assetsSync';

const QUALITIES: { value: string; label: string }[] = [
  { value: '2160', label: '4K · 2160p' },
  { value: '1440', label: '2K · 1440p' },
  { value: '1080', label: 'Full HD · 1080p' },
  { value: '720', label: 'HD · 720p' },
  { value: '480', label: 'SD · 480p' },
  { value: 'best', label: 'Best available' },
];

interface Progress {
  stage: string;
  percent?: number;
  text?: string;
  item?: number;
  items?: number;
}

export default function DownloadDialog() {
  const setUI = useStore((s) => s.setUI);
  const toast = useStore((s) => s.toast);
  const partyRole = useStore((s) => s.party.role);

  const [urls, setUrls] = useState('');
  const [quality, setQuality] = useState('2160');
  const [playlist, setPlaylist] = useState(true);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [results, setResults] = useState<{ name: string; duration: number; ok: boolean; error?: string }[]>([]);
  const cancelRef = useRef(false);

  const close = () => {
    if (busy) {
      cancelRef.current = true;
      void window.vshop.media.cancelDownload();
      return;
    }
    setUI({ showDownload: false });
  };

  useEffect(() => {
    const off = window.vshop.media.onDownloadProgress((p) => {
      setProgress(p);
      if (p.stage === 'log' && p.text) {
        setLog((prev) => [...prev.slice(-7), p.text || '']);
      } else if (p.text && (p.stage === 'engine' || p.stage === 'merge' || p.stage === 'post' || p.stage === 'import')) {
        setLog((prev) => [...prev.slice(-7), p.text || '']);
      }
    });
    return () => off();
  }, []);

  const start = async () => {
    const lines = urls
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^https?:\/\//i.test(l));
    if (!lines.length) {
      toast('Paste a video or playlist link first.', 'info');
      return;
    }
    cancelRef.current = false;
    setBusy(true);
    setResults([]);
    setLog([]);
    setProgress({ stage: 'start', percent: 0, text: 'Starting…' });

    for (const url of lines) {
      if (cancelRef.current) break;
      setProgress({ stage: 'item', percent: 0, text: url });
      try {
        const assets = await window.vshop.media.download({ url, quality, playlist });
        if (!assets.length) throw new Error('Nothing came back from the download.');
        const ready = await ingestAssets(assets);
        for (const asset of ready) {
          placeAsset(asset, useStore.getState().ui.playhead);
          shareAsset(asset);
        }
        setResults((prev) => [
          ...prev,
          ...ready.map((a) => ({ name: a.name, duration: a.duration, ok: true })),
        ]);
        toast(`Downloaded ${ready.length} file${ready.length > 1 ? 's' : ''}.`, 'success');
      } catch (err) {
        const message = (err as Error).message || 'download failed';
        setResults((prev) => [...prev, { name: url, duration: 0, ok: false, error: message }]);
        toast(`Download failed: ${message}`, 'error');
      }
    }

    setBusy(false);
    setProgress(null);
    if (!cancelRef.current) toast('Download queue finished.', 'info');
  };

  const pct = Math.max(0, Math.min(100, Math.round(progress?.percent || 0)));
  const itemLabel =
    progress?.items && progress.items > 1 ? `item ${progress.item || 1} of ${progress.items}` : '';
  const stageLabel =
    progress?.stage === 'engine'
      ? 'Engine setup'
      : progress?.stage === 'merge'
        ? 'Merging video + audio'
        : progress?.stage === 'post'
          ? 'Post-processing'
          : progress?.stage === 'import'
            ? 'Importing'
            : busy
              ? 'Downloading'
              : '';

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal download-modal">
        <div className="modal-head">
          <span>Download video — up to 4K, single link or playlist</span>
          <button className="icon-btn" onClick={close}>{busy ? 'Cancel' : '×'}</button>
        </div>

        <div className="modal-body">
          <label className="field">
            <span>Video or playlist URL (one per line)</span>
            <textarea
              rows={3}
              value={urls}
              placeholder="https://www.youtube.com/watch?v=…&#10;https://www.youtube.com/playlist?list=…"
              onChange={(e) => setUrls(e.target.value)}
              disabled={busy}
              spellCheck={false}
            />
          </label>

          <div className="row-2">
            <label className="field">
              <span>Quality cap</span>
              <select value={quality} onChange={(e) => setQuality(e.target.value)} disabled={busy}>
                {QUALITIES.map((q) => (
                  <option key={q.value} value={q.value}>{q.label}</option>
                ))}
              </select>
            </label>
            <label className="field check-field">
              <span>Playlists</span>
              <span className="switch-row compact">
                <input
                  type="checkbox"
                  className="switch"
                  checked={playlist}
                  onChange={(e) => setPlaylist(e.target.checked)}
                  disabled={busy}
                />
                <span className="dim small">{playlist ? 'Download every entry' : 'Single video only'}</span>
              </span>
            </label>
          </div>

          {busy || progress ? (
            <div className="dl-progress">
              <div className="dl-progress-head">
                <span>{stageLabel}{itemLabel ? ` · ${itemLabel}` : ''}</span>
                <span className="mono">{pct}%</span>
              </div>
              <div className="progress-track">
                <div className="progress-fill" style={{ width: `${pct}%` }} />
              </div>
              {progress?.text ? <div className="dim small mono dl-line">{progress.text}</div> : null}
              {log.length ? (
                <div className="dl-log mono small">
                  {log.map((l, i) => (
                    <div key={i}>{l}</div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {results.length ? (
            <div className="dl-results">
              {results.map((r, i) => (
                <div key={i} className={`dl-result ${r.ok ? 'ok' : 'err'}`}>
                  <span className="dl-dot" />
                  <span className="dl-name">{r.name}</span>
                  <span className="dim small mono">
                    {r.ok ? `${Math.round(r.duration || 0)}s` : r.error || 'failed'}
                  </span>
                </div>
              ))}
            </div>
          ) : null}

          <p className="dim small">
            Finished files land in the media pool and on the timeline at the playhead.
            {partyRole !== 'idle' ? ' Party is live — each download is shared with the room automatically.' : ' Start a party first to share downloads live with a friend.'}
          </p>
        </div>

        <div className="modal-foot">
          <button className="btn" onClick={close}>{busy ? 'Cancel download' : 'Close'}</button>
          <button className="btn primary" disabled={busy || !urls.trim()} onClick={start}>
            {busy ? 'Downloading…' : 'Download'}
          </button>
        </div>
      </div>
    </div>
  );
}
