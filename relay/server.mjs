#!/usr/bin/env node
/**
 * VoiceShop party relay.
 *
 * A dumb room broadcast relay: every connection joins the room named by
 * `?code=XXXX`, and every text frame is forwarded to every other socket in the
 * same room. The host client still owns all project state; this process never
 * parses or stores anything.
 *
 * Run:  node relay/server.mjs            (PORT=8787 by default)
 *       PORT=9000 node relay/server.mjs
 * Then put wss://your-host:8787 in VoiceShop → Party → Relay URL on every peer.
 */
import { WebSocketServer } from 'ws';

const PORT = Number(process.env.PORT || 8787);
const MAX_ROOM = Number(process.env.MAX_ROOM || 12);
const rooms = new Map(); // code -> Set<WebSocket>

const wss = new WebSocketServer({ port: PORT, maxPayload: 8 * 1024 * 1024 });

wss.on('connection', (ws, req) => {
  let code = 'LOBBY';
  try {
    const url = new URL(req.url || '/', 'http://relay.local');
    code = (url.searchParams.get('code') || 'LOBBY').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12) || 'LOBBY';
  } catch {
    /* keep default room */
  }

  let room = rooms.get(code);
  if (!room) {
    room = new Set();
    rooms.set(code, room);
  }
  if (room.size >= MAX_ROOM) {
    ws.close(4001, 'room full');
    return;
  }
  room.add(ws);

  let alive = true;
  ws.on('pong', () => {
    alive = true;
  });

  ws.on('message', (data) => {
    for (const peer of room) {
      if (peer === ws) continue;
      if (peer.readyState === 1) {
        try {
          peer.send(data.toString());
        } catch {
          /* peer is going away; close handler removes it */
        }
      }
    }
  });

  ws.on('close', () => {
    room.delete(ws);
    if (room.size === 0) rooms.delete(code);
  });

  ws.on('error', () => {
    /* close handler cleans up */
  });

  const heartbeat = setInterval(() => {
    if (!alive) {
      clearInterval(heartbeat);
      try {
        ws.terminate();
      } catch {
        /* already gone */
      }
      return;
    }
    alive = false;
    try {
      ws.ping();
    } catch {
      /* already gone */
    }
  }, 30_000);

  ws.on('close', () => clearInterval(heartbeat));
});

console.log(`[voiceshop-relay] listening on :${PORT} (ws://<host>:${PORT}?code=<CODE>)`);
