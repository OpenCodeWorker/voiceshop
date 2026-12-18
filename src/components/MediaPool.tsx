import React, { useState } from 'react';
import { formatTime } from '../state/project';
import { useStore } from '../state/store';
import { applySubtitleText, importFromDialog, placeAsset } from '../lib/importer';
import type { Asset } from '../types';

function MiniWave({ peaks }: { peaks?: number[] }) {
  if (!peaks || !peaks.length) return <div className="asset-wave-empty">no audio</div>;
  const bars = 34;
  const step = Math.max(1, Math.floor(peaks.length / bars));
  const values: number[] = [];
  for (let i = 0; i < bars; i += 1) {
    let m = 0;
    for (let j = 0; j < step; j += 1) {
      const v = peaks[Math.min(peaks.length - 1, i * step + j)] || 0;
      if (v > m) m = v;
    }
    values.push(m);
  }
  return (
    <div className="asset-wave">
      {values.map((v, i) => (
        <span key={i} style={{ height: `${Math.max(6, Math.round(v * 100))}%` }} />
      ))}
    </div>
  );
}

export default function MediaPool() {
  const assets = useStore((s) => s.project.assets);
  const clips = useStore((s) => s.project.clips);
  const presences = useStore((s) => s.presences);
  const showActivity = useStore((s) => s.party.showActivity);
  const dispatch = useStore((s) => s.dispatch);
  const toast = useStore((s) => s.toast);
  const [busy, setBusy] = useState(false);

  const onImport = async () => {
    setBusy(true);
    try {
      const list = await importFromDialog();
      if (list.length) {
        for (const asset of list) placeAsset(asset, useStore.getState().ui.playhead);
        toast(`Imported ${list.length} file${list.length > 1 ? 's' : ''} onto the timeline.`, 'success');
      }
    } catch (err) {
      toast(`Import failed: ${(err as Error).message}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const onImportSubs = async () => {
    const picked = await window.vshop.dialog.openSubtitles();
    if (!picked) return;
    const n = applySubtitleText(picked.text, picked.name);
    if (n > 0) toast(`Loaded ${n} subtitle cue${n > 1 ? 's' : ''} from ${picked.name}.`, 'success');
  };

  const addToTimeline = (asset: Asset) => {
    const made = placeAsset(asset);
    if (made.length) toast(`Placed “${asset.name}” on ${made.map((c) => c.name).join(', ')}.`, 'success');
  };

  return (
    <aside className="panel media-pool">
      <div className="panel-head">
        <span>Media pool</span>
        <span className="panel-count">{assets.length}</span>
      </div>
      <div className="pool-actions">
        <button className="btn primary" disabled={busy} onClick={onImport}>
          {busy ? 'Importing…' : '+ Import media'}
        </button>
        <button className="btn" onClick={onImportSubs}>+ Subtitles</button>
      </div>
      <div className="asset-list">
        {assets.length === 0 ? (
          <div className="empty-hint">
            <div className="empty-box">＋</div>
            <p>Drop in video or audio. Imported media lands in the pool and on the timeline.</p>
            <p className="dim">.mp4 · .mov · .mkv · .wav · .mp3</p>
          </div>
        ) : null}
        {assets.map((asset) => {
          const usingPeer = showActivity
            ? Object.values(presences).find((p) => {
                if (!p.selection) return false;
                const clip = clips.find((c) => c.id === p.selection);
                return Boolean(clip && clip.assetId === asset.id);
              })
            : undefined;
          return (
          <div
            className="asset-card"
            key={asset.id}
            style={usingPeer ? { boxShadow: `inset 0 0 0 2px ${usingPeer.color}` } : undefined}
            onDoubleClick={() => addToTimeline(asset)}
            title={usingPeer ? `${usingPeer.name} is using this asset` : 'Double-click to place at the playhead'}
          >
            <div className="asset-thumb">
              {asset.thumbUrl ? <img src={asset.thumbUrl} alt="" /> : <div className="asset-audio-icon">♪</div>}
              <span className="asset-dur">{formatTime(asset.duration, 30).slice(3, 8)}</span>
            </div>
            <div className="asset-meta">
              <div className="asset-name">{asset.name}</div>
              <div className="asset-tags">
                {asset.kind}
                {asset.hasAudio ? ' · audio' : ''}
                {asset.hasVideo ? ` · ${asset.width}×${asset.height}` : ''}
              </div>
              <MiniWave peaks={asset.peaks} />
            </div>
            <div className="asset-btns">
              <button className="icon-btn" title="Place at playhead" onClick={() => addToTimeline(asset)}>＋</button>
              <button
                className="icon-btn danger"
                title="Remove from pool"
                onClick={() => {
                  const st = useStore.getState();
                  const inUse = st.project.clips.some((c) => c.assetId === asset.id);
                  if (inUse) {
                    st.toast('That asset is still on the timeline. Remove its clips first.', 'info');
                    return;
                  }
                  st.dispatch({ t: 'project.replace', project: { ...st.project, assets: st.project.assets.filter((a) => a.id !== asset.id) } });
                }}
              >
                ✕
              </button>
            </div>
          </div>
          );
        })}
      </div>
    </aside>
  );
}
