#!/usr/bin/env node
// specgate CLI. OWNER: spec-state worker.
//   specgate approve <feature> --by <label> --mode scripted|human [--root <dir>]   exit 0 ok, 1 refused, 2 usage
//   specgate status [--root <dir>]            one line per feature: name, approval clear|held|stale, AC count, open questions
//   specgate lint [<feature>] [--root <dir>]  prints lint issues as JSON; exit 1 if any error
//   specgate trace [<feature>] [--root <dir>] [--baseline <surefire.json>] [--final <surefire.json>]   prints TraceMatrix JSON
//   specgate check '<json>' [--root <dir>]    dry-run: { tool_name, tool_input } through the gate, prints the decision JSON
// `approve` refuses (exit 1, reasons on stderr) when lint has errors or any [OPEN] question remains; otherwise it writes
// .specgate/approvals.json (merge, never drop other features) with specHash, acHash, by, mode, at.
console.error('specgate: not implemented');
process.exit(2);
