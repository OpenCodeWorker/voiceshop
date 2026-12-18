import { CLIENT_ID } from './client';
import { onPartyMessage, sendParty, waitForPartyDrain } from './partyBus';
import { ingestAssets } from './importer';
import { useStore } from '../state/store';
import { assetMeta } from './assetMeta';
import type { Asset } from '../types';

/**
 * Full asset transfer for party mode.
 *
 * Each machine keeps its own media store, so asset ops carry metadata only
 * (assetMeta.ts). Bytes move separately over the party transport:
 *
 *   teammate downloads / imports / records
 *     → metadata op goes out (everyone sees the asset + clip appear)
 *     → shareAsset() streams the file to the host in chunks
 *     → host stores it, broadcasts an op, and streams it to the other guests
 *
 * Files are streamed through the main process one chunk at a time
 * (media.readChunk → base64 → party transport → media.receiveChunk), so a
 * 4K video never sits in renderer memory whole.
 */

const VIDEO_CHUNK = 48 * 1024; // raw bytes per chunk; base64 ≈ 64 kB on the wire
const AUDIO_CHUNK = 48 * 1024;
const AUDIO_STREAM_MAX = 80 * 1024 * 1024;
const VIDEO_STREAM_MAX = 4 * 1024 * 1024 * 1024;
const B64_STEP = 8 * 1024;

interface IncomingJob {
  assetId: string;
  name: string;
  files: string[];
  from: string;
  skip: boolean;
  chunks: number;
  bytes: number;
  queue: Promise<unknown>;
  startedAt: number;
}

const incoming = new Map<string, IncomingJob>();
const requested = new Set<string>();
const sharing = new Set<string>();
let wired = false;

function b64encode(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += B64_STEP) {
    out += String.fromCharCode.apply(
      null,
      Array.from(bytes.subarray(i, Math.min(bytes.length, i + B64_STEP))) as unknown as number[],
    );
  }
  return btoa(out);
}

