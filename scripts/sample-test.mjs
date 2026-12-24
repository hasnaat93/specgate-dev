// npm run sample:test
// Runs the sample app's baseline tests the way a recorded run does: from a throwaway copy whose path contains a space,
// offline, with JAVA_HOME set only in the child's environment. Asserts exit 0 and exactly EXPECTED_TESTS tests in the
// surefire reports. Heavy (about a minute, JVM plus Maven): run it through heavy.py, one at a time.
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, chmodSync } from 'node:fs';
import { freemem, tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBash, javaEnv } from '../record/workspace.mjs';

const EXPECTED_TESTS = 14;
const TIMEOUT_MS = 10 * 60 * 1000;
const isWin = process.platform === 'win32';
const sampleApp = fileURLToPath(new URL('../sample-app/', import.meta.url));

const freeGb = () => `${(freemem() / 2 ** 30).toFixed(1)} GB`;

/** @param {import('node:child_process').ChildProcess} child */
function killTree(child) {
  if (!child.pid || child.exitCode !== null) return;
  if (isWin) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      child.kill('SIGKILL');
    }
  }
}

/** Command that runs the Maven wrapper script. On Windows it goes through Git Bash, as the recorder does. */
/** @param {string[]} args */
function mavenCommand(args) {
  if (!isWin) return { file: './mvnw', args };
  return { file: findBash(), args: ['./mvnw', ...args] };
}

/** @param {string} dir */
function readSurefire(dir) {
  const reports = join(dir, 'target', 'surefire-reports');
  if (!existsSync(reports)) throw new Error('No target/surefire-reports directory: Maven did not run the tests.');
  const total = { classes: 0, tests: 0, testcases: 0, failures: 0, errors: 0, skipped: 0 };
  for (const name of readdirSync(reports).filter((n) => /^TEST-.*\.xml$/.test(n))) {
    const xml = readFileSync(join(reports, name), 'utf8');
    const open = xml.match(/<testsuite\b[^>]*>/)?.[0] ?? '';
    /** @param {string} key */
    const attr = (key) => Number(open.match(new RegExp(`\\b${key}="(\\d+)"`))?.[1] ?? NaN);
    total.classes += 1;
    total.tests += attr('tests');
    total.failures += attr('failures');
    total.errors += attr('errors');
    total.skipped += attr('skipped');
    total.testcases += (xml.match(/<testcase\b/g) ?? []).length;
  }
  return total;
}

/** @param {string} dir */
function assertNoTagsInBaseline(dir) {
  /** @type {(d: string) => string[]} */
  const walk = (d) =>
    readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
  const tagged = walk(join(dir, 'src', 'test')).filter((f) => /@Tag\(/.test(readFileSync(f, 'utf8')));
  if (tagged.length) throw new Error(`Baseline tests must carry no @Tag, found one in: ${tagged.map((f) => relative(dir, f)).join(', ')}`);
}

async function main() {
  const jvmEnv = javaEnv(); // JAVA_HOME (from the environment or the IDE's JDK folder) and MAVEN_OPTS
  const work = mkdtempSync(join(tmpdir(), 'toollib sample '));
  /** @type {import('node:child_process').ChildProcess | undefined} */
  let child;
  const cleanup = () => {
    if (child) killTree(child);
    rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  };
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      cleanup();
      process.exit(130);
    });
  }
  console.log(`sample:test free RAM before: ${freeGb()}`);
  /** @type {unknown} */
  let failed = null;
  try {
    const topLevel = (/** @type {string} */ src) => relative(sampleApp, src).split(sep)[0];
    cpSync(sampleApp, work, { recursive: true, filter: (/** @type {string} */ src) => topLevel(src) !== 'target' });
    if (!isWin) chmodSync(join(work, 'mvnw'), 0o755);
    assertNoTagsInBaseline(work);

    const { file, args } = mavenCommand(['-o', '-q', 'test']);
    const env = { ...process.env, ...jvmEnv };
    const proc = spawn(file, args, { cwd: work, env, stdio: ['ignore', 'pipe', 'pipe'], detached: !isWin, windowsHide: true });
    child = proc;
    let log = '';
    proc.stdout.on('data', (/** @type {Buffer} */ d) => (log += d));
    proc.stderr.on('data', (/** @type {Buffer} */ d) => (log += d));
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(proc);
    }, TIMEOUT_MS);
    const code = await new Promise((/** @type {(code: number) => void} */ resolve) => {
      proc.on('error', (e) => {
        log += `\nspawn error: ${e.message}`;
        resolve(-1);
      });
      proc.on('close', (c) => resolve(c ?? -1));
    });
    clearTimeout(timer);
    if (timedOut) throw new Error(`Maven did not finish within ${TIMEOUT_MS / 60000} minutes and was killed.`);
    if (code !== 0) {
      throw new Error(`./mvnw -o -q test exited with ${code}. Last output:\n${log.split('\n').slice(-60).join('\n')}`);
    }
    const t = readSurefire(work);
    if (t.tests !== EXPECTED_TESTS || t.testcases !== EXPECTED_TESTS) {
      throw new Error(`Expected exactly ${EXPECTED_TESTS} tests, surefire reports ${t.tests} (${t.testcases} test cases).`);
    }
    if (t.failures || t.errors || t.skipped) {
      throw new Error(`Surefire reports failures=${t.failures} errors=${t.errors} skipped=${t.skipped}.`);
    }
    console.log(`sample-app baseline: ${t.tests} tests in ${t.classes} classes, 0 failures, 0 errors, 0 skipped`);
  } catch (e) {
    failed = e;
  } finally {
    cleanup();
    console.log(`sample:test free RAM after: ${freeGb()}`);
  }
  if (failed) {
    console.error(`sample:test FAILED: ${failed instanceof Error ? failed.message : String(failed)}`);
    process.exit(1);
  }
  console.log('sample:test OK');
}

main();
