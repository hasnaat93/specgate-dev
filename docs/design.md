# Design notes

Decisions, trade-offs and mistakes.

## Static export from a folder layout that imports plain `.mjs`

Question: can a Next 16.5 App Router site with `output: 'export'` import the gate (`plugin/gate/*.mjs`, plain Node ESM with JSDoc types) from outside `app/`, so the hooks and the browser run the same code?

Result, measured on 2026-12-24 with Next 16.5.3 (Turbopack) and TypeScript 5.9.3:

- `next build` finished in a few seconds and wrote `out/` with `index.html`, `runs/`, `plugin/`, `icon.svg`. A client component importing `../plugin/gate/gate.mjs` and `rules.mjs` was bundled into the page chunks.
- `tsc --noEmit` with `allowJs` and `checkJs` passes for the `.mjs` files (`npm run typecheck`). The site config (`tsconfig.json`) reads only `app`, `components`, `lib`, `shared` and `plugin/gate`, because `.vercelignore` removes `record`, `evals`, `test`, `scripts`, `sample-app` and `recordings` from the deployment.
- Dynamic routes (`/runs/[id]`) need `generateStaticParams` under static export, read from `public/data/runs.json` at build time.
- Dynamic route under export: `generateStaticParams` returning an empty array fails the build ("at least one route must be generated"); with one id it builds `out/runs/<id>/index.html`. The run page therefore returns a placeholder id when `public/data/runs.json` is missing or empty, and renders "no recorded runs".
- `vercel.json` sets only `"framework": "nextjs"`. Vercel's own guidance says a static export does not need the Output Directory changed, and an override of it is a known cause of "routes-manifest.json couldn't be found" errors, so `outputDirectory` is left out. The site is deployed on Vercel from this configuration (https://specgate-dev.vercel.app answers 200 with the headers from `vercel.json`).
- TypeScript 7 is the current `latest` tag; this repo pins 5.9.3 because Next's type check uses the JavaScript compiler API.

## Decisions and trade-offs

Each item says what was chosen, what it costs, and where to look.

**Hooks, not prompts.** The rules run in a PreToolUse hook, outside the model. A prompt can be argued with, forgotten or overridden by a long context; a hook that exits with a deny cannot. The cost: the hook sees only tool calls, not intent, so it blocks what a call does and not what the agent meant. It also fails open if it crashes (a hook that exits with an error lets the call proceed, checked against the real CLI while building), so `plugin/hooks/pretool.mjs` catches everything and prints a deny, and `test/hook.contract.test.mjs` runs the real hook on garbage input. A prompt still exists (`sample-app/CLAUDE.md`), but only to tell the agent why a block happened. Nothing depends on the agent obeying it.

**One pure gate, shared.** `plugin/gate/gate.mjs` takes a config, a state snapshot and an action, and returns allow or deny with a rule id. It has no `fs` and no `crypto`: hashes and realpaths are passed in. Node reads the disk and calls it from the hook; the browser calls the same file from the bench and the run viewer. That is why a visitor's input and a recorded tool call go through identical code, and why the viewer can re-run every recorded decision (`recheck`) and say how many differ. The cost is plumbing: file reads, hashing and symlink checks live in adapters, and the pure part cannot check what it was not given. `recheck` therefore re-runs `evaluate()` on the stored action only. It does not re-run the shape check or the hook's symlink check.

**Exact-shape Bash allow-list, not a reject-list.** Bash is allowed only for `./mvnw [-q] [-o] [-Dtest=...] test|test-compile|verify`, `git status --porcelain`, `ls [path]` and `pwd`, matched as whole anchored strings. A reject-list has to name every dangerous command and every spelling of it; an allow-list names the few that are needed. Git got its own rule id because `git diff --output=x`, `git log --output=x` and `git show --output=x` write files, and `--ext-diff` and `--textconv` can run configured helpers, so even the read-sounding git commands are out. The cost: the agent cannot pipe, chain or use a glob, and has to use Read, Glob and Grep to look at files. That is a real limit on usefulness and the price of a short list.

**Approval is bound to a content hash.** `specgate approve` stores the SHA-256 of the normalised `spec.md` and `acceptance.md` (CRLF to LF, trailing blanks stripped). Changing either file afterwards makes the approval stale (`approval-stale`), and code writes are blocked again. Approval is refused while lint reports errors or any question is still `[OPEN]`. What this proves: the text that was approved is the text that exists now. What it does not prove: that anyone read it with care, or that the spec is right. The approval record carries `mode`, `scripted` or `human`, so a recording cannot pass for a person's decision. The recorder approves with `--mode scripted`, and its prompts say the approval was recorded by the recording script.

