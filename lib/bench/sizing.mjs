// Input size limits of the bench. Pure, no DOM. The cap exists so a pasted file cannot make the page sluggish;
// there is no server and no endpoint. Fields are never truncated silently: over-limit input is refused with a message.

/** Maximum characters per bench field (spec.md, acceptance.md, path, command, content). */
export const MAX_FIELD_CHARS = 20000;

/** @param {number} n @returns {string} 20000 -> "20,000" (locale independent) */
export function formatCount(n) {
  return String(Math.trunc(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** @param {unknown} text @returns {boolean} */
export function overLimit(text) {
  return typeof text === 'string' && text.length > MAX_FIELD_CHARS;
}

/**
 * The visible message for an over-limit field, or null when the field is fine.
 * @param {string} label name of the field as the visitor sees it
 * @param {unknown} text
 * @returns {string | null}
 */
export function limitMessage(label, text) {
  if (!overLimit(text)) return null;
  const n = /** @type {string} */ (text).length;
  return `${label} has ${formatCount(n)} characters. The bench accepts at most ${formatCount(MAX_FIELD_CHARS)} per field, so nothing was evaluated. Shorten it by ${formatCount(n - MAX_FIELD_CHARS)} characters.`;
}
