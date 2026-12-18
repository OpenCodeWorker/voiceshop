import { rtcParty } from './webrtc';
import type { PeerInfo } from '../types';

/**
 * One message bus for both party transports.
 *
 *  - `lan`    → the main-process WebSocket server (same network, or a relay URL)
 *  - `webrtc` → PeerJS signalling + WebRTC data channels (works overseas, no setup)
 *
 * Everything above this file (ops, presence, asset transfer) is transport
 * agnostic: it only ever calls `sendParty` and subscribes with `onPartyMessage`.
 */

export type TransportMode = 'lan' | 'webrtc';

type MsgHandler = (peerId: string, data: string) => void;
type PeersHandler = (peers: PeerInfo[]) => void;
type StatusHandler = (status: Record<string, unknown>) => void;

let mode: TransportMode = 'lan';
let initialised = false;

const msgHandlers = new Set<MsgHandler>();
const peerHandlers = new Set<PeersHandler>();
const statusHandlers = new Set<StatusHandler>();

function emitMessage(peerId: string, data: string): void {
  for (const handler of msgHandlers) handler(peerId, data);
}
function emitPeers(peers: PeerInfo[]): void {
  for (const handler of peerHandlers) handler(peers);
}
function emitStatus(status: Record<string, unknown>): void {
  for (const handler of statusHandlers) handler(status);
}

export function initPartyBus(): void {
  if (initialised) return;
  initialised = true;

  window.vshop.party.onMessage(({ peerId, data }) => {
    if (mode === 'lan') emitMessage(peerId, data);
  });
  window.vshop.party.onPeers((peers) => {
    if (mode === 'lan') emitPeers(peers);
  });
  window.vshop.party.onStatus((status) => {
    if (mode === 'lan') emitStatus(status);
  });

  rtcParty.setEvents({
    onMessage: (peerId, data) => {
      if (mode === 'webrtc') emitMessage(peerId, data);
    },
    onPeers: (peers) => {
      if (mode === 'webrtc') emitPeers(peers);
    },
    onStatus: (status) => {
      if (mode === 'webrtc') emitStatus(status as unknown as Record<string, unknown>);
    },
  });
}

export function setPartyMode(next: TransportMode): void {
  mode = next;
}

export function partyMode(): TransportMode {
  return mode;
}

export function onPartyMessage(handler: MsgHandler): () => void {
  msgHandlers.add(handler);
  return () => msgHandlers.delete(handler);
}

export function onPartyPeers(handler: PeersHandler): () => void {
  peerHandlers.add(handler);
  return () => peerHandlers.delete(handler);
}

export function onPartyStatus(handler: StatusHandler): () => void {
  statusHandlers.add(handler);
  return () => statusHandlers.delete(handler);
}

export function sendParty(payload: { peer?: string; data: string }): Promise<{ ok: boolean; sent: number }> {
  if (mode === 'webrtc') {
    return Promise.resolve(rtcParty.send(payload));
  }
  return window.vshop.party.send(payload);
}

export async function waitForPartyDrain(high = 2 * 1024 * 1024): Promise<void> {
  if (mode !== 'webrtc') return;
  let guard = 0;
  while (rtcParty.bufferedBytes() > high && guard < 600) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    guard += 1;
  }
}

export async function leaveParty(): Promise<void> {
  if (mode === 'webrtc') await rtcParty.leave();
  await window.vshop.party.leave().catch(() => ({ ok: false }));
}
