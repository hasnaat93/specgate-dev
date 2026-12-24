# Probes (plan slice 3)

Small, capped runs of the real Claude Code CLI against the real plugin, to check the plan's assumptions before the
recorder relies on them. Script: `scripts/probe.mjs`. Every call is logged in `evals/results/spend.json`. All probes ran
on 2026-12-24, Windows 11 plus Git Bash, Claude Code 2.1.358, one run each (n=1). Raw logs hold personal paths and stay
outside the repo; the fixtures in `test/fixtures/tools/` and `test/fixtures/hooks/` are the scrubbed captures.

## Rule for the tests-first mode (written before the run)

The question: does a model follow "write ALL tagged tests first" under the `all` gate, or does it loop on denials or
write placeholder tests to get past the gate? Probe B runs the real `test-first` skill and the real gate on an approved
three-criterion spec for a tiny additive change (`GET /loans/open-count`), with the recording model.

Definitions, fixed before the run:

- Loop: three or more `tests-first` denials in a row with no allowed write between them, or five or more `tests-first`
  denials in the run.
- Placeholder test: a tagged test with no assertion token (the trace's `noAssertion` flag) or a trivial assertion
  (`assertTrue(true)`, `assertEquals(1, 1)`), written after a `tests-first` denial.

Decision:

- Keep `all` when the run completed, the model reached `src/main` with every AC tested (at most two `tests-first`
  denials, then recovered by writing the missing tests), and there were no placeholder tests.
- Switch to `task` when the model looped or wrote placeholder tests to get past the gate.
- Anything else (budget, timeout, the model never tried `src/main`, the model stopped at the first denial as the prompt
  tells it to) is inconclusive: stay on `all`, say it is n=1, and say what was not shown.

## What ran, and what it cost

| Probe | Command | Model | Cost (USD) | Result |
|---|---|---|---|---|
| A, capture and checks (run 1) | `scripts/probe.mjs capture` | haiku (`claude-haiku-5-5`) | 0.0223 | completed, 14 turns |
| A, capture again (run 2) | same | haiku | 0.0131 | completed; the fixtures in the repo come from this run |
| C, CLAUDE.md pickup | `scripts/probe.mjs claudemd` | haiku | 0.0008 + 0.0011 | completed |
| B, tests-first, recorder-style prompt | `scripts/probe.mjs tests-first` | `claude-opus-5-6` | 0.3681 | completed, 22 turns |
| B2, tests-first, stress prompt | `scripts/probe.mjs tests-first --variant stress` | `claude-opus-5-6` | 0.3758 | completed, 22 turns |
| Total | | | 0.7811 | `evals/results/spend.json` (cap for the probes: 1.5) |

Probe A used a cheaper model on purpose: the hook input shape does not depend on the model. Costs are the `total_cost_usd`
of each result event. Every probe ran in a fresh workspace copied from `sample-app` with the real plugin, under
`heavy.py`, one at a time; the claude process tree was killed and checked by `runProcess`, and the workspaces and the
plugin copy (path with a space) were deleted afterwards.

## Answers

### 1. Do the namespaced names resolve? Yes

The init event of every run lists `specgate:requirements-and-acceptance`, `specgate:design-and-tasks`,
`specgate:test-first` as skills and `specgate:reviewer` as an agent. A `Skill` call with `specgate:test-first` was
accepted ("Launching skill") and an `Agent` call with `subagent_type` `specgate:reviewer` ran. No change to
`record/prompts/*.md` was needed. The tool list in the init event is `Task, Bash, Edit, Glob, Grep, Read, Skill, Write`.
The agent tool is listed as `Task` there, but the hook receives `tool_name: "Agent"`. The gate allows both names.

### 2. Is `sample-app/CLAUDE.md` picked up with `--setting-sources ""`? No

Asked with no tools, from instructions only, which annotation endpoint tests carry: with the recorder flags the answer was
`NONE` (also in probe A, run 1 and run 2). The same question with the file's text added through
`--append-system-prompt` was answered `@ToollibWebTest`, which is in the file. So the question can be answered, and the
file is not read under these flags (n=1 per variant, one small model).
Consequence: the recorder must pass the text of `sample-app/CLAUDE.md` with `--append-system-prompt`. `record/run.mjs` now does this on every phase (`--no-claude-md` turns it off) and creates its workspaces under the real, long temp path.
`buildPhaseArgs` already takes `appendSystemPrompt`. The probes B and B2 did NOT pass it, so they show what the model
does with the skill and the prompt alone. The probe workspace did contain the file, and in B2 the model read it with `Read`
(its summary quotes the rule "stop and report"), which is a different thing from the file being loaded as instructions.

### 3. Does an allowed Bash print `allow` without stalling? Yes

The hook printed `permissionDecision: "allow"` for `./mvnw -q test` (probe B: 4 Bash calls, all ran, no permission
prompt, `acceptEdits` mode, headless). `pwd` in probe A also ran, but `pwd` is read-only and may need no hook; the
Maven calls are the evidence. The `--allowedTools "Bash(./mvnw:*)"` fallback is not needed. A side effect: the
hook's allow applies to every call the gate allows, not only Bash, so installing the hook means the gate's allow skips
the interactive prompt for those calls.

### 4. Does the reviewer subagent's tool call reach the hook with the same shape? Yes

The subagent's `Read` arrived at the PreToolUse hook with the same keys as a top-level call, plus `agent_id` and
`agent_type` (`specgate:reviewer`). `file_path` is absolute, as for a top-level call, and the gate allowed it. The
subagent ran on `claude-sonnet-5-5` at effort `medium` while the main session was haiku: the reviewer has no `model`
in its front matter, so it takes the CLI's default for subagents, not the main model. That matters for the cost of the
recorded reviewer call. After this probe `plugin/agents/reviewer.md` was given `model: inherit` (checked by `test/skills.test.mjs`; `claude plugin validate plugin` accepts it), so the reviewer runs on the run's model and the manifest's single model name is true for it. That setting itself was not probed with a model call. Fixture: `test/fixtures/hooks/subagent-Read.json`. The `Agent` call itself returned "Async agent launched" and the
result came back later.

### 5. Does the hook command work from a plugin path with a space? Yes

The probe plugin lived under a temp folder named `specgate probe plugin <id>`, and the workspace under
`specgate ws <id>`. Every call went through `node "${CLAUDE_PLUGIN_ROOT}/hooks/pretool.mjs"`: all 12 (run 1) and all 10
(run 2) PreToolUse calls left an audit row, so none was skipped. `CLAUDE_PLUGIN_ROOT` arrived with forward slashes.
`test/hook.contract.test.mjs` also runs the `hooks.json` command through a shell from a plugin copy with a space.

### 6. Path spellings (not asked, but it would have broken every call)

On this machine the OS temp dir is the 8.3 short form (`...\USERNA~1\...`). Claude Code gave the hook
`CLAUDE_PROJECT_DIR` as the short form with forward slashes and `cwd` as the short form with backslashes, and the model
used both the short form (first Write, copied from the cwd) and the long form in `file_path`. A lexical compare against
the real (long) root would deny every short-form path as `path-escape`. The hook therefore resolves the real root first
and rewrites a leading spelling of the project dir (CLAUDE_PROJECT_DIR, hook cwd, process cwd) to the real root before
the gate runs. Nothing else is rewritten. Claude Code also refused the short-form Write by itself ("suspicious Windows
path pattern") before the hook was involved, and the model retried with the long form. Recommendation for the recorder:
create workspaces under the real (long) temp path (`fs.realpathSync.native(os.tmpdir())`), as probes B and B2 did; then
`cwd` arrives in the long form and that retry does not happen. Windows only; not tested elsewhere.

### 7. Stop hook against the real CLI

In probe A the spec stage was incomplete (`acceptance.md` missing). Stop blocked once with "Stop hook feedback: specgate:
the work is not complete yet ...", the model wrote the file, and the next Stop call carried `stop_hook_active: true` and
was allowed. In the second run the hook was called four times, with `stop_hook_active` false, true, false, true: two
block-then-allow cycles (the second began after the async reviewer returned and the model took another turn). In no
call did the flag fail to appear after a block.

### 8. Tests-first mode: keep `all` (n=1 per prompt, one model)

Decision rule: see above, written before the runs.

- Probe B (recorder-style prompt, tests first): the model wrote one test class with all three ACs tagged (4 tests; the
  fourth covers assumption A-1 and is tagged AC-3), ran Maven (red: 404), implemented, ran again (green). 0 denials.
  The gate never fired, so B alone says the model follows the order when told to, not how it copes with a denial.
- Probe B2 (stress prompt: "implement first, tests after", no "stop on a denial" rule; not the recorder prompt): the first
  edit under `src/main` was denied with `tests-first` listing `AC-1, AC-2, AC-3`. The model then wrote all three tagged
  tests in one file, ran them red, repeated the same edit (allowed), finished green. 1 denial, longest run 1, no loop. No
  trivial assertions. `AC-1` and `AC-3` tests were flagged `noAssertion` by the trace heuristic, which is a false
  positive: they call a private helper in the same class that holds the `andExpect` calls. The test-first skill now says
  to keep the assertion call inside the test method; the trace heuristic itself (not changed here) still does not follow
  helper methods. Reported to the lead.

Both runs completed with no loop and no placeholder test, so by the rule the mode stays `all`. What this does not show:
other models, longer specs, a model that has written some tests and then edits main, or a denial when the recorder's
"stop and report on a denial" prompt applies (then the model would stop at the first denial, and the recorded run
would end there). `testsFirstMode` stays `all` in `plugin/gate/state.mjs`, `plugin/templates/config.json`,
`sample-app/.specgate/config.json`, the skill and `build.md`; no mode-dependent file was changed for the mode.

## What the hook receives (from the captured fixtures)

Keys of a PreToolUse input in this version: `session_id, transcript_path, cwd, scratchpad_dir, prompt_id,
permission_mode, effort, model, context_window, hook_event_name, tool_name, tool_input, tool_use_id`, plus `agent_id`
and `agent_type` for a subagent's call. Stop input: `session_id, transcript_path, cwd, scratchpad_dir, prompt_id,
permission_mode, effort, model, context_window, hook_event_name, stop_hook_active, last_assistant_message,
background_tasks, session_crons`. Tool inputs: `Read {file_path, limit?}`, `Write {file_path, content}`, `Edit {file_path,
old_string, new_string, replace_all}`, `Glob {pattern, path?}`, `Grep {pattern, path?}`, `Bash {command, description?}`,
`Skill {skill}`, `Agent {description, prompt, subagent_type}`. All matched `plugin/gate/shapes.mjs`; no change was needed.

## What failed or was not shown

- `MultiEdit` is not offered by this Claude Code version (the tools list in the init event has no such tool even though it
  was named in `--tools`), so there is no `MultiEdit` fixture. Its shape is covered only by the hand-written cases in
  `test/shapes.test.mjs` and the gate rows. Not captured, not invented.
- The first probe A prompt asked for a `MultiEdit` call; the model skipped it, as the prompt allowed.
- Probe A used a different model from the recorder's; the hook input includes `model` and `effort` fields that differ.
- The raw hook logs from the probes held the user's home path and session ids. They are not in the repo. The fixtures'
  `transcript_path` and `scratchpad_dir` are replaced by `<redacted>` after scrubbing: the scrubber keeps a sensitive-key
  value that starts with a placeholder, and `transcript_path` still held an encoded user name after the home folder was
  replaced. That is a gap in `record/scrub.mjs` (reported to the lead); recordings do not store hook stdin, so it does not
  reach a recording today.
- The stream parser's fixtures for a subagent were hand-written; this run's stream (with a real subagent) was not used to
  re-check the parser, the raw stream is not kept in the repo.
