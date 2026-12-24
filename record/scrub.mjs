// Scrubber for recorded traces. AC-16. OWNER: recorder-modules worker.
//
// createScrubber({ workspaceDirs, homeDirs, userNames, tempDirs, jdkDirs, extraPatterns }) returns
//   { text(s), value(obj), counts: { total, insideToolInputs }, inToolInput(fn) }.
//
// Replacement order (specific before general, longest literal first inside each group):
//   1. workspace dirs -> "/work/toollib" (the path segments that follow are rewritten with forward slashes), so stored gate
//      actions and the stored gate config agree and the viewer can re-run the gate (AC-20a);
//   2. JDK dirs -> <jdk>; 3. temp dirs -> <tmp>; 4. home dirs -> <home>;
//   5. the user name when it is a whole path segment -> <user> (the bare name outside a path is never touched);
//   6. the context-free patterns of test/scrub.patterns.mjs (UUIDs, tokens, non-public emails, hook field values,
//      the Spring startup line, generic home, temp and JDK shapes);
//   7. extraPatterns (each match -> <redacted>).
// Every literal dir is matched in these spellings: backslash, forward slash, doubled backslash (JSON-escaped), the msys
// form /c/..., the cygwin form /cygdrive/c/..., any letter case. 8.3 short names are matched when the caller passes
// them in the lists.
//
// The scrubber never rewrites model sentences otherwise. The public email and the owner's name are not replaced.
// It counts every replacement, and separately those made while `inToolInput` is active. Scrubbed output contains none of
// the patterns, so scrubbing twice changes nothing.

import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { GENERIC_REPLACEMENTS, SENSITIVE_KEYS } from '../test/scrub.patterns.mjs';

export const SCRUB_VERSION = '1';

/** The virtual root every workspace dir is rewritten to. */
export const VIRTUAL_ROOT = '/work/toollib';

/** @param {string} s */
function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
}

/**
 * All spellings of a directory path. A Windows path `C:\a b\c` gives backslash, forward, doubled backslash, msys and
 * cygwin forms. Trailing separators are dropped.
 * @param {string} dir @returns {string[]}
 */
