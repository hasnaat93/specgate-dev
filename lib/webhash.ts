// Browser hashing for the bench. The implementation lives in lib/bench/logic.mjs so node tests exercise the very same code
// (node's webcrypto equals the browser's). It hashes the UTF-8 bytes of normaliseForHash(text), like plugin/gate/state.mjs.
import { WebCryptoUnavailableError, hashOfText, webCryptoAvailable, webSha256 } from './bench/logic.mjs';

export { WebCryptoUnavailableError, webCryptoAvailable };

/** SHA-256 hex of the given bytes-as-text. Throws WebCryptoUnavailableError on an insecure origin. */
export const sha256Hex: (text: string) => Promise<string> = webSha256;

/** Hash of the normalised text; '' when the text is empty (the file is missing). */
export const hashNormalised = (text: string): Promise<string> => hashOfText(text, webSha256);
