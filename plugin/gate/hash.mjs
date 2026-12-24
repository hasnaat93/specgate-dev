// Node-only SHA-256 adapter. The browser uses WebCrypto (lib/webhash.ts) over the same normalised text.
import { createHash } from 'node:crypto';

/** @param {string} text @returns {string} lowercase hex */
export function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