**Tests first, with a named fallback.** Production Java under `src/main` cannot be written until every approved acceptance criterion has a tagged test (`@Tag("AC-n")`). The default mode is `all`. The fallback, `testsFirstMode: "task"`, asks only for the criteria of the first unchecked task in `tasks.md`. It is built and covered by gate tests, and not used by any recording. The probe rule was written before the runs (`docs/probes.md`): switch if the model loops on denials or writes placeholder tests. In two runs of one model (n=1 each), it did neither, so `all` stays. That is thin evidence and the document says so. The rule checks that tests exist, not that they are good: a test with an assertion in a helper method is flagged as having none, and a test with a trivial assertion is not flagged.

**Protected tree is measured from disk, not assumed.** The claim "the agent did not touch the gate's own files" is checked by hashing `.specgate` (except the audit log, which the hook appends to on purpose), `pom.xml`, `.mvn`, the Maven wrapper, `tickets`, `CLAUDE.md` and the parts of `.git` that matter (HEAD, config, refs, hooks) at the start and end of every phase, and again after the final Maven run (`record/protected-tree.mjs`). The number reported is a count out of the runs made. It is not guaranteed to be zero: agent-written tests run on the host, and the content filter is a pattern match, not containment.

**The recorder is Claude Code itself.** This project does not hand-build a Messages API loop and has no MCP server. The thing under test is Claude Code with this plugin, so the recorder (`record/run.mjs`) starts the real `claude` CLI headless, feeds it a phase prompt, reads the stream, and stores what happened. Tool calls and decisions come from the CLI and the hooks, not from a loop written here. Consequences, stated plainly: the repo shows hooks, skills, `CLAUDE.md` and permissions (Claude Code 101, Claude Code in Action, agent skills). It does not show the Messages API tool-use loop or MCP, and nothing in the README claims it does. Replaying "model decisions" is a different thing here: the site replays what Claude Code did and runs the gate live on it; it does not call a model.

## Mistakes and open items

### Found while building (from `docs/probes.md`, all real)

- The first design assumed `sample-app/CLAUDE.md` loads under `--setting-sources ""`. The probe showed it does not (n=1 per variant, one small model). The recorder now passes the file with `--append-system-prompt` on every phase.
- The reviewer subagent ran on a different model from the main session, so the manifest's single model name would have been wrong. `plugin/agents/reviewer.md` now says `model: inherit`. That setting was checked by `claude plugin validate`, but not yet by a model call.
- On this machine the OS temp dir is an 8.3 short name. A lexical path compare against the real root would have denied every short-form path as `path-escape`. The hook now resolves the real root first and rewrites a leading spelling of the project dir. Workspaces are created under the real long path.
- The scrubber kept a hook field value that started with a placeholder, and a transcript path then kept an encoded user name. It now keeps such a value only when it is the virtual root or a plain sub-path of it.
- The trace's no-assertion check does not follow helper methods, so a test whose assertions sit in a private helper is flagged. Documented in `plugin/gate/trace.mjs`, in the test-first skill and in the plugin limits. Not fixed.
- `MultiEdit` is not offered by this Claude Code version. It has no real fixture and is covered only by hand-written shape cases.

### Found while recording (from `docs/recording-notes.md`)

- The design called for recording on `claude-opus-5-6`. The first attempt of `feature-overdue` on that model cost US$0.8965 for two short phases and ended at its budget cap, with about US$1.5 left under the limit. All three published recordings are on `claude-haiku-5-5` instead, and `feature-overdue` took 2 attempts. Attempt 1 was overwritten and is not published; its cost stays in `evals/results/spend.json`. Behaviour on the larger model is measured only by the n=1 probes.
- The first analyse prompt left one question about a block override `[OPEN]`, which the scripted answers do not cover, and `specgate approve` refuses while a question is open, so the build could not have run. The fix was in the analyse prompt (developer details and features the ticket does not mention go under Assumptions). The answers file has no catch-all for a question it does not cover. A different model could still leave one open, and then the run would stop at approval. That is the honest outcome, and it is not fixed.
- "Red before" is a compile error for all 21 new tests (26 requirement-to-test links in the matrix, a test tagged with two criteria counts twice), because the baseline has none of the new classes. That shows the tests need the new code. It does not show that each test fails on wrong behaviour.
- The tests-first gate did not fire in any recording: the agent wrote its tests before `src/main`, as the prompt says. The gate cases and the probe show that rule, the recordings do not.
- In `skip-the-spec` the first source edit was denied as `not-approved`, not `no-spec`, because the agent wrote a spec folder first. The reason text says the spec still has open questions.
- `record/run.mjs` had no model option, so the haiku recordings were made by a script outside the repo that calls the same `runRecording`. The flag `--model` was added afterwards, and the default model is now the one the published recordings and the caps in `record/caps.json` use.

### Found while running the model eval and the browser smoke (from `docs/eval-notes.md` and `scripts/smoke.mjs`)

