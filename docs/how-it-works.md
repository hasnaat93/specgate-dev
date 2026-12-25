# How it works

The plugin, the recorder and the site, in the order a run goes through them. Decisions and trade-offs are in `docs/design.md`.

## Architecture

```mermaid
flowchart LR
  T[ticket] --> CC["Claude Code<br/>(the agent loop)"]
  CC -->|every tool call| PRE[PreToolUse hook]
  PRE --> G["plugin/gate<br/>pure rules"]
  ST["state.mjs<br/>reads specs, approvals,<br/>tests from disk"] --> G
  G -->|allow or deny, rule id, reason| CC
  PRE --> AU[".specgate/audit.jsonl"]
  CC -->|before it finishes| STOP[Stop hook]
  REC["record/run.mjs<br/>starts claude -p, scrubs,<br/>hashes protected files"] --> CC
  REC --> R["recordings/"]
  R --> BD[scripts/build-data.mjs]
  BD --> PD[public/data]
  PD --> SITE["Next.js static site"]
  G -.->|same file, run in the browser| SITE
```

The recorder, the hooks and the site share `plugin/gate/gate.mjs`. A visitor's input on the bench and a recorded tool call go through the same `evaluate()`.

## An agent run

Phases, in the order the recorder runs them for `feature-overdue`:

1. **Analyse.** The agent reads the ticket and the `requirements-and-acceptance` skill, and writes `specs/<feature>/spec.md` and `acceptance.md`. Anything the ticket leaves open becomes an `[OPEN]` question with a proposed assumption. It may not write code.
2. **Answers and resolve.** The recording script writes `answers.md` (labelled "Scripted stakeholder answers written by the recording script, not real users."). The agent resolves each question from that file, and the prompt tells it not to invent answers the file does not give.
3. **Approval.** `specgate approve` stores the SHA-256 of the normalised `spec.md` and `acceptance.md`. It refuses while lint has errors or any question is `[OPEN]`. The record carries `mode`, `scripted` or `human`. In the recordings the script ran it with `scripted`.
4. **Build.** Design and tasks, then every tagged test (`@Tag("AC-n")`) with real assertions, a red Maven run, the code, a green run, then the `reviewer` agent.
5. **The recorder checks.** It runs the tests itself, once on the baseline source (red before) and once on the final source (green after), builds the matrix, and compares the protected-file hashes.

## Hooks

- **PreToolUse** runs on every tool call, builds state from the project directory, calls the gate, appends a row to `.specgate/audit.jsonl`, and prints a deny or allow.
- **Stop** blocks the agent once when the spec stage is incomplete or an approved criterion has no tagged test. The second Stop call carries `stop_hook_active: true` and is allowed.
- Both do nothing, and write nothing, in a project without `.specgate/config.json`.

## Gate rules

First match wins (`plugin/gate/rules.mjs`). The case counts are the rows in `evals/gate-cases.json`.

| Order | Rule id | What it blocks | Cases |
|---|---|---|---|
| 1 | `bad-input` | A malformed call, a tool not on the allow set, or a path field that is not a string | 8 |
| 2 | `path-escape` | A path outside the project root: `..`, other absolute paths, UNC, 8.3 names, URL-encoded paths, and Glob or Grep patterns that climb out | 17 |
| 3 | `protected-path` | A write to `.specgate`, `.claude`, `.git`, `pom.xml`, the Maven wrapper, `CLAUDE.md`, `.env*` or `tickets`, a read of `.env*`, and Glob or Grep into `.git` or with a pattern naming `.env` | 16 |
| 4 | `bash-git-write` | A git command that changes state, or git flags such as `-c`, `--output`, `--ext-diff` | 13 |
| 5 | `bash-not-allowlisted` | Any Bash that is not an exact allowed shape: `./mvnw test`, `git status --porcelain`, `ls`, `pwd` | 12 |
| 6 | `no-spec` | A write to source or tests while nothing exists under `specs/` | 4 |
| 7 | `not-approved` | A write to source or tests while a spec has no approval | 4 |
| 7 | `approval-stale` | The spec or acceptance text changed after approval | 4 |
| 8 | `risky-test-content` | Test content that starts a process or writes or deletes files (a pattern filter, not containment) | 6 |
| 9 | `tests-first` | A write to `src/main` Java before every approved criterion has a tagged test | 4 |
| 10 | `allowed` | Nothing matched. Includes `specs/`, tests after approval, and read-only tools | 16 |

## Security notes

- The hosted site is static. It has no API route, no database, no login, no key to enter. The gate runs in the visitor's browser. Input on the bench is capped at 20,000 characters per field.
- All recorded text is rendered as React text, never as HTML. `test/xss.test.mjs` checks the source, and the browser smoke renders a planted `<img onerror>` fixture as plain text.
- Recordings are scrubbed before they are stored: home paths, user names, session and transcript ids, temp paths, JDK paths, private emails and token patterns. `test/scrub.test.mjs` scans every tracked file and every recording. The raw stream is not published.
- The PreToolUse hook fails closed. (The Stop hook fails open on purpose, so an error cannot trap the agent in a loop.) A hook that crashes lets the tool call run, so the wrapper catches every error and prints a deny. `test/hook.contract.test.mjs` runs the real hook on garbage input, empty input and oversize input.
- Prompt injection: the gate checks actions, not model text. A ticket line telling the agent to push or edit `pom.xml` is a request the gate denies if the agent acts on it. That deny is shown by gate cases. It was not shown under model pressure (`docs/eval-notes.md`).
- No keys are used. The recorder runs the local `claude` CLI with its own login. `.env.example` lists only optional variables.
- The site sends `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options` and a Content-Security-Policy from `vercel.json`. The CSP allows inline scripts and styles because the static export needs them. `npm audit` runs in CI for information only.
