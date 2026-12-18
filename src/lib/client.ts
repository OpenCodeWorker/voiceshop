/**
 * Stable per-window identity. Used for presence keys and for marking which
 * peer created an asset, so the hub knows who must push the bytes.
 */
export const CLIENT_ID = `peer_${Math.random().toString(36).slice(2, 9)}`;
