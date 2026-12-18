import type { Asset, Op } from '../types';

/**
 * File paths are machine-local: the same project on two machines resolves the
 * same asset id to two different absolute paths (and two different `vshop://`
 * tokens). Party ops therefore carry asset *metadata* only — name, duration,
 * flags, waveform — and each peer re-attaches its own paths after the op lands.
 */
const LOCAL_FIELDS = ['path', 'audioPath', 'thumbPath', 'url', 'audioUrl', 'thumbUrl', 'origin'] as const;

export function assetMeta(asset: Asset): Asset {
  const out: Asset = { ...asset, path: '', audioPath: null, thumbPath: null, url: null, audioUrl: null, thumbUrl: null };
  delete out.origin;
  return out;
}

export function sanitizeOp(op: Op): Op {
  if (op.t === 'asset.add') return { ...op, asset: assetMeta(op.asset) };
  if (op.t === 'asset.update') {
    const patch: Partial<Asset> = { ...op.patch };
    for (const field of LOCAL_FIELDS) delete patch[field];
    return { ...op, patch };
  }
  return op;
}