function b64decode(text: string): Uint8Array {
  const raw = atob(text);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Ask main whether this machine already holds the bytes for an asset id. */
export async function locateLocal(asset: Pick<Asset, 'id'>): Promise<Partial<Asset> | null> {
  try {
    return (await window.vshop.media.locate(asset.id)) || null;
  } catch {
    return null;
  }
}

/**
 * After a metadata-only asset op lands, attach this machine's own paths if the
 * bytes are already here, otherwise ask the host to stream them.
 */
export function resolveAsset(asset: Asset): void {
  const store = useStore.getState();
  if (store.party.role === 'idle') return;

  void (async () => {
    const local = await locateLocal(asset);
    if (local && (local.audioUrl || local.url)) {
      const known = useStore.getState().project.assets.find((a) => a.id === asset.id);
      useStore.getState().dispatch(
        { t: 'asset.update', id: asset.id, patch: { ...local, hasAudio: asset.hasAudio, hasVideo: asset.hasVideo } },
        { remote: true },
      );
      if (known && !known.peaks && asset.hasAudio) {
        void ingestAssets([{ ...known, ...local }]);
      }
      return;
    }
    if (store.party.role === 'guest' && (asset.hasAudio || asset.hasVideo)) requestAsset(asset);
  })();
}

export function resolveMissingAssets(): void {
  const store = useStore.getState();
  if (store.party.role !== 'guest') return;
  for (const asset of store.project.assets) {
    if ((asset.hasAudio || asset.hasVideo) && !asset.audioUrl && !asset.url) requestAsset(asset);
  }
}

/** Ask the host for bytes we are missing. */
export function requestAsset(asset: Asset): void {
  const store = useStore.getState();
  if (store.party.role !== 'guest') return;
  if (requested.has(asset.id)) return;
  if (!asset.hasAudio && !asset.hasVideo) return;
  requested.add(asset.id);
  void sendParty({ data: JSON.stringify({ t: 'asset:request', assetId: asset.id }) });
}

/**
 * Stream one locally stored asset to `peer` (or the whole room).
 * Video assets send the video file; audio assets send their WAV.
 */
export async function pushAsset(asset: Asset, peer?: string): Promise<void> {
  const store = useStore.getState();
  if (store.party.role === 'idle') return;

  const files: string[] = [];
  if (asset.hasVideo && asset.kind === 'video') files.push('video');
  else if (asset.hasAudio) files.push('audio');
  if (!files.length) return;

  const key = `${asset.id}|${peer || 'auto'}`;
  if (sharing.has(key)) return;
  sharing.add(key);

  const target = peer || (store.party.role === 'host' ? 'all' : 'host');
  const label = asset.name.length > 28 ? `${asset.name.slice(0, 25)}…` : asset.name;

  try {
    const sizes: Record<string, number> = {};
    for (const kind of files) {
      const size = await window.vshop.media.fileSize(asset.id, kind as 'video' | 'audio').catch(() => 0);
      if (!size) {
        store.toast(`No local file for “${asset.name}” yet.`, 'info');
        return;
      }
      const max = kind === 'video' ? VIDEO_STREAM_MAX : AUDIO_STREAM_MAX;
      if (size > max) {
        store.toast(`“${asset.name}” is too large to send (${(size / 1e6).toFixed(0)} MB).`, 'info');
        return;
      }
      sizes[kind] = size;
    }

    await sendParty({
      peer: target,
      data: JSON.stringify({
        t: 'asset:begin',
        assetId: asset.id,
        name: asset.name,
        files,
        sizes,
        meta: assetMeta(asset),
        owner: asset.owner || CLIENT_ID,
      }),
    });

    let sentBytes = 0;
    const totalBytes = Object.values(sizes).reduce((a, b) => a + b, 0);
    let lastNotice = 0;

    for (const kind of files) {
      const chunkSize = kind === 'video' ? VIDEO_CHUNK : AUDIO_CHUNK;
      let offset = 0;
      for (;;) {
        const slice = await window.vshop.media.readChunk(asset.id, kind as 'video' | 'audio', offset, chunkSize);
        const bytes = new Uint8Array(slice.data);
        if (!bytes.length) break;
        await sendParty({
          peer: target,
          data: JSON.stringify({ t: 'asset:chunk', assetId: asset.id, kind, data: b64encode(bytes) }),
        });
        offset += bytes.length;
        sentBytes += bytes.length;
        await waitForPartyDrain();
        if (offset % (chunkSize * 8) === 0) await sleep(0);
        const now = Date.now();
        if (totalBytes > 8 * 1024 * 1024 && now - lastNotice > 4000) {
          lastNotice = now;
          const pct = Math.min(100, Math.round((sentBytes / totalBytes) * 100));
          useStore.getState().toast(`Sending “${label}”… ${pct}%`, 'info');
        }
        if (slice.eof) break;
      }
    }

    await sendParty({ peer: target, data: JSON.stringify({ t: 'asset:end', assetId: asset.id }) });
    store.toast(`Sent “${label}” (${(totalBytes / 1e6).toFixed(1)} MB) to the room.`, 'info');
  } catch (err) {
    store.toast(`Could not send “${label}”: ${(err as Error).message}`, 'error');
  } finally {
    sharing.delete(key);
  }
}

/** New locally created media (download, import, recording) goes to the party. */
export function shareAsset(asset: Asset): void {
  const store = useStore.getState();
  if (store.party.role === 'idle') return;
  if (!asset.audioUrl && !asset.url) return;
  void pushAsset(asset);
}

/** @deprecated kept for callers that only have audio */
export function shareAssetAudio(asset: Asset): void {
  shareAsset(asset);
}

async function finishJob(job: IncomingJob): Promise<void> {
  const store = useStore.getState();
  try {
    const saved = await window.vshop.media.receiveFinish(job.assetId);
    const known = store.project.assets.find((a) => a.id === saved.id);
    if (known) {
      const [ready] = await ingestAssets([{ ...known, ...saved, peaks: undefined }]);
      store.dispatch(
        { t: 'asset.update', id: saved.id, patch: { ...saved, peaks: ready?.peaks } },
        { remote: true },
      );
    } else {
      const [ready] = await ingestAssets([saved]);
      if (ready) {
        store.dispatch({ t: 'asset.add', asset: ready }, { remote: true });
        if (store.party.role === 'host') {
          // Metadata out to the room, then bytes to anyone still missing them.
          void sendParty({
            peer: 'all',
            data: JSON.stringify({ t: 'op', op: { t: 'asset.add', asset: assetMeta(ready) } }),
          });
        }
      }
    }
    useStore.getState().toast(`Received “${saved.name}” from a teammate.`, 'success');
    if (store.party.role === 'host') {
      const fresh = useStore.getState().project.assets.find((a) => a.id === saved.id);
      if (fresh) void pushAsset(fresh, 'all');
    }
  } catch (err) {
    useStore.getState().toast(`Receiving media failed: ${(err as Error).message}`, 'error');
  }
}

/**
 * Handles asset:* messages. Returns true when the message was consumed so the
 * op/presence router can ignore it.
 */
export function handleAssetMessage(peerId: string, msg: Record<string, unknown>): boolean {
  const type = String(msg.t || '');
  if (!type.startsWith('asset:')) return false;
  const assetId = String(msg.assetId || '');
  if (!assetId) return true;

  if (type === 'asset:begin') {
    const files = Array.isArray(msg.files) ? msg.files.map(String).filter((k) => k === 'video' || k === 'audio') : [];
    if (!files.length) return true;
    const name = String(msg.name || 'teammate media');

    // Register synchronously so chunks arriving while setup runs are queued,
    // not dropped.
    const job: IncomingJob = {
      assetId,
      name,
      files,
      from: peerId,
      skip: false,
      chunks: 0,
      bytes: 0,
      queue: Promise.resolve(),
      startedAt: Date.now(),
    };
    job.queue = (async () => {
      const local = await locateLocal({ id: assetId });
      if (local && (local.audioUrl || local.url)) {
        job.skip = true;
        return;
      }
      try {
        await window.vshop.media.receiveBegin({ assetId, name, kinds: files });
        useStore.getState().toast(`Receiving “${name}” from a teammate…`, 'info');
      } catch (err) {
        job.skip = true;
        useStore.getState().toast(`Could not start receiving: ${(err as Error).message}`, 'error');
      }
    })();
    incoming.set(assetId, job);
    return true;
  }

  if (type === 'asset:chunk') {
    const job = incoming.get(assetId);
    if (!job) return true;
    const kind = String(msg.kind || 'audio');
    const bytes = b64decode(String(msg.data || ''));
    job.chunks += 1;
    job.bytes += bytes.length;
    // Serialised through the setup promise so chunks land after receiveBegin.
    job.queue = job.queue
      .then(async () => {
        if (job.skip) return false;
        return window.vshop.media.receiveChunk(assetId, kind, bytes);
      })
      .catch(() => false);
    return true;
  }

  if (type === 'asset:end') {
    const job = incoming.get(assetId);
    if (!job) return true;
    incoming.delete(assetId);
    void job.queue.then(() => {
      if (!job.skip) return finishJob(job);
      return undefined;
    });
    return true;
  }

  if (type === 'asset:request') {
    const store = useStore.getState();
    const asset = store.project.assets.find((a) => a.id === assetId);
    if (!asset) return true;
    // Only the host serves bytes; a guest asking a guest gets nothing.
    if (store.party.role === 'host') {
      void pushAsset(asset, peerId);
    } else if (peerId === 'host') {
      void pushAsset(asset, 'host');
    }
    return true;
  }

  return true;
}

export function initAssetSync(): void {
  if (wired) return;
  wired = true;
  onPartyMessage((peerId, data) => {
    if (!data.includes('"t":"asset:')) return;
    try {
      handleAssetMessage(peerId, JSON.parse(data) as Record<string, unknown>);
    } catch {
      /* malformed frame */
    }
  });
}
