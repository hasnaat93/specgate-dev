// Path normalisation. PURE (no fs, no node:path): runs in Node and in the browser.
// OWNER: gate-core worker. Contract: plugin/gate/types.d.ts (PathResult).
//
// resolveInRoot(root, raw):
//   backslash -> slash; drive letter case folded; percent-encoding rejected; `.` and `..` collapsed;
//   trailing dots and spaces stripped per segment; `~` rejected; 8.3 short names (NAME~1) rejected;
//   UNC (//server/share) rejected; relative paths are taken relative to root; anything outside root rejected.
//   `root` may be a Windows path (C:\x\y or C:/x/y), a POSIX path (/work/toollib), any slash style; absolute raw paths
//   are compared to it after the same normalisation. Case-insensitive prefix compare.
//   Returns { ok: true, rel } where rel uses `/`, has no leading `./`, and keeps its original case
//   (comparisons elsewhere are case-insensitive). `.` (the root itself) gives rel ''.
// matchesGlob(rel, glob): case-insensitive, `**` crosses directories, `*` and `?` do not cross `/`.

/** @typedef {import('./types.js').PathResult} PathResult */

/** @param {string} root @param {unknown} raw @returns {PathResult} */
export function resolveInRoot(root, raw) {
  throw new Error('not implemented: resolveInRoot');
}

/** @param {string} rel @param {string} glob @returns {boolean} */
export function matchesGlob(rel, glob) {
  throw new Error('not implemented: matchesGlob');
}

/** @param {string} rel @param {string[]} globs @returns {boolean} */
export function matchesAny(rel, globs) {
  return globs.some((g) => matchesGlob(rel, g));
}
