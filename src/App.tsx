import React, { useEffect } from 'react';
import TitleBar from './components/TitleBar';
import Toolbar from './components/Toolbar';
import MediaPool from './components/MediaPool';
import Preview from './components/Preview';
import RightPanel from './components/RightPanel';
import Timeline from './components/Timeline';
import StatusBar from './components/StatusBar';
import PartyPanel from './components/PartyPanel';
import ExportDialog from './components/ExportDialog';
import SettingsDialog from './components/SettingsDialog';
import DownloadDialog from './components/DownloadDialog';
import RecoveryDialog from './components/RecoveryDialog';
import Toasts from './components/Toasts';
import { autosaveNow, hydrateProject, openProject, saveProject, stripTransient } from './lib/persist';
import { pausePlayback, play, togglePlayback } from './lib/playback';
import { colorFor } from './lib/presence';
import { ingestAssets, placeAsset, applySubtitleText } from './lib/importer';
import { buildVideoClipList, renderMix } from './audio/render';
import { getEngine } from './audio/engine';
import { useStore } from './state/store';
import { seek } from './lib/playback';
import { CLIENT_ID } from './lib/client';
import {
  initPartyBus,
  onPartyMessage,
  onPartyPeers,
  onPartyStatus,
  sendParty,
  setPartyMode,
} from './lib/partyBus';
import { initAssetSync, resolveAsset, resolveMissingAssets, shareAsset, pushAsset } from './lib/assetsSync';
import { rtcParty } from './lib/webrtc';
import { assetMeta } from './lib/assetMeta';

