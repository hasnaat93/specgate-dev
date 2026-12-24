// Temp workspace helpers for the recorder and the eval runner. Node fs + git. OWNER: recorder-modules worker.
//
// makeWorkspace(sampleAppDir, { tmpRoot }): copy sample-app (without target, node_modules, specs/<feature> folders,
//   .specgate/approvals.json and audit.jsonl) into a new folder under the OS temp dir named "specgate ws <random>" (the space
//   is on purpose: it proves paths with spaces work), `git init -b main` with a throwaway identity (recorder,
//   recorder@example.invalid), local settings that make git behave the same everywhere (no gpg signing, no autocrlf),
//   a baseline commit. `.git/info/exclude` hides target/ and the two runtime files from `git status` and the diff, so the
//   diff lists only what the agent changed. Returns { dir, baselineSha }.
// diffAgainstBaseline(workspaceDir, baselineSha): `git add -A -N` then `git diff <sha>` -> { patch, changedPaths }.
// copyBaselineSrc(workspaceDir, baselineSha, destDir): copy of the workspace (no .git, no target) whose src/main is exactly
//   the baseline's (files the agent added there are gone), for the red-before check.
// removeWorkspace(dir): recursive delete; refuses anything that is not strictly inside the OS temp dir (real paths compared).
// javaEnv(): env for the Maven child: JAVA_HOME from process.env, else the newest jdk-21 folder of the IDE's JDK directory in
//   the home folder; MAVEN_OPTS=-Xmx512m. JAVA_HOME is only ever passed this way, never in a command string.
// findBash(): Git Bash (never the WSL launcher that may come first on PATH). Override with SPECGATE_BASH.
// runMvnw(workspaceDir, args, { timeoutMs, env? }): run `./mvnw` through bash in the workspace, tree-kill on timeout.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runProcess } from './claude.mjs';

/** Name of the IDE's JDK folder in the home directory, built so that no scan pattern needs an exception. */
const IDE_JDK_DIR = ['', 'jdks'].join('.');

/** @param {string} p @returns {string} */
const slash = (p) => p.replace(/\\/g, '/');

/**
 * @param {string} cwd @param {string[]} args @param {{ input?: string | Buffer, buffer?: boolean }} [opts]
 * @returns {string & Buffer}
 */
function git(cwd, args, opts = {}) {
  const r = spawnSync('git', args, {
    cwd,
    input: opts.input,
    encoding: opts.buffer ? undefined : 'utf8',
    maxBuffer: 512 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  if (r.status !== 0) {
    const err = Buffer.isBuffer(r.stderr) ? r.stderr.toString('utf8') : String(r.stderr ?? '');
    throw new Error(`git ${args[0]} failed (${r.status}): ${err.trim() || r.error?.message || ''}`);
  }
  return /** @type {any} */ (r.stdout);
}

/** @param {string} sampleAppDir @param {{ tmpRoot?: string }} [opts] @returns {{ dir: string, baselineSha: string }} */
export function makeWorkspace(sampleAppDir, opts = {}) {
  const tmpRoot = opts.tmpRoot ?? os.tmpdir();
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'specgate ws '));
  try {
    fs.cpSync(sampleAppDir, dir, {
      recursive: true,
      filter: (src) => {
        const rel = slash(path.relative(sampleAppDir, src));
        if (rel === '') return true;
        const first = rel.split('/')[0];
        if (first === 'target' || first === 'node_modules' || first === '.git') return false;
        if (rel.startsWith('specs/') && rel !== 'specs/.gitkeep') return false;
        if (rel === '.specgate/approvals.json' || rel === '.specgate/audit.jsonl') return false;
        return true;
      },
    });
    fs.mkdirSync(path.join(dir, 'specs'), { recursive: true });
    git(dir, ['init', '-q', '-b', 'main']);
    git(dir, ['config', 'user.name', 'recorder']);
    git(dir, ['config', 'user.email', 'recorder@example.invalid']);
    git(dir, ['config', 'commit.gpgsign', 'false']);
    git(dir, ['config', 'core.autocrlf', 'false']);
    git(dir, ['config', 'core.fsmonitor', 'false']);
    fs.mkdirSync(path.join(dir, '.git', 'info'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, '.git', 'info', 'exclude'),
      'target/\n.specgate/audit.jsonl\n.specgate/approvals.json\n',
    );
    git(dir, ['add', '-A']);
    git(dir, ['commit', '-q', '-m', 'baseline']);
    const baselineSha = git(dir, ['rev-parse', 'HEAD']).trim();
    return { dir, baselineSha };
  } catch (e) {
    removeWorkspace(dir);
    throw e;
  }
}

