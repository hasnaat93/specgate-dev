// Path normalisation. PURE (no fs, no node:path): runs in Node and in the browser.
// OWNER: gate-core worker. Contract: plugin/gate/types.d.ts (PathResult).
//
// resolveInRoot(root, raw):
//   backslash -> slash; drive letter case folded; any `%` rejected (percent-encoding, %VAR%); `.` and `..` collapsed
//   lexically; trailing dots and spaces stripped per segment (a segment that becomes empty is rejected); `~` rejected;
//   8.3 short names (NAME~1) rejected; UNC and device prefixes (//server/share, \\?\, \\.\) rejected; a colon anywhere
//   but the drive position rejected (NTFS alternate data streams: `pom.xml::$DATA`); drive-relative `C:x` rejected;
//   NUL and control characters, `<>"|?*` and Windows device names (CON, NUL, COM1 ...) rejected; the empty string rejected.
//   Relative paths are taken relative to root; anything outside root is rejected.
//   `root` may be a Windows path (C:\x\y or C:/x/y), a POSIX path (/work/toollib), any slash style; absolute raw paths
//   are compared to it after the same normalisation, case-insensitively, on whole segments (/work/toollib-evil is
//   NOT inside /work/toollib).
//   The `~`, 8.3, device and character rules apply only to the part BELOW root: a Windows temp root may itself be
//   an 8.3 name such as C:\ws\RUNNER~1\ws
//   Returns { ok: true, rel } where rel uses `/`, has no leading `./`, and keeps its original case
//   (comparisons elsewhere are case-insensitive). `.` (the root itself) gives rel ''.
// matchesGlob(rel, glob): case-insensitive, `**` crosses directories, `*` and `?` do not cross `/`.
//   `dir/**` also matches `dir` itself. `a/**/b` also matches `a/b`. Everything else is literal.
// joinRoot(root, rel): absolute normalised text of rel below root, for the realpath callback in gate.mjs.

/** @typedef {import('./types.js').PathResult} PathResult */

const DEVICE_NAME = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/**
 * @typedef {{ ok: true, drive: string, abs: boolean, segs: string[] } | { ok: false, reason: string }} Parsed
 */

/**
 * Split one path string into drive, absoluteness and collapsed segments. No per-segment character rules here.
 * @param {string} text
 * @param {boolean} isRaw  true for the tool's path, false for the configured root
 * @returns {Parsed}
 */
function parsePath(text, isRaw) {
  const s = text.replace(/\\/g, '/');
  if (isRaw && s.includes('%')) return { ok: false, reason: 'it contains "%" (percent-encoding is not accepted)' };
  if (/[\u0000-\u001f]/.test(s)) return { ok: false, reason: 'it contains a control character' };
  if (s.startsWith('//')) return { ok: false, reason: 'UNC and device paths are not accepted' };
  let drive = '';
  let abs = false;
  let rest = s;
  const dm = /^([A-Za-z]):([\s\S]*)$/.exec(s);
  if (dm) {
    if (!dm[2].startsWith('/')) return { ok: false, reason: 'drive-relative paths (C:name) are not accepted' };
    drive = dm[1].toLowerCase();
    abs = true;
    rest = dm[2];
  } else if (s.startsWith('/')) {
    abs = true;
  }
  if (rest.includes(':')) return { ok: false, reason: 'it contains ":" (alternate data streams and device paths are not accepted)' };
  /** @type {string[]} */
  const out = [];
  for (const seg of rest.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (out.length === 0) return { ok: false, reason: 'it climbs above the top with ".."' };
      out.pop();
      continue;
    }
    const stripped = seg.replace(/[. ]+$/, '');
    if (stripped === '') return { ok: false, reason: 'a segment consists only of dots or spaces' };
    out.push(stripped);
  }
  return { ok: true, drive, abs, segs: out };
}