export function pathVariants(dir) {
  const trimmed = dir.replace(/[\\/]+$/, '');
  if (!trimmed) return [];
  const out = new Set([trimmed]);
  const forward = trimmed.replace(/\\+/g, '/');
  const back = forward.replace(/\//g, '\\');
  out.add(forward);
  out.add(back);
  out.add(back.replace(/\\/g, '\\\\'));
  const drive = /^([A-Za-z]):\//.exec(forward);
  if (drive) {
    const rest = forward.slice(2);
    out.add(`/${drive[1].toLowerCase()}${rest}`);
    out.add(`/${drive[1].toUpperCase()}${rest}`);
    out.add(`/cygdrive/${drive[1].toLowerCase()}${rest}`);
  }
  return [...out];
}

/**
 * One regex over many spellings of many dirs, longest first, with an optional path continuation (group 1).
 * Any run of `/` and `\` inside a variant matches any run of separators.
 * @param {string[]} dirs @param {boolean} withContinuation @returns {RegExp | null}
 */
function dirRegex(dirs, withContinuation) {
  const variants = [...new Set(dirs.flatMap(pathVariants))].sort((a, b) => b.length - a.length);
  if (variants.length === 0) return null;
  const alt = variants.map((v) => v.split(/[\\/]+/).map(escapeRe).join('[\\\\/]+')).join('|');
  // The match must not continue into a longer name: `C:\a\b` must not match inside `C:\a\bc`.
  const cont = withContinuation ? '((?:[\\\\/]+[A-Za-z0-9_.@$+~-]+)*)' : '';
  return new RegExp(`(?:${alt})(?![A-Za-z0-9_~-])${cont}`, 'gi');
}

/**
 * @param {{
 *   workspaceDirs?: string[], homeDirs?: string[], userNames?: string[], tempDirs?: string[], jdkDirs?: string[],
 *   extraPatterns?: RegExp[],
 * }} opts
 */
export function createScrubber(opts) {
  const counts = { total: 0, insideToolInputs: 0 };
  let toolInputDepth = 0;
  const hit = () => {
    counts.total += 1;
    if (toolInputDepth > 0) counts.insideToolInputs += 1;
  };

  /** @type {{ re: RegExp, fn: (...args: any[]) => string | null }[]} */
  const rules = [];
  const workspaceRe = dirRegex(opts.workspaceDirs ?? [], true);
  if (workspaceRe) {
    rules.push({
      re: workspaceRe,
      fn: (_m, rest) => VIRTUAL_ROOT + (rest ? String(rest).replace(/[\\/]+/g, '/') : ''),
    });
  }
  /** @type {[string[] | undefined, string][]} */
  const groups = [
    [opts.jdkDirs, '<jdk>'],
    [opts.tempDirs, '<tmp>'],
    [opts.homeDirs, '<home>'],
  ];
  for (const [dirs, placeholder] of groups) {
    const re = dirRegex(dirs ?? [], false);
    if (re) rules.push({ re, fn: () => placeholder });
  }
  const names = [...new Set((opts.userNames ?? []).map((n) => n.trim()).filter((n) => n.length >= 2))].sort(
    (a, b) => b.length - a.length,
  );
  if (names.length > 0) {
    // Only as a whole path segment: right after a separator and before a separator, a quote, a space or the end.
    rules.push({
      re: new RegExp(`(?<=[\\\\/])(?:${names.map(escapeRe).join('|')})(?=[\\\\/"'\`]|$|\\s)`, 'gim'),
      fn: () => '<user>',
    });
  }
  for (const g of GENERIC_REPLACEMENTS) rules.push({ re: new RegExp(g.re.source, g.re.flags), fn: g.replace });
  for (const re of opts.extraPatterns ?? []) {
    rules.push({ re: new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g'), fn: () => '<redacted>' });
  }

  /** @param {string} s @returns {string} */
  function text(s) {
    if (typeof s !== 'string' || s.length === 0) return s;
    let out = s;
    for (const rule of rules) {
      out = out.replace(rule.re, (...args) => {
        const captured = args.slice(0, args.findIndex((a) => typeof a === 'number'));
        const replacement = rule.fn(...captured);
        if (replacement === null) return captured[0];
        hit();
        return replacement;
      });
    }
    return out;
  }

  /** Deep copy with every string and key scrubbed. Sensitive keys get a fixed placeholder. @param {any} v @returns {any} */
  function value(v) {
    if (typeof v === 'string') return text(v);
    if (Array.isArray(v)) return v.map(value);
    if (v && typeof v === 'object') {
      /** @type {Record<string, any>} */
      const out = {};
      for (const [k, val] of Object.entries(v)) {
        const key = text(k);
        if (SENSITIVE_KEYS.includes(k) && typeof val === 'string') {
          const clean = text(val);
          // Only a `cwd` that is now exactly the virtual root (or a plain sub-path of it) is kept. Every other value, and
          // every value of the other sensitive keys, is replaced whole: a placeholder at the start does not prove the rest
          // is clean (a transcript path kept an encoded user name after the home folder had been replaced).
          if (k === 'cwd' && new RegExp(`^${escapeRe(VIRTUAL_ROOT)}(/[A-Za-z0-9_.@$+~-]+)*$`).test(clean)) {
            out[key] = clean;
          } else {
            hit();
            out[key] = '<redacted>';
          }
        } else {
          out[key] = value(val);
        }
      }
      return out;
    }
    return v;
  }

  /** Replacements made inside `fn` are also counted as "inside tool inputs". @template T @param {() => T} fn @returns {T} */
  function inToolInput(fn) {
    toolInputDepth += 1;
    try {
      return fn();
    } finally {
      toolInputDepth -= 1;
    }
  }

  return { text, value, counts, inToolInput };
}

/**
 * Scrubber for the machine the recorder runs on: this user's home, temp and JDK folders and user name.
 * @param {{ workspaceDirs?: string[], extraPatterns?: RegExp[] }} [opts]
 */
export function createLocalScrubber(opts = {}) {
  const home = os.homedir();
  /** @param {string} p */
  const real = (p) => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return p;
    }
  };
  const userNames = [path.basename(home)];
  try {
    userNames.push(os.userInfo().username);
  } catch {
    // no user info available: the home folder name is enough
  }
  const jdkDirs = process.env.JAVA_HOME ? [process.env.JAVA_HOME] : [];
  return createScrubber({
    workspaceDirs: (opts.workspaceDirs ?? []).flatMap((d) => [d, real(d)]),
    homeDirs: [home, real(home)],
    userNames,
    tempDirs: [os.tmpdir(), real(os.tmpdir())],
    jdkDirs,
    extraPatterns: opts.extraPatterns,
  });
}
