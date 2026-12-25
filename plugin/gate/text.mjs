// Small text helpers that run in the hook and in the browser. They are written as loops on purpose: a regex such as
// /[ \t]+$/ is quadratic on a long run of spaces that does not end the line, and a spec file is written by the agent.

/** @param {string} line @returns {string} the line without trailing spaces, tabs and carriage returns, in linear time */
export function trimBlankEnd(line) {
  let end = line.length;
  while (end > 0) {
    const c = line.charCodeAt(end - 1);
    if (c !== 32 && c !== 9 && c !== 13) break;
    end--;
  }
  return end === line.length ? line : line.slice(0, end);
}

/** Longest line the spec and acceptance parsers read; a longer line is reported as malformed. */
export const MAX_LINE_CHARS = 2000;
