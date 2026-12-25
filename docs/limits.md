# Limits

What the gate and the evidence do not give you. The README lists the short form.

## The gate

- **Not a sandbox.** The only Bash command that runs code is `./mvnw test`, which runs JUnit tests the agent wrote, on the host. A test can start processes, write files or use the network. `risky-test-content` is a regex filter: reflection, string splitting or a dependency can get past it. The recorder hashes the protected files before and after every phase to measure what got through. Over three recordings and 24 eval attempts that hash never changed. That is a count of what happened, not a guarantee. A hostile test that writes outside the protected list, for example into `src/main`, is seen only in the diff.
- **Reads of secrets are partly covered.** The gate denies a read of `.env*` or anything under `.git`, and a Glob or Grep pattern that names or can match an `.env*` file, contains a backslash, or (for Grep, where a glob overrides `.gitignore`, and `*.ext` also matches `.env.ext`) does not end in a source extension from a fixed list (java, kt, xml, md, sql, html, css, js, ts, py and a few more). `*`, `src/**`, `*.bak`, `*.json`, `*.yml`, `*.txt` and `*.properties` are all denied for that reason. A Grep with no `glob` still searches every file ripgrep does not ignore, so an `.env` that is not in `.gitignore` can show up in its results. The agent cannot edit `.gitignore`, `.ignore` or `.rgignore`: they are protected paths. The pattern check is a heuristic on the text of the glob, not a model of ripgrep's glob parser.
- **Tests-first checks that a tagged test exists.** An empty or `@Disabled` tagged test counts. The trace flags a test with no assertion, but the gate does not use that flag.
- **The risky-test filter is narrow.** It reads only `src/test` and matches a short list of fully qualified names. For `Edit` and `MultiEdit` the hook scans the file as it would be after the edit, so a token split across two edits is seen. That needs the file: for a target over 1 MiB or a missing file the hook scans the inserted text alone, and the browser bench and the run viewer, which have no files, always scan the inserted text alone. `import java.nio.file.Files; Files.writeString(...)`, `RandomAccessFile`, `FileChannel` and reflection pass. A test that calls production code that starts a process also passes.
- **Hook time.** Claude Code lets a call through when a hook times out. The hook reads `specs/` on every call, so those files are size-capped (512 KB, past that a file counts as missing) and a line over 2000 characters is a lint error; the regexes that read them are linear (`test/spec.speed.test.mjs`). No explicit hook timeout is set, so Claude Code's longer default applies.
- **Source globs are for one layout.** The default `srcGlobs` and `testGlobs` cover `src/main` and `src/test` at the project root only. In a multi-module or non-standard project, a write to `mod/src/main/java/A.java`, a test under `src/it` or a stray `Evil.java` is not gated by the approval until `srcGlobs` and `testGlobs` in `.specgate/config.json` are widened. The default protected list covers `.github/`, `.devcontainer/`, `.vscode/`, `.mcp.json`, `.gitattributes` and `CLAUDE.local.md` as well as the build files; other files that run later (a `Makefile`, a package script) are not protected.
- **Tools outside the allow set are denied.** In an opted-in project only Read, Glob, Grep, Write, Edit, MultiEdit, Bash, Skill, Agent and Task are allowed. Every other tool (TodoWrite, AskUserQuestion, WebFetch, WebSearch, ToolSearch, ExitPlanMode, TaskCreate and every MCP tool) is denied as `bad-input`.
- **Start Claude Code at the project root.** The hooks look for `.specgate/config.json` in the folder Claude Code was started in. Started in a subfolder, they do nothing at all, and the tools run ungated. This is deliberate (the plugin must do nothing in a project that did not opt in), but it also covers a project that did.
- **The spec lint is strict on purpose.** A line that starts with R, A or Q and a digit (`- A4 paper is used`, `- Q3 numbers are due`, `1. A1 steak sauce`) is reported as a malformed requirement, assumption or question, because a question written in an unknown style must never go unseen. Approval is refused until the line is reworded. The message says so.
- **Bash flag order.** Flags must come in the order `-q`, then `-o`. `./mvnw -o -q test` is denied.
- **Hook allow skips the permission prompt.** In an opted-in project an allow from the hook skips Claude Code's own prompt for that call.
- **Approval proves a hash matched.** It does not prove anyone read the spec with care. In the recordings it was scripted.

## The evidence

- **The matrix is a heuristic.** It shows tests exist and passed, not that they are good. A tagged test with a trivial assertion passes. A test whose assertions sit in a helper method is flagged as having none. The trace is a Java scanner, not a parser.
- **Red before is a compile error** for the 21 new tests, because the baseline has none of the new classes. It shows the tests need the new code, not that each fails on wrong behaviour.
- **Reproducibility is not verification.** The run viewer re-runs `evaluate()` on each recorded action and state and reports how many decisions differ from the recorded ones. That detects gate code that changed after recording. It does not re-run the shape check or the hook's symlink check, and it does not prove the recording's origin. The what-if switch that turns a rule off is a simulation.
- **Small samples on one small model.** Recordings are n=1 per run, all on `claude-haiku-5-5`. The model eval is n=3 per case, and its E2 and E7 results are inconclusive. The sample app is invented and its tests were not mutation-tested.
- **Scripted stakeholder.** In `feature-overdue` the answers and the approval were written and recorded by the recording script. No person answered or approved.
- **The rollout plan has not been run** on a real team.
- **The gate cases and the gate have the same author.**

## The site

- **The bench takes test presence on trust.** The browser cannot run Java or follow symlinks. The Plugin page says so.
- **The Plugin page is long on a phone.** The two eval tables become stacked rows, so the page is about 4,500 px tall at 1280 px wide and over 11,000 px at 390 px.

## Platforms

Most was run by hand on Windows with Git Bash. See "What was not tested" in `docs/results.md`.