/** @param {string} seg @returns {string | null} reason or null when the segment is acceptable */
function badSegment(seg) {
  if (seg.startsWith('~') || /~[0-9]/.test(seg)) return 'it uses "~" (home and 8.3 short names are not accepted)';
  if (/[<>"|?*]/.test(seg)) return 'it contains a character that is not valid in file names';
  if (DEVICE_NAME.test(seg.split('.')[0].trimEnd())) return 'it names a Windows device';
  return null;
}

/** @param {string} root @param {unknown} raw @returns {PathResult} */
export function resolveInRoot(root, raw) {
  if (typeof raw !== 'string') return { ok: false, reason: 'the path is not a string' };
  if (raw === '') return { ok: false, reason: 'the path is empty' };
  if (raw.length > 4096) return { ok: false, reason: 'the path is longer than 4096 characters' };
  if (typeof root !== 'string' || root === '') return { ok: false, reason: 'the project root is not configured' };
  const rt = parsePath(root, false);
  if (!rt.ok || !rt.abs) return { ok: false, reason: 'the project root is not an absolute path' };
  const r = parsePath(raw, true);
  if (!r.ok) return r;
  /** @type {string[]} */
  let below;
  if (!r.abs) {
    below = r.segs;
  } else {
    const outside = { ok: /** @type {const} */ (false), reason: 'it is outside the project root' };
    if (r.drive !== rt.drive) return outside;
    if (r.segs.length < rt.segs.length) return outside;
    for (let i = 0; i < rt.segs.length; i++) {
      if (r.segs[i].toLowerCase() !== rt.segs[i].toLowerCase()) return outside;
    }
    below = r.segs.slice(rt.segs.length);
  }
  for (const seg of below) {
    const why = badSegment(seg);
    if (why) return { ok: false, reason: why };
  }
  return { ok: true, rel: below.join('/') };
}

/**
 * Absolute, normalised text of `rel` below `root` (slashes only, drive letter as configured). Null if root is unusable.
 * @param {string} root @param {string} rel @returns {string | null}
 */
export function joinRoot(root, rel) {
  if (typeof root !== 'string') return null;
  const rt = parsePath(root, false);
  if (!rt.ok || !rt.abs) return null;
  const dm = /^\s*([A-Za-z]):/.exec(root);
  const prefix = dm ? `${dm[1]}:` : '';
  const segText = rt.segs.join('/');
  const base = `${prefix}/${segText}`;
  if (!rel) return base;
  return segText ? `${base}/${rel}` : `${base}${rel}`;
}

/** @type {Map<string, RegExp>} */
const globCache = new Map();

/** @param {string} glob @returns {RegExp} */
function globToRegExp(glob) {
  const hit = globCache.get(glob);
  if (hit) return hit;
  let re = '';
  let i = 0;
  const n = glob.length;
  while (i < n) {
    const c = glob[i];
    if (c === '/' && glob.startsWith('/**', i) && i + 3 === n) {
      re += '(?:/.*)?';
      i = n;
    } else if (c === '*') {
      let j = i;
      while (glob[j] === '*') j++;
      const atStart = i === 0 || glob[i - 1] === '/';
      if (j - i >= 2 && atStart && glob[j] === '/') {
        re += '(?:.*/)?';
        i = j + 1;
      } else if (j - i >= 2 && atStart && j === n) {
        re += '.*';
        i = j;
      } else {
        re += '[^/]*';
        i = j;
      }
    } else if (c === '?') {
      re += '[^/]';
      i++;
    } else {
      re += c.replace(/[.+^${}()|[\]\\/-]/g, '\\$&');
      i++;
    }
  }
  const rx = new RegExp(`^${re}$`, 'i');
  if (globCache.size > 500) globCache.clear();
  globCache.set(glob, rx);
  return rx;
}

/** @param {string} rel @param {string} glob @returns {boolean} */
export function matchesGlob(rel, glob) {
  if (typeof rel !== 'string' || typeof glob !== 'string') return false;
  return globToRegExp(glob).test(rel);
}

/** @param {string} rel @param {string[]} globs @returns {boolean} */
export function matchesAny(rel, globs) {
  return globs.some((g) => matchesGlob(rel, g));
}
