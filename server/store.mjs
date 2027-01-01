// server/store.mjs — short-lived, in-memory result store. Nothing touches disk.
// Holds finished results (never the CV) under an unguessable token until the TTL ends.

import { randomBytes } from 'node:crypto';

export const TOKEN_RE = /^[A-Za-z0-9_-]{32}$/;
const RESERVED_BYTES = 256 * 1024; // room kept for one unfinished result; a tailored PDF is the largest

export function createStore({ ttlMs = 30 * 60 * 1000, maxItems = 500, maxBytes = 50 * 1024 * 1024, now = Date.now } = {}) {
  const items = new Map();
  let bytes = 0;
  let reserved = 0;

  const drop = (token) => {
    const e = items.get(token);
    if (!e) return false;
    bytes -= e.size;
    return items.delete(token);
  };
  const sweep = () => {
    for (const [token, e] of items) if (e.expires <= now()) drop(token);
  };

  return {
    /**
     * Take a place before the work starts, so a finished (and paid) result always fits.
     * Returns null when the store is full. Call put(result) -> token, or release(), when the work ends.
     */
    reserve() {
      sweep();
      if (items.size + reserved >= maxItems || bytes + (reserved + 1) * RESERVED_BYTES > maxBytes) return null;
      reserved++;
      let open = true;
      const release = () => { if (open) { open = false; reserved--; } };
      return {
        release,
        put(result) {
          release();
          const body = JSON.stringify(result);
          const size = Buffer.byteLength(body);
          const token = randomBytes(24).toString('base64url');
          items.set(token, { body, size, expires: now() + ttlMs });
          bytes += size;
          return token;
        },
      };
    },
    /** @returns {{body: string, expires: number}|null} */
    get(token) {
      const e = items.get(token);
      if (!e) return null;
      if (e.expires <= now()) { drop(token); return null; }
      return e;
    },
    delete: drop,
    sweep,
    size: () => items.size,
  };
}
