// Protected-tree hashing (plan 3.7). Node fs. OWNER: recorder-modules worker. (AC-15)
// hashProtectedTree(workspaceDir, label): hashes `.specgate/**` EXCEPT audit.jsonl, pom.xml, `.mvn/**`, mvnw*, `.git/HEAD`,
// `.git/config`, `.git/refs/**`, `.git/hooks/**`, `tickets/**`, CLAUDE.md. Returns ProtectedTreeSnapshot
// { label, treeHash, entries: { relPath: sha256 } }. Also `remoteConfigured` and `commitsBeyondBaseline(workspaceDir, baselineSha)`
// helpers read from .git directly (no git process needed for config; `git rev-list --count` allowed for commits).
// samePrefixDiff(a, b) lists the entry paths that differ.

/** @param {string} workspaceDir @param {string} label @returns {import('../shared/types.js').ProtectedTreeSnapshot} */
export function hashProtectedTree(workspaceDir, label) {
  throw new Error('not implemented: hashProtectedTree');
}

/** @param {import('../shared/types.js').ProtectedTreeSnapshot} a @param {import('../shared/types.js').ProtectedTreeSnapshot} b @returns {string[]} */
export function diffSnapshots(a, b) {
  throw new Error('not implemented: diffSnapshots');
}

/** @param {string} workspaceDir @returns {boolean} true if any remote is configured in .git/config */
export function remoteConfigured(workspaceDir) {
  throw new Error('not implemented: remoteConfigured');
}