export default function App() {
  const showParty = useStore((s) => s.ui.showParty);
  const showExport = useStore((s) => s.ui.showExport);
  const showSettings = useStore((s) => s.ui.showSettings);
  const showRecovery = useStore((s) => s.ui.showRecovery);
  const showDownload = useStore((s) => s.ui.showDownload);

  // -- Bootstrap ------------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [{ settings, tools }, slots] = await Promise.all([
          window.vshop.settings.get(),
          window.vshop.project.listAutosaves(),
        ]);
        if (cancelled) return;
        const st = useStore.getState();
        st.setSettings(settings, tools);
        st.setParty({ selfName: settings.userName || 'Creator', relayUrl: settings.relayUrl || '' });
        if (slots.length) st.setUI({ showRecovery: true });
      } catch (err) {
        console.warn('[voiceshop] bootstrap failed', err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // -- Startup update check -------------------------------------------------
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const st = useStore.getState();
      if (st.settings.autoUpdate === false || !st.settings.githubRepo) return;
      void window.vshop.updater
        .check({ repo: st.settings.githubRepo, token: st.settings.githubToken || undefined })
        .then((res) => {
          useStore.getState().setUpdateInfo({
            current: res.current,
            latest: res.latest,
            updateAvailable: res.updateAvailable,
            notes: res.notes,
            htmlUrl: res.htmlUrl,
            asset: res.asset,
          });
          if (res.updateAvailable) {
            useStore.getState().toast(`Update ${res.latest} is available — open Settings to install.`, 'info');
          }
        })
        .catch(() => {
          /* offline startup is fine */
        });
    }, 4000);
    return () => window.clearTimeout(timer);
  }, []);

  // -- Party wiring ---------------------------------------------------------
  useEffect(() => {
    initPartyBus();
    initAssetSync();
    setPartyMode(useStore.getState().party.mode);

    const offMessage = onPartyMessage((peerId, data) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(data);
      } catch {
        return;
      }
      const st = useStore.getState();
      const type = msg.t;

      if (type === 'op' && typeof msg.op === 'object' && msg.op) {
        if (st.party.role === 'host') return; // host is the authority
        const op = msg.op as { t?: string; asset?: { id: string } };
        st.dispatch(msg.op as never, { remote: true });
        if (op.t === 'asset.add' && op.asset) {
          const added = useStore.getState().project.assets.find((a) => a.id === op.asset!.id);
          if (added) resolveAsset(added);
        }
        return;
      }

      if (type === 'op-request' && typeof msg.op === 'object' && msg.op) {
        if (st.party.role !== 'host') return;
        st.dispatch(msg.op as never, { remote: true });
        void sendParty({ peer: 'all', data: JSON.stringify({ t: 'op', op: msg.op }) });
        const op = msg.op as { t?: string; asset?: { id: string } };
        if (op.t === 'asset.add' && op.asset) {
          const added = useStore.getState().project.assets.find((a) => a.id === op.asset!.id);
          if (added) resolveAsset(added);
        }
        return;
      }

      if (type === 'presence' && msg.presence && typeof msg.presence === 'object') {
        const p = msg.presence as Record<string, unknown>;
        // Host fans presence out so every guest sees every other guest.
        if (st.party.role === 'host') {
          void sendParty({ peer: 'all', data });
        }
        if (typeof p.peerId !== 'string' || p.peerId === CLIENT_ID) return;
        st.setPresence({
          peerId: p.peerId,
          name: String(p.name || 'Teammate').slice(0, 32),
          color: String(p.color || colorFor(p.peerId)),
          playhead: Number(p.playhead) || 0,
          selection: typeof p.selection === 'string' ? p.selection : null,
          activity: typeof p.activity === 'string' ? p.activity : null,
          updatedAt: Date.now(),
        });
        return;
      }

      if (type === 'hello') {
        if (st.party.role === 'host') {
          const snapshot = stripTransient(st.project);
          const safe = { ...snapshot, assets: snapshot.assets.map(assetMeta) };
          void sendParty({
            peer: peerId,
            data: JSON.stringify({ t: 'snapshot', project: safe, presences: [] }),
          });
        }
        return;
      }

      if (type === 'snapshot' && msg.project) {
        void (async () => {
          try {
            const hydrated = await hydrateProject(msg.project as never);
            const cur = useStore.getState();
            cur.replaceProject(hydrated, null, true);
            resolveMissingAssets();
            cur.toast('Synced the host timeline.', 'success');
          } catch (err) {
            useStore.getState().toast(`Snapshot sync failed: ${(err as Error).message}`, 'error');
          }
        })();
      }
    });

    const offPeers = onPartyPeers((peers) => {
      useStore.getState().setParty({ peers });
    });

    const offStatus = onPartyStatus((status) => {
      const st = useStore.getState();
      const role = String(status.role || 'idle') as 'idle' | 'host' | 'guest';
      if (role === 'idle') {
        st.setParty({ role: 'idle', code: '', port: 0, peers: [], connected: false });
        return;
      }
      st.setParty({
        role,
        code: String(status.code || st.party.code),
        port: Number(status.port) || st.party.port,
        notice: String(status.notice || st.party.notice),
        connected: status.connected === undefined ? true : Boolean(status.connected),
      });
    });

    return () => {
      offMessage();
      offPeers();
      offStatus();
    };
  }, []);

  // Keep the transport in sync with the mode picked in the Party panel.
  const transportMode = useStore((s) => s.party.mode);
  useEffect(() => {
    setPartyMode(transportMode);
  }, [transportMode]);

  // -- Presence broadcast ---------------------------------------------------
  useEffect(() => {
    const timer = window.setInterval(() => {
      const st = useStore.getState();
      if (st.party.role === 'idle') {
        st.prunePresences();
        return;
      }
      const recTrack = st.recording.trackId ? st.project.tracks.find((t) => t.id === st.recording.trackId) : null;
      const activity = st.ui.activity
        || (st.recording.active && recTrack
          ? `recording on ${recTrack.name}`
          : st.recording.countdownLeft > 0
            ? `countdown ${st.recording.countdownLeft}s`
            : st.ui.playing
              ? 'playing'
              : null);
      const presence = {
        peerId: CLIENT_ID,
        name: st.party.selfName || 'Creator',
        color: colorFor(CLIENT_ID),
        playhead: st.ui.playhead,
        selection: st.ui.selectedClipId,
        activity,
      };
      void sendParty({ data: JSON.stringify({ t: 'presence', presence }) });
      st.prunePresences();
    }, 250);
    return () => window.clearInterval(timer);
  }, []);

  // -- Autosave -------------------------------------------------------------
  useEffect(() => {
    const timer = window.setInterval(() => {
      const st = useStore.getState();
      const every = Math.max(10, st.settings.autosaveSeconds || 30) * 1000;
      const last = st.lastAutosaveAt || 0;
      if (st.dirty && Date.now() - last >= every) void autosaveNow();
    }, 3000);
    return () => window.clearInterval(timer);
  }, []);

  // -- Global shortcuts -----------------------------------------------------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        if (e.key.toLowerCase() === 's') {
          e.preventDefault();
          void saveProject(e.shiftKey);
        } else if (e.key.toLowerCase() === 'o') {
          e.preventDefault();
          void openProject();
        }
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlayback();
      } else if (e.key.toLowerCase() === 'v') {
        useStore.getState().setUI({ tool: 'select' });
      } else if (e.key.toLowerCase() === 'c') {
        useStore.getState().setUI({ tool: 'razor' });
      } else if (e.key === 'Home') {
        e.preventDefault();
        seek(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        const st = useStore.getState();
        let end = 0;
        for (const c of st.project.clips) end = Math.max(end, c.start + c.duration);
        seek(end);
      } else if (e.key === 'Escape') {
        const st = useStore.getState();
        if (st.ui.playing) pausePlayback();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Expose a tiny debug handle for dev tools; harmless in production.
  useEffect(() => {
    (window as unknown as Record<string, unknown>).__voiceshop = {
      play,
      useStore,
      ingestAssets,
      placeAsset,
      applySubtitleText,
      shareAsset,
      pushAsset,
      renderMix,
      buildVideoClipList,
      hydrateProject,
      getEngine,
      rtcParty,
    };
  }, []);

  return (
    <div className="app">
      <TitleBar />
      <Toolbar />
      <div className="workspace">
        <MediaPool />
        <Preview />
        <RightPanel />
      </div>
      <Timeline />
      <StatusBar />
      {showParty ? <PartyPanel /> : null}
      {showExport ? <ExportDialog /> : null}
      {showSettings ? <SettingsDialog /> : null}
      {showDownload ? <DownloadDialog /> : null}
      {showRecovery ? <RecoveryDialog /> : null}
      <Toasts />
    </div>
  );
}
