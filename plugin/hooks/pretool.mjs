// PreToolUse hook. OWNER: hooks worker. Plain Node, no build step.
// Contract (plan 3.5, AC-8): read stdin (cap maxInputBytes), build config and state from CLAUDE_PROJECT_DIR or the hook
// `cwd` (state.mjs), run evaluateToolCall with a realpath callback, append an AuditRow to .specgate/audit.jsonl, print
//   { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow'|'deny', permissionDecisionReason } }
// and exit 0. EVERYTHING is wrapped in try/catch: any failure prints a deny (a crashing hook fails open otherwise).
// Allowed Bash prints permissionDecision 'allow' so headless runs do not stall on a prompt.
process.stdout.write(JSON.stringify({
  hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'specgate: hook not implemented' },
}));
