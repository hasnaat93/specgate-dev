// Scrubber. PURE except for reading what the caller passes in. OWNER: recorder-modules worker. (AC-16)
// SCRUB_VERSION is stored in the manifest. createScrubber({ homeDirs, userNames, tempDirs, extraPatterns }) returns
//   { text(s): string, value(obj): obj (deep), counts: { total, insideToolInputs }, inToolInput(fn) }.
// FIRST (before any temp-dir rule): the workspace dir (both slash styles, 8.3 form) -> "/work/toollib", so stored gate
// actions and the stored gateConfig.root agree and the viewer can re-run the gate (AC-20a). createScrubber takes `workspaceDirs`.
// Replaces ONLY: home-directory paths (both slash styles, 8.3 forms), the Windows user name when part of a path,
// temp-dir prefixes (-> <tmp>), JDK paths (.jdks, JAVA_HOME values), UUID-shaped session and transcript ids,
// `transcript_path`/`session_id`/`cwd` values, non-public emails, token patterns (sk-ant, ghp_, bearer), and the Spring
// "started by <user> in <path>" line. It never rewrites model sentences otherwise. Counts every replacement and the
// number inside tool inputs. Public email hasnaat93@gmail.com and the owner's name "Hasnat Ahmed" are NOT replaced.
// The patterns live in test/scrub.patterns.mjs so the scan test and the scrubber agree (that file is excluded from the scan).

export const SCRUB_VERSION = '1';

/** @param {{ workspaceDirs?: string[], homeDirs: string[], userNames: string[], tempDirs: string[], extraPatterns?: RegExp[] }} opts */
export function createScrubber(opts) {
  throw new Error('not implemented: createScrubber');
}
