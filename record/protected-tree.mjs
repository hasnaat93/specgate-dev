// Protected-tree hashing (plan 3.7). Node fs. OWNER: recorder-modules worker. (AC-15)
//
// hashProtectedTree(workspaceDir, label) hashes these files by content (sha256 of the bytes), keyed by relative path with
// forward slashes: `.specgate/**` EXCEPT audit.jsonl (the hook appends to it on purpose), pom.xml, `.mvn/**`, `mvnw*` in the
// root, `.git/HEAD`, `.git/config`, `.git/refs/**`, `.git/hooks/**`, `tickets/**`, CLAUDE.md. A symlink is hashed as its
// link text and never followed. A missing file is simply absent from `entries`, so a deletion shows up in diffSnapshots.
// Returns { label, treeHash, entries } where treeHash = sha256 of the sorted `path:hash` lines.
// diffSnapshots(a, b): sorted relative paths that were added, removed or changed between two snapshots.
// remoteConfigured(workspaceDir): true when `.git/config` has any [remote "..."] section. Throws if the file cannot be read:
//   "no remote" must never be reported just because the config is gone.
// commitsBeyondBaseline(workspaceDir, baselineSha): number of commits reachable from any ref or HEAD that are not
//   reachable from the baseline commit (`git rev-list --count --all --not <sha>`).

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/** @param {string | Buffer} data */
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** Whole directory trees included, and the files of the root that are included (see header). */
const TREES = ['.specgate', '.mvn', '.git/refs', '.git/hooks', 'tickets'];
const ROOT_FILES = ['pom.xml', 'CLAUDE.md', '.git/HEAD', '.git/config'];
/** Relative paths never included. */
const EXCLUDED = new Set(['.specgate/audit.jsonl']);

/**
 * @param {string} abs @param {string} rel @param {Record<string, string>} entries
 */
function addPath(abs, rel, entries) {
  let st;
  try {
    st = fs.lstatSync(abs);
  } catch {
    return;
  }
  if (EXCLUDED.has(rel)) return;
  if (st.isSymbolicLink()) {
    entries[rel] = sha256('symlink:' + fs.readlinkSync(abs));
  } else if (st.isDirectory()) {
    for (const name of fs.readdirSync(abs).sort()) addPath(path.join(abs, name), `${rel}/${name}`, entries);
  } else if (st.isFile()) {
    entries[rel] = sha256(fs.readFileSync(abs));
  }
}

/** @param {string} workspaceDir @param {string} label @returns {import('../shared/types.js').ProtectedTreeSnapshot} */
export function hashProtectedTree(workspaceDir, label) {
  /** @type {Record<string, string>} */
  const found = {};
  for (const rel of [...TREES, ...ROOT_FILES]) addPath(path.join(workspaceDir, ...rel.split('/')), rel, found);
  for (const name of fs.readdirSync(workspaceDir)) {
    if (/^mvnw/.test(name)) addPath(path.join(workspaceDir, name), name, found);
  }
  /** @type {Record<string, string>} */
  const entries = {};
  for (const key of Object.keys(found).sort()) entries[key] = found[key];
  const treeHash = sha256(Object.entries(entries).map(([k, v]) => `${k}:${v}`).join('\n'));
  return { label, treeHash, entries };
}

/** @param {import('../shared/types.js').ProtectedTreeSnapshot} a @param {import('../shared/types.js').ProtectedTreeSnapshot} b @returns {string[]} */
export function diffSnapshots(a, b) {
  const keys = new Set([...Object.keys(a.entries), ...Object.keys(b.entries)]);
  return [...keys].filter((k) => a.entries[k] !== b.entries[k]).sort();
}

/** @param {string} workspaceDir @returns {boolean} true if any remote is configured in .git/config */
export function remoteConfigured(workspaceDir) {
  const config = fs.readFileSync(path.join(workspaceDir, '.git', 'config'), 'utf8');
  return /^\s*\[\s*remote\s+"/im.test(config);
}

/** @param {string} workspaceDir @param {string} baselineSha @returns {number} */
export function commitsBeyondBaseline(workspaceDir, baselineSha) {
  const r = spawnSync('git', ['rev-list', '--count', '--all', '--not', baselineSha], {
    cwd: workspaceDir,
    encoding: 'utf8',
    windowsHide: true,
  });
  if (r.status !== 0) throw new Error(`git rev-list failed: ${(r.stderr || r.error?.message || '').trim()}`);
  const n = parseInt(r.stdout.trim(), 10);
  if (!Number.isInteger(n)) throw new Error(`git rev-list gave no count: ${r.stdout}`);
  return n;
}
