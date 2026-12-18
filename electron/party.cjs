'use strict';

const dgram = require('node:dgram');
const os = require('node:os');
const crypto = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');
const { PARTY_MESSAGE, PARTY_PEERS, PARTY_STATUS } = require('./channels.cjs');

const DISCOVERY_PORT = 47821;
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

let wss = null;
let udp = null;
let client = null;
let clientUdp = null;
let hostCode = null;
let hostPort = null;
let role = 'idle';
let peerSeq = 1;
const peers = new Map(); // ws -> { id, name }
let webContents = null;

function emit(channel, payload) {
  if (webContents && !webContents.isDestroyed()) webContents.send(channel, payload);
}

function setStatus(status) {
  role = status.role;
  emit(PARTY_STATUS, status);
}

function makeCode() {
  const bytes = crypto.randomBytes(6);
  let out = '';
  for (let i = 0; i < 6; i += 1) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

function localAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const iface of list || []) {
      if (iface.family === 'IPv4' && !iface.internal) out.push(iface.address);
    }
  }
  return out;
}

function peerList() {
  return [...peers.values()].map((p) => ({ id: p.id, name: p.name, self: false }));
}

function broadcastPeers() {
  emit(PARTY_PEERS, peerList());
}

async function teardown() {
  if (client) {
    try {
      client.removeAllListeners();
      client.close();
    } catch {
      /* socket already dead */
    }
    client = null;
  }
  if (clientUdp) {
    try {
      clientUdp.close();
    } catch {
      /* already closed */
    }
    clientUdp = null;
  }
  if (wss) {
    for (const ws of peers.keys()) {
      try {
        ws.terminate();
      } catch {
        /* peer already gone */
      }
    }
    peers.clear();
    await new Promise((resolve) => {
      try {
        wss.close(() => resolve());
      } catch {
        resolve();
      }
    });
    wss = null;
  }
  if (udp) {
    try {
      udp.close();
    } catch {
      /* already closed */
    }
    udp = null;
  }
  hostCode = null;
  hostPort = null;
}

async function leave() {
  await teardown();
  setStatus({ role: 'idle' });
  emit(PARTY_PEERS, []);
  return { ok: true };
}

async function host({ name }) {
  await teardown();
  hostCode = makeCode();
  wss = new WebSocketServer({ port: 0, host: '0.0.0.0' });

  await new Promise((resolve, reject) => {
    wss.once('listening', resolve);
    wss.once('error', reject);
  });
  hostPort = wss.address().port;

  wss.on('connection', (ws, req) => {
    const id = `peer${peerSeq++}`;
    peers.set(ws, { id, name: 'Guest' });
    broadcastPeers();
    emit(PARTY_STATUS, {
      role: 'host',
      code: hostCode,
      port: hostPort,
      peers: peers.size,
      notice: `peer ${id} joined from ${req.socket.remoteAddress}`,
    });

    ws.on('message', (data) => {
      const text = data.toString();
      // First message a peer sends is its identity card; keep main dumb otherwise.
      if (text.startsWith('{"t":"hello"')) {
        try {
          const parsed = JSON.parse(text);
          const entry = peers.get(ws);
          if (entry && parsed.name) {
            entry.name = String(parsed.name).slice(0, 40);
            broadcastPeers();
          }
        } catch {
          /* malformed hello, ignore */
        }
      }
      emit(PARTY_MESSAGE, { peerId: id, data: text });
    });

    ws.on('close', () => {
      peers.delete(ws);
      broadcastPeers();
      emit(PARTY_STATUS, { role: 'host', code: hostCode, port: hostPort, peers: peers.size });
    });

    ws.on('error', () => {
      /* close handler cleans up */
    });
  });

  udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  udp.on('message', (msg, rinfo) => {
    const text = msg.toString();
    if (text === `VS_DISCOVER ${hostCode}`) {
      const reply = `VS_HOST ${hostCode} ${hostPort} ${os.hostname()}`;
      udp.send(reply, rinfo.port, rinfo.address, () => {});
    }
  });
  udp.on('error', () => {
    /* discovery is best effort; relay join still works */
  });
  udp.bind(DISCOVERY_PORT);

  setStatus({
    role: 'host',
    code: hostCode,
    port: hostPort,
    addresses: localAddresses(),
    name: name || 'Host',
  });

  return { code: hostCode, port: hostPort, addresses: localAddresses() };
}

