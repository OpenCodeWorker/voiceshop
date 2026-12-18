import React, { useState } from 'react';
import { colorFor } from '../lib/presence';
import { useStore } from '../state/store';
import { leaveParty, sendParty, setPartyMode, type TransportMode } from '../lib/partyBus';
import { rtcParty, makeShareCode } from '../lib/webrtc';

export default function PartyPanel() {
  const party = useStore((s) => s.party);
  const setParty = useStore((s) => s.setParty);
  const setUI = useStore((s) => s.setUI);
  const toast = useStore((s) => s.toast);

  const [name, setName] = useState(party.selfName || 'Creator');
  const [joinCode, setJoinCode] = useState('');
  const [relay, setRelay] = useState(party.relayUrl || '');
  const [busy, setBusy] = useState(false);

  const close = () => setUI({ showParty: false });

  const pickMode = (mode: TransportMode) => {
    if (party.role !== 'idle') return;
    setParty({ mode });
    setPartyMode(mode);
  };

  const host = async () => {
    setBusy(true);
    try {
      if (party.mode === 'webrtc') {
        const code = makeShareCode();
        await rtcParty.host(code, name);
        setParty({ role: 'host', code, port: 0, addresses: [], selfName: name });
        toast(`Party open. Share code ${code}. Works across the internet — no setup.`, 'success');
      } else {
        const res = await window.vshop.party.host({ name, relayUrl: relay.trim() || undefined });
        setParty({ role: 'host', code: res.code, port: res.port, addresses: res.addresses, selfName: name, relayUrl: relay.trim() });
        toast(`Party open. Share code ${res.code}.`, 'success');
      }
    } catch (err) {
      toast(`Could not host: ${(err as Error).message}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const join = async () => {
    const code = joinCode.trim().toUpperCase();
    if (code.length < 4) {
      toast('Enter the share code first.', 'info');
      return;
    }
    setBusy(true);
    try {
      if (party.mode === 'webrtc') {
        const res = await rtcParty.join(code, name);
        setParty({ role: 'guest', code: res.code, selfName: name, notice: res.notice || 'peer-to-peer via WebRTC' });
        void sendParty({ data: JSON.stringify({ t: 'hello', name }) });
        toast(`Joined party ${res.code}.`, 'success');
      } else {
        const res = await window.vshop.party.join({ code, relayUrl: relay.trim() || undefined, name });
        setParty({ role: 'guest', code: res.code, selfName: name, notice: res.notice, relayUrl: relay.trim() });
        void sendParty({ data: JSON.stringify({ t: 'hello', name }) });
        toast(`Joined party ${res.code}.`, 'success');
      }
    } catch (err) {
      toast(`Could not join: ${(err as Error).message}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const leave = async () => {
    await leaveParty();
    setParty({ role: 'idle', code: '', port: 0, peers: [], notice: '', connected: false });
    toast('Left the party.', 'info');
  };

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(party.code);
      toast('Share code copied.', 'success');
    } catch {
      toast('Clipboard unavailable — read the code aloud.', 'info');
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal party-modal">
        <div className="modal-head">
          <span>Party mode — real-time collaboration</span>
          <button className="icon-btn" onClick={close}>×</button>
        </div>

        <div className="modal-body">
          <div className="party-section">
            <label className="field">
              <span>Display name</span>
              <input value={name} maxLength={32} onChange={(e) => setName(e.target.value)} disabled={party.role !== 'idle'} />
            </label>

            <div className="field">
              <span>Connection</span>
              <div className="seg" role="tablist" aria-label="Party connection type">
                <button
                  className={party.mode === 'webrtc' ? 'active' : ''}
                  disabled={party.role !== 'idle'}
                  onClick={() => pickMode('webrtc')}
                >
                  Internet · WebRTC
                </button>
                <button
                  className={party.mode === 'lan' ? 'active' : ''}
                  disabled={party.role !== 'idle'}
                  onClick={() => pickMode('lan')}
                >
                  LAN / Relay
                </button>
              </div>
              <p className="dim small">
                {party.mode === 'webrtc'
                  ? 'Works across countries: the share code connects everyone through WebRTC (direct when possible, TURN relay otherwise). No server to run.'
                  : 'Same network: local discovery finds the host by share code. Overseas: point every peer at a relay URL below.'}
              </p>
            </div>

            {party.mode === 'lan' ? (
              <label className="field">
                <span>Relay URL (optional)</span>
                <input
                  value={relay}
                  placeholder="wss://your-relay.example.com — run relay/server.mjs for internet play"
                  onChange={(e) => setRelay(e.target.value)}
                  disabled={party.role !== 'idle'}
                />
              </label>
            ) : null}
          </div>

          {party.role === 'idle' ? (
            <div className="party-cols">
              <div className="party-card">
                <h3>Host party</h3>
                <p className="dim">
                  {party.mode === 'webrtc'
                    ? 'Generates a 6-character share code anyone in the world can use. Teammates click Join Party and type the code.'
                    : 'Opens a WebSocket server on this machine and answers LAN discovery broadcasts. Add a relay URL for internet play.'}
                </p>
                <button className="btn primary wide" disabled={busy} onClick={host}>
                  {busy ? 'Opening…' : 'Host Party'}
                </button>
              </div>
              <div className="party-card">
                <h3>Join party</h3>
                <input
                  className="code-input"
                  value={joinCode}
                  maxLength={6}
                  placeholder="SHARE CODE"
                  onChange={(e) => setJoinCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
                />
                <button className="btn wide" disabled={busy || joinCode.length < 4} onClick={join}>
                  {busy ? 'Connecting…' : 'Join Party'}
                </button>
              </div>
            </div>
          ) : null}

          {party.role === 'host' ? (
            <div className="party-live">
              <div className="share-code-box">
                <div className="dim small">Share code</div>
                <div className="share-code">{party.code}</div>
                <button className="btn small" onClick={copyCode}>Copy code</button>
              </div>
              <div className="party-info">
                {party.mode === 'webrtc' ? (
                  <div><span className="dim">Transport</span> <b>WebRTC · peer-to-peer / TURN</b></div>
                ) : (
                  <>
                    <div><span className="dim">Port</span> <b>{party.port}</b></div>
                    <div><span className="dim">LAN addresses</span> <b>{party.addresses.join(', ') || 'no LAN adapter'}</b></div>
                  </>
                )}
                <p className="dim small">
                  {party.mode === 'webrtc'
                    ? 'Teammates anywhere click Join Party and type the code. Audio takes follow the timeline; large files sync once connected.'
                    : 'Same network: teammates click Join Party and type the code. Across the internet: run node relay/server.mjs on a public host, set the relay URL here and on each teammate, then restart this party.'}
                </p>
              </div>
            </div>
          ) : null}

          {party.role === 'guest' ? (
            <div className="party-live">
              <div className="share-code-box">
                <div className="dim small">Connected to</div>
                <div className="share-code">{party.code}</div>
              </div>
              <div className="party-info">
                <div><span className="dim">Via</span> <b>{party.notice || 'host'}</b></div>
                <p className="dim small">Your edits go to the host, are applied there, and are broadcast to everyone in the room.</p>
              </div>
            </div>
          ) : null}

          <div className="party-section">
            <label className="switch-row">
              <span>
                <b>Show Teammate Activity</b>
                <span className="dim small"> — live coloured playheads, selection halos and “Alex is recording…” badges on the timeline.</span>
              </span>
              <input
                type="checkbox"
                className="switch"
                checked={party.showActivity}
                onChange={(e) => setParty({ showActivity: e.target.checked })}
              />
            </label>
          </div>

          {party.role !== 'idle' ? (
            <div className="party-section">
              <div className="party-roster">
                <span className="chip">You · {party.selfName}</span>
                {party.peers.length === 0 ? <span className="dim small">No teammates connected yet.</span> : null}
                {party.peers.map((p) => (
                  <span key={p.id} className="chip" style={{ borderColor: colorFor(p.id), color: colorFor(p.id) }}>
                    {p.name}
                  </span>
                ))}
              </div>
              <button className="btn danger" onClick={leave}>Leave party</button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