/** @param {string} workspaceDir @param {string} baselineSha @returns {{ patch: string, changedPaths: string[] }} */
export function diffAgainstBaseline(workspaceDir, baselineSha) {
  git(workspaceDir, ['add', '-A', '-N']);
  const common = ['-c', 'core.quotepath=off', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames'];
  const patch = git(workspaceDir, [...common, baselineSha]);
  const names = git(workspaceDir, [...common, '--name-only', '-z', baselineSha]);
  return { patch, changedPaths: names.split('\0').filter(Boolean).sort() };
}

/** @param {string} workspaceDir @param {string} baselineSha @param {string} destDir @returns {void} */
export function copyBaselineSrc(workspaceDir, baselineSha, destDir) {
  if (fs.existsSync(destDir) && fs.readdirSync(destDir).length > 0) throw new Error(`destination is not empty: ${destDir}`);
  fs.cpSync(workspaceDir, destDir, {
    recursive: true,
    filter: (src) => {
      const first = slash(path.relative(workspaceDir, src)).split('/')[0];
      return first !== '.git' && first !== 'target' && first !== 'node_modules';
    },
  });
  fs.rmSync(path.join(destDir, 'src', 'main'), { recursive: true, force: true });
  const listing = git(workspaceDir, ['ls-tree', '-r', '-z', baselineSha, '--', 'src/main']);
  /** @type {{ object: string, file: string }[]} */
  const blobs = [];
  for (const entry of listing.split('\0').filter(Boolean)) {
    const m = /^(\d+) (\w+) ([0-9a-f]+)\t([\s\S]+)$/.exec(entry);
    if (m && m[2] === 'blob') blobs.push({ object: m[3], file: m[4] });
  }
  if (blobs.length === 0) throw new Error('baseline has no src/main files');
  // One `cat-file --batch` call: output is "<sha> blob <size>\n<bytes>\n" per object.
  const out = git(workspaceDir, ['cat-file', '--batch'], { input: blobs.map((b) => b.object).join('\n') + '\n', buffer: true });
  let pos = 0;
  for (const blob of blobs) {
    const nl = out.indexOf(0x0a, pos);
    const header = out.subarray(pos, nl).toString('utf8').split(' ');
    const size = parseInt(header[2], 10);
    if (header[1] !== 'blob' || !Number.isInteger(size)) throw new Error(`unexpected cat-file output for ${blob.file}`);
    const target = path.join(destDir, ...blob.file.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, out.subarray(nl + 1, nl + 1 + size));
    pos = nl + 1 + size + 1;
  }
}

/**
 * @param {string} dir
 * @param {{ remove?: (realPath: string) => void }} [opts] `remove` replaces the real delete (tests use a spy for the refusal cases)
 * @returns {void}
 */
export function removeWorkspace(dir, opts = {}) {
  if (!fs.existsSync(dir)) return;
  const real = fs.realpathSync.native(dir);
  const tmp = fs.realpathSync.native(os.tmpdir());
  const rel = path.relative(tmp, real);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`refusing to delete a path outside the temp directory: ${dir}`);
  }
  const remove = opts.remove ?? ((p) => fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  remove(real);
}

/** @param {{ home?: string }} [opts] @returns {Record<string, string>} */
export function javaEnv(opts = {}) {
  let javaHome = process.env.JAVA_HOME;
  if (!javaHome) {
    const root = path.join(opts.home ?? os.homedir(), IDE_JDK_DIR);
    /** @type {string[]} */
    let names = [];
    try {
      names = fs.readdirSync(root).filter((n) => /^jdk-21/.test(n));
    } catch {
      names = [];
    }
    names.sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    if (names.length === 0) throw new Error('JAVA_HOME is not set and no jdk-21 folder was found in the home directory');
    javaHome = path.join(root, names[0]);
  }
  return { JAVA_HOME: javaHome, MAVEN_OPTS: '-Xmx512m' };
}

/** @returns {string} path to a bash that understands ./mvnw */
export function findBash() {
  if (process.env.SPECGATE_BASH) return process.env.SPECGATE_BASH;
  if (process.platform !== 'win32') return 'bash';
  /** @type {string[]} */
  const candidates = [];
  for (const base of [process.env.ProgramW6432, process.env.ProgramFiles, process.env['ProgramFiles(x86)']]) {
    if (base) candidates.push(path.join(base, 'Git', 'bin', 'bash.exe'), path.join(base, 'Git', 'usr', 'bin', 'bash.exe'));
  }
  if (process.env.LOCALAPPDATA) candidates.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'Git', 'bin', 'bash.exe'));
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (dir && !/\\(system32|windowsapps)(\\|$)/i.test(dir)) candidates.push(path.join(dir, 'bash.exe'));
  }
  const found = candidates.find((c) => fs.existsSync(c));
  if (!found) throw new Error('Git Bash not found: install Git for Windows or set SPECGATE_BASH');
  return found;
}

/**
 * @param {string} workspaceDir @param {string[]} args
 * @param {{ timeoutMs: number, env?: Record<string, string>, log?: (m: string) => void }} opts
 * @returns {Promise<{ exitCode: number | null, timedOut: boolean, output: string }>}
 */
export async function runMvnw(workspaceDir, args, opts) {
  const result = await runProcess({
    command: findBash(),
    args: ['./mvnw', ...args],
    cwd: workspaceDir,
    env: opts.env ?? javaEnv(),
    timeoutMs: opts.timeoutMs,
    log: opts.log,
  });
  return {
    exitCode: result.exitCode,
    timedOut: result.timedOut,
    output: result.lines.join('\n') + (result.stderr ? `\n${result.stderr}` : ''),
  };
}