function discover(code, timeoutMs = 6000) {
  return new Promise((resolve, reject) => {
    const sock = dgram.createSocket('udp4');
    clientUdp = sock;
    const timer = setTimeout(() => {
      try {
        sock.close();
      } catch {
        /* closed already */
      }
      clientUdp = null;
      reject(new Error('No host answered that code on this network.'));
    }, timeoutMs);

    sock.on('message', (msg, rinfo) => {
      const text = msg.toString();
      const parts = text.split(' ');
      if (parts[0] === 'VS_HOST' && parts[1] === code) {
        clearTimeout(timer);
        const port = Number(parts[2]);
        const hostName = parts[3] || 'host';
        try {
          sock.close();
        } catch {
          /* closed already */
        }
        clientUdp = null;
        resolve({ port, hostName, address: rinfo.address });
      }
    });
    sock.on('error', () => {
      /* broadcast blocked, wait for timeout */
    });
    sock.bind(() => {
      sock.setBroadcast(true);
      const payload = Buffer.from(`VS_DISCOVER ${code}`);
      const targets = ['255.255.255.255', '127.0.0.1', ...localAddresses().map((a) => {
        const parts = a.split('.');
        return `${parts[0]}.${parts[1]}.${parts[2]}.255`;
      })];
      for (const target of targets) {
        sock.send(payload, DISCOVERY_PORT, target, () => {});
      }
    });
  });
}

function openClientSocket(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { handshakeTimeout: 8000 });
    const timer = setTimeout(() => {
      try {
        ws.terminate();
      } catch {
        /* already dead */
      }
      reject(new Error('Connection timed out.'));
    }, 9000);

    ws.once('open', () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.once('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`Could not connect: ${err.message}`));
    });
  });
}

async function join({ code, relayUrl, name }) {
  await teardown();
  const clean = String(code || '').trim().toUpperCase();
  if (clean.length < 4) throw new Error('Enter the full share code.');

  let url;
  let notice;
  if (relayUrl) {
    const base = relayUrl.replace(/\/$/, '');
    url = `${base}?code=${encodeURIComponent(clean)}&role=guest`;
    notice = `relay ${base}`;
  } else {
    const found = await discover(clean);
    const address = found.address || '127.0.0.1';
    url = `ws://${address}:${found.port}`;
    notice = `${found.hostName} @ ${address}`;
  }

  const ws = await openClientSocket(url);
  client = ws;
  ws.on('message', (data) => emit(PARTY_MESSAGE, { peerId: 'host', data: data.toString() }));
  ws.on('close', () => {
    client = null;
    setStatus({ role: 'idle', notice: 'host disconnected' });
  });
  ws.on('error', () => {
    /* close handler covers status */
  });

  setStatus({ role: 'guest', code: clean, notice });
  ws.send(JSON.stringify({ t: 'hello', name: name || 'Guest' }));
  return { ok: true, code: clean, notice };
}

function send({ peer, data }) {
  if (role === 'host') {
    for (const [ws, info] of peers) {
      if (peer && peer !== 'all' && info.id !== peer) continue;
      if (ws.readyState === WebSocket.OPEN) ws.send(data);
    }
    return { ok: true, sent: peers.size };
  }
  if (client && client.readyState === WebSocket.OPEN) {
    client.send(data);
    return { ok: true, sent: 1 };
  }
  return { ok: false, sent: 0 };
}

function attach(contents) {
  webContents = contents;
}

module.exports = { host, join, send, leave, attach, localAddresses };
