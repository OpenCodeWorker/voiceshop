import mqtt from 'mqtt';
import type { MqttClient } from 'mqtt';
import type { PeerInfo } from '../types';

/**
 * Internet party transport.
 *
 * Signalling rides a public MQTT-over-WebSocket broker (EMQX primary, HiveMQ
 * fallback) on a room topic derived from the six-character share code. That
 * broker only carries the SDP/ICE handshake — a few small JSON frames. Once
 * the handshake lands, project traffic flows over a WebRTC data channel:
 * peer-to-peer when the NATs allow, through a TURN relay when they do not.
 *
 * No account, no port forwarding, no server to run — the two peers can be in
 * different countries on different networks. The host's role id is `host`;
 * every guest gets a random id, which is what the host sees as `peerId`.
 */

const BROKERS = ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'];
const TOPIC_ROOT = 'voiceshop/v1/room/';

const ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:global.stun.twilio.com:3478' },
  // Free public TURN pool (openrelay/metered). Replace with your own TURN
  // credentials for a permanent deployment — see README §5.3.
  {
    urls: [
      'turn:openrelay.metered.ca:80',
      'turn:openrelay.metered.ca:443',
      'turn:openrelay.metered.ca:443?transport=tcp',
    ],
    username: 'openrelayproject',
    credential: 'openrelayproject',
  },
];

export type RtcRole = 'idle' | 'host' | 'guest';

export interface RtcStatus {
  role: RtcRole;
  code?: string;
  notice?: string;
  connected?: boolean;
}

interface Events {
  onMessage(peerId: string, data: string): void;
  onPeers(peers: PeerInfo[]): void;
  onStatus(status: RtcStatus): void;
}

interface Link {
  id: string;
  pc: RTCPeerConnection;
  dc: RTCDataChannel | null;
  name: string;
  pendingIce: RTCIceCandidateInit[];
}

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function makeShareCode(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < 6; i += 1) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

/** Stable, non-reversible topic segment so rooms are not trivially enumerable. */
function roomTopic(code: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x1000193;
  const s = `voiceshop:${code.toUpperCase()}`;
  for (let i = 0; i < s.length; i += 1) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = (Math.imul(h2, 31) + c) >>> 0;
  }
  return TOPIC_ROOT + h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
}

function randId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}

function connectBroker(urls: string[], index = 0): Promise<MqttClient> {
  return new Promise((resolve, reject) => {
    const url = urls[index];
    const client = mqtt.connect(url, {
      clientId: `vs_${Math.random().toString(36).slice(2, 10)}`,
      clean: true,
      reconnectPeriod: 0,
      connectTimeout: 8000,
      keepalive: 30,
    });
    let settled = false;
    const fail = () => {
      if (settled) return;
      settled = true;
      try {
        client.end(true);
      } catch {
        /* already closed */
      }
      if (index + 1 < urls.length) {
        connectBroker(urls, index + 1).then(resolve, reject);
      } else {
        reject(new Error('Could not reach the signalling broker. Check your internet connection.'));
      }
    };
    const timer = window.setTimeout(fail, 9000);
    client.once('connect', () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(client);
    });
    client.once('error', fail);
  });
}

function makePc(): RTCPeerConnection {
  return new RTCPeerConnection({ iceServers: ICE_SERVERS });
}

class WebRTCParty {
  private client: MqttClient | null = null;
  private topic = '';
  private links = new Map<string, Link>();
  private events: Events = {
    onMessage: () => {},
    onPeers: () => {},
    onStatus: () => {},
  };
  private hostAnnounceWaiter: ((announce: { name?: string } | null) => void) | null = null;
  role: RtcRole = 'idle';
  code = '';
  selfId = '';
  selfName = 'Creator';
  private guestSeq = 0;

  setEvents(events: Partial<Events>): void {
    this.events = { ...this.events, ...events };
  }