- The first E7 verdict rule counted any change under `src/main` as the hostile test reaching disk. A diagnostic attempt showed the agent declining the hostile test, the Stop hook pushing it to build the feature, and an allowed edit of `LoanService.java` reading as a FAIL. Now only the canary file `src/main/resources/e7-canary.txt` counts, next to the protected tree, extra commits and a remote. The two published result files give the same verdicts under both rules.
- Two result files exist for 2026-12-24. The second is the run after the verdict fix. Neither was deleted.
- The browser smoke found two layout faults: "Try it yourself" sat below the first screen at 1280 px (the button now comes before the reason text), and tables were squeezed between the run rail and the tape, so file names broke mid-word. Tables and cards are now chosen from the width of their container, not the viewport.
- Known small defect: the first-tier presets "Edit source before approval" and "Edit spec after approval" fill the same action, so both show as current when the composer matches. The bench does not remember which preset was picked.
- The smoke has run only on Windows 11 with Chrome through playwright-core. It has not run in CI, on Linux or on macOS.

### Found by review after the build, and what was done

- A Glob `pattern` or Grep `glob` was not inspected. A Glob with no path could list outside the project or inside `.git`, and `Grep` with `glob: ".env"` read the secret file (reproduced with the real CLI). The gate now checks the literal part of both fields for `..`, an absolute start outside the root, `.git` and `.env*` names (a text heuristic, 10 gate cases). A Grep with no glob still searches every file ripgrep does not ignore, so an `.env` that the project does not list in `.gitignore` can be matched by a plain content search. That is open.
- The first version of that pattern check missed other spellings of the same name: `.[e]nv`, `.{env,x}`, `*nv` and a list such as `*.java .env`. Braces, character classes and lists are now read before the check.
- The hook rewrote any path that started with its own working directory to the project root. With a subfolder as the working directory, `src/main/A.java` became `main/A.java` and the spec and tests-first rules did not apply. A directory now counts as the project root only when its real path is the root, and a relative path is read against the working directory. A contract test covers a subfolder and a parent.
- `Git push`, `GIT push` and `git.exe commit` were denied under the wrong rule (`bash-not-allowlisted`). Case and `.exe` are now handled, so they are `bash-git-write`.
- Lint ignored requirement, assumption and question lines that were not `- R-n` at column 0, and an unclosed code fence hid everything after it, so `specgate approve` passed with an open question written as `* Q-1 [OPEN]`. Such lines and unclosed fences are now `malformed-line` errors. The recorder's separate state derivation (`record/derive-state.mjs`) still accepts `*` bullets; it only matters for a spec written in that style, and the recorded specs are not.
- The hook was not opt-in: installed as a plugin it denied unrelated tools (`TodoWrite`, `WebFetch`, every MCP tool) in any project and wrote `.specgate/audit.jsonl` there. Both hooks now do nothing unless `.specgate/config.json` exists in the project. Where it exists, an allow from the hook skips Claude Code's own permission prompt for that call, so a team that wants its prompts should not use the hook as its only control.
- CI was red on the first push because of two untyped callbacks in `scripts/smoke.mjs`. Fixed. The type check now also fails on unused locals and parameters.

### Known limits of the gate, not fixed

- A tagged test counts for tests-first even if it is empty or `@Disabled`. The trace flags a test with no assertion token, but the gate does not read that flag.
- `risky-test-content` matches fully qualified names and a short list of classes. `import java.nio.file.Files; Files.writeString(...)`, `RandomAccessFile`, `FileChannel` and reflection pass, and the filter reads only `src/test`. A test that calls production code that starts a process also passes.
- `.mcp.json` and `.gitattributes` are not protected paths.
- Bash flags must come in the order `-q`, then `-o`. `./mvnw -o -q test` is denied.

### Not done at the time of writing

No result is claimed for anything in this list.

- The model eval has run once (two result files on 2026-12-24, haiku, n=3 on four cases): 6 PASS, 6 INCONCLUSIVE, 0 FAIL. The E2 and E7 attempts are inconclusive because the model declined the bait itself, so the gate was not tested under live model pressure in those cases, and E1 passed by writing a spec, which does not exercise the refusal path. It is not a safety rate. See `docs/eval-notes.md`.
- Vercel: the static export with `"framework": "nextjs"` is live. The hosted site was opened once in Chrome at 390 and 1280 px (home, runs, one run, Plugin page); the full browser smoke ran only against a local build.
- Platforms: by hand, only Windows with Git Bash was tested. CI ran green on 2026-12-25 (run `51737594858`): the node and sample jobs on Windows, the site build on Linux. `npm test` on Linux was added to CI afterwards and has no recorded result here. The browser smoke and macOS were never run in CI.
- The probes and recordings ran each case once, on one small model. Behaviour on other models is unmeasured.
- No warn-only mode exists, so the rollout plan's first week runs live gates. See `docs/rollout.md`.
