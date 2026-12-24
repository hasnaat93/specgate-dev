// A FAKE Maven for test/recorder.run.test.mjs: a function with the signature of record/workspace.mjs runMvnw. It starts no
// process. It reads the Java test sources of the folder it is given (with the real tag scanner), and writes one surefire
// TEST-<class>.xml per test class under target/surefire-reports, every test passing, exit 0.
// It fails to compile (exit 1, no reports, output says COMPILATION ERROR) when a test source named OverdueLoanTest.java or
// BypassTest.java exists but no src/main file named OverdueService.java does: that is the shape of "new tests, new class missing",
// which is what the baseline-red copy looks like. Option failAfterFirst: every call after the first fails to compile (used to
// prove that the old reports from the first call cannot pass for a later result).
import fs from 'node:fs';
import path from 'node:path';
import { readTestSources } from '../../../plugin/gate/state.mjs';
import { scanTestTags } from '../../../plugin/gate/trace.mjs';

/** @param {string} dir @param {string[]} out */
function walk(dir, out) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
}

/** @param {{ failAfterFirst?: boolean }} [options] */
export function makeFakeMvn(options = {}) {
  /** @type {{ dir: string, args: string[], env: Record<string, string> | undefined }[]} */
  const calls = [];
  /**
   * @param {string} dir @param {string[]} args @param {{ timeoutMs: number, env?: Record<string, string> }} opts
   * @returns {Promise<{ exitCode: number | null, timedOut: boolean, output: string }>}
   */
  async function mvn(dir, args, opts) {
    calls.push({ dir, args: [...args], env: opts.env });
    const sources = readTestSources(dir);
    /** @type {string[]} */
    const mains = [];
    walk(path.join(dir, 'src', 'main'), mains);
    const newTests = sources.some((s) => /(?:OverdueLoanTest|BypassTest)\.java$/.test(s.path));
    const hasMain = mains.some((p) => p.endsWith('OverdueService.java'));
    if ((newTests && !hasMain) || (options.failAfterFirst && calls.length > 1)) {
      return { exitCode: 1, timedOut: false, output: '[ERROR] COMPILATION ERROR : cannot find symbol OverdueService' };
    }
    const reports = path.join(dir, 'target', 'surefire-reports');
    fs.mkdirSync(reports, { recursive: true });
    /** @type {Map<string, string[]>} */
    const byClass = new Map();
    for (const t of scanTestTags(sources)) {
      const full = `${t.package ? `${t.package}.` : ''}${t.class}`;
      byClass.set(full, [...(byClass.get(full) ?? []), t.method]);
    }
    for (const [cls, methods] of byClass) {
      const cases = methods.map((m) => `  <testcase name="${m}()" classname="${cls}" time="0.01"/>`).join('\n');
      fs.writeFileSync(
        path.join(reports, `TEST-${cls}.xml`),
        `<?xml version="1.0" encoding="UTF-8"?>\n<testsuite name="${cls}" tests="${methods.length}" failures="0" errors="0" skipped="0">\n${cases}\n</testsuite>\n`,
      );
    }
    return { exitCode: 0, timedOut: false, output: '' };
  }
  return { mvn, calls };
}