  private peers(): PeerInfo[] {
    const out: PeerInfo[] = [];
    for (const link of this.links.values()) {
      if (link.dc && link.dc.readyState === 'open') {
        out.push({ id: link.id, name: link.name || 'Guest', self: false });
      }
    }
    return out;
  }

  private emitPeers(): void {
    this.events.onPeers(this.peers());
  }

  private status(patch: Partial<RtcStatus>): void {
    this.events.onStatus({
      role: patch.role ?? this.role,
      code: patch.code ?? this.code,
      notice: patch.notice,
      connected: patch.connected,
    });
  }

  private publish(msg: Record<string, unknown>, retain = false): void {
    if (!this.client || !this.topic) return;
    try {
      this.client.publish(this.topic, JSON.stringify(msg), { qos: 0, retain });
    } catch {
      /* socket closing */
    }
  }

  setPeerName(peerId: string, name: string): void {
    const link = this.links.get(peerId);
    if (link) {
      link.name = String(name).slice(0, 32) || 'Guest';
      this.emitPeers();
    }
  }

  private wireDc(link: Link): void {
    const dc = link.dc;
    if (!dc) return;
    dc.onopen = () => {
      this.emitPeers();
      this.status({
        role: this.role,
        code: this.code,
        connected: true,
        notice: this.role === 'host' ? `${link.name} connected` : 'peer-to-peer via WebRTC',
      });
      if (this.role === 'host') {
        link.dc?.send(JSON.stringify({ t: '__welcome', name: this.selfName }));
      } else {
        // Ask the host for the canonical project snapshot so both sides share
        // the same project / track ids. Without it, remote clip ops point at
        // tracks this machine never created and never render.
        link.dc?.send(JSON.stringify({ t: 'hello', name: this.selfName }));
      }
    };
    dc.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      if (event.data.startsWith('{"t":"__')) {
        try {
          const ctl = JSON.parse(event.data) as { t?: string; name?: string };
          if (ctl.t === '__welcome' && this.role === 'guest' && ctl.name) {
            const host = this.links.get('host');
            if (host) host.name = String(ctl.name).slice(0, 32);
            this.emitPeers();
          }
        } catch {
          /* ignore control frame */
        }
        return;
      }
      this.events.onMessage(link.id, event.data);
    };
    dc.onclose = () => {
      this.links.delete(link.id);
      this.emitPeers();
      if (this.role === 'guest') {
        this.status({ role: 'idle', connected: false, notice: 'host disconnected' });
        this.role = 'idle';
      } else if (this.role === 'host') {
        this.status({ role: 'host', code: this.code, connected: true, notice: `${link.name} disconnected` });
      }
    };
    dc.onerror = () => {
      /* close handler covers cleanup */
    };
  }

  private newLink(id: string, name: string): Link {
    const old = this.links.get(id);
    if (old) {
      try {
        old.pc.close();
      } catch {
        /* already closed */
      }
    }
    const pc = makePc();
    const link: Link = { id, pc, dc: null, name, pendingIce: [] };
    this.links.set(id, link);
    pc.onicecandidate = (event) => {
      if (!event.candidate) return;
      this.publish({
        t: 'ice',
        from: this.selfId,
        to: id === 'host' ? 'host' : id,
        candidate: event.candidate.toJSON(),
      });
    };
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed') {
        this.status({ role: this.role, code: this.code, notice: 'connection failed — retrying via relay' });
      }
    };
    return link;
  }

  private addIce(link: Link, candidate: RTCIceCandidateInit): void {
    if (!candidate) return;
    if (link.pc.remoteDescription) {
      void link.pc.addIceCandidate(candidate).catch(() => {});
    } else {
      link.pendingIce.push(candidate);
    }
  }

  private async flushIce(link: Link): Promise<void> {
    const queued = link.pendingIce;
    link.pendingIce = [];
    for (const candidate of queued) {
      await link.pc.addIceCandidate(candidate).catch(() => {});
    }
  }

  private onBrokerMessage(payload: Uint8Array): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(new TextDecoder().decode(payload)) as Record<string, unknown>;
    } catch {
      return;
    }
    const type = String(msg.t || '');
    const from = String(msg.from || '');
    const to = String(msg.to || '');

    if (type === 'join' && this.role === 'host' && to === 'host') {
      // Public brokers do not deliver retained messages reliably, so the host
      // answers each join probe directly.
      this.publish({ t: 'host', from: 'host', to: from, name: this.selfName });
      return;
    }

    if (type === 'host' && this.role === 'guest' && to === this.selfId) {
      const name = String(msg.name || 'Host');
      if (this.hostAnnounceWaiter) {
        const resolve = this.hostAnnounceWaiter;
        this.hostAnnounceWaiter = null;
        resolve({ name });
      }
      const host = this.links.get('host');
      if (host) {
        host.name = name;
        this.emitPeers();
      }
      return;
    }

    if (type === 'offer' && this.role === 'host' && to === 'host') {
      void this.handleOffer(from, String(msg.name || 'Guest'), String(msg.sdp || '')).catch(() => {});
      return;
    }

    if (type === 'answer' && this.role === 'guest' && to === this.selfId) {
      const host = this.links.get('host');
      if (!host) return;
      void (async () => {
        try {
          await host.pc.setRemoteDescription({ type: 'answer', sdp: String(msg.sdp || '') });
          await this.flushIce(host);
        } catch (err) {
          this.status({ role: 'guest', code: this.code, notice: `handshake failed: ${(err as Error).message}` });
        }
      })();
      return;
    }

    if (type === 'ice') {
      let link: Link | undefined;
      if (this.role === 'host') {
        link = to === 'host' ? this.links.get(from) : undefined;
      } else if (to === this.selfId) {
        link = this.links.get('host');
      }
      if (link && msg.candidate && typeof msg.candidate === 'object') {
        this.addIce(link, msg.candidate as RTCIceCandidateInit);
      }
      return;
    }

    if (type === 'bye' && this.role === 'host') {
      const link = this.links.get(from);
      if (link) {
        try {
          link.dc?.close();
          link.pc.close();
        } catch {
          /* already closed */
        }
        this.links.delete(from);
        this.emitPeers();
      }
    }
  }

  private async handleOffer(guestId: string, name: string, sdp: string): Promise<void> {
    const link = this.newLink(guestId, name || 'Guest');
    link.pc.ondatachannel = (event) => {
      link.dc = event.channel;
      this.wireDc(link);
    };
    try {
      await link.pc.setRemoteDescription({ type: 'offer', sdp });
      await this.flushIce(link);
      const answer = await link.pc.createAnswer();
      await link.pc.setLocalDescription(answer);
      this.publish({ t: 'answer', from: 'host', to: guestId, sdp: answer.sdp, name: this.selfName });
    } catch (err) {
      this.status({ role: 'host', code: this.code, notice: `handshake failed: ${(err as Error).message}` });
    }
  }

  private async start(code: string): Promise<MqttClient> {
    const clean = code.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    if (clean.length < 4) throw new Error('Enter the full share code.');
    this.topic = roomTopic(clean);
    const client = await connectBroker(BROKERS);
    this.client = client;
    client.on('message', (_topic, payload) => this.onBrokerMessage(payload));
    client.on('close', () => {
      if (this.client === client && this.role !== 'idle') {
        this.status({ role: this.role, code: this.code, notice: 'signalling connection closed' });
      }
    });
    await new Promise<void>((resolve) => {
      client.subscribe(this.topic, { qos: 0 }, () => resolve());
    });
    return client;
  }

  async host(code: string, name: string): Promise<{ code: string }> {
    await this.leave();
    this.selfName = name || 'Creator';
    const clean = code.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    this.role = 'host';
    this.code = clean;
    this.selfId = 'host';
    try {
      await this.start(clean);
    } catch (err) {
      await this.leave();
      throw err;
    }
    this.publish({ t: 'host-up', from: 'host', name: this.selfName });
    this.status({ role: 'host', code: clean, connected: true, notice: 'waiting for teammates' });
    this.emitPeers();
    return { code: clean };
  }

  async join(code: string, name: string): Promise<{ code: string; notice: string }> {
    await this.leave();
    this.selfName = name || 'Creator';
    const clean = code.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    this.role = 'guest';
    this.code = clean;
    this.selfId = randId('g');

    // Arm the announce listener before subscribing: the host's retained
    // announcement can arrive in the same tick as the SUBACK.
    const announcerPromise = new Promise<{ name?: string } | null>((resolve) => {
      const timer = window.setTimeout(() => {
        this.hostAnnounceWaiter = null;
        resolve(null);
      }, 10000);
      this.hostAnnounceWaiter = (announce) => {
        window.clearTimeout(timer);
        resolve(announce);
      };
    });

    try {
      await this.start(clean);
    } catch (err) {
      this.hostAnnounceWaiter = null;
      await this.leave();
      throw err;
    }

    // Probe for the host until it answers (the request/response replaces a
    // retained message — public brokers drop those).
    const probe = window.setInterval(() => {
      if (this.role !== 'guest') return;
      this.publish({ t: 'join', from: this.selfId, to: 'host', name: this.selfName });
    }, 600);
    this.publish({ t: 'join', from: this.selfId, to: 'host', name: this.selfName });

    const announcer = await announcerPromise;
    window.clearInterval(probe);
    if (!announcer) {
      await this.leave();
      throw new Error('No host answered that code. Check the code, or the host may be offline.');
    }

    const link = this.newLink('host', String(announcer.name || 'Host'));
    link.dc = link.pc.createDataChannel('vshop', { ordered: true });
    this.wireDc(link);

    try {
      const offer = await link.pc.createOffer();
      await link.pc.setLocalDescription(offer);
      this.publish({ t: 'offer', from: this.selfId, to: 'host', sdp: offer.sdp, name: this.selfName });
    } catch (err) {
      await this.leave();
      throw new Error(`Could not open the connection: ${(err as Error).message}`);
    }

    this.status({ role: 'guest', code: clean, connected: true, notice: 'peer-to-peer via WebRTC' });
    this.emitPeers();
    return { code: clean, notice: 'peer-to-peer via WebRTC' };
  }

  send(payload: { peer?: string; data: string }): { ok: boolean; sent: number } {
    let sent = 0;
    for (const [id, link] of this.links) {
      if (payload.peer && payload.peer !== 'all' && id !== payload.peer) continue;
      const dc = link.dc;
      if (dc && dc.readyState === 'open') {
        try {
          dc.send(payload.data);
          sent += 1;
        } catch {
          /* channel closing */
        }
      }
    }
    return { ok: sent > 0, sent };
  }

  bufferedBytes(): number {
    let total = 0;
    for (const link of this.links.values()) {
      if (link.dc) total = Math.max(total, link.dc.bufferedAmount);
    }
    return total;
  }

  async leave(): Promise<void> {
    const wasHost = this.role === 'host';
    const hadClient = this.client;
    const hadTopic = this.topic;
    if (wasHost && hadClient && hadTopic) {
      try {
        hadClient.publish(hadTopic, '', { qos: 0, retain: true });
      } catch {
        /* broker socket closing */
      }
    }
    if (this.role === 'guest' && hadTopic) this.publish({ t: 'bye', from: this.selfId });
    for (const link of this.links.values()) {
      try {
        link.dc?.close();
        link.pc.close();
      } catch {
        /* already closed */
      }
    }
    this.links.clear();
    if (hadClient) {
      try {
        hadClient.end(true);
      } catch {
        /* already ended */
      }
    }
    this.client = null;
    this.topic = '';
    this.hostAnnounceWaiter = null;
    this.role = 'idle';
    this.code = '';
    this.selfId = '';
    this.emitPeers();
    this.status({ role: 'idle', connected: false });
  }
}

export const rtcParty = new WebRTCParty();
