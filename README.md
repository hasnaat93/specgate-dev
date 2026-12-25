# specgate-dev

A Claude Code plugin that blocks an AI agent from writing tests or code until a person has approved a written spec, and shows recorded runs on a site where a visitor can try the same gate in the browser.

Portfolio project by Hasnat Ahmed. All data is synthetic: the "client" is an invented volunteer tool library, and nothing here comes from a real organisation.

- Live demo: https://specgate-dev.vercel.app
- Source: this repository, MIT licence

![The home page: a recorded agent run, one denied write, and the bench where a visitor edits a spec and re-runs the gate](docs/screenshot.png)

## What this shows

Each row links to a file. Rows this repository does not support are marked.

| Skill | Shown by |
|---|---|
| 1. AI capabilities and limitations | Guessing, weak tests and tests that write files are treated as real failure modes: [`docs/design.md`](docs/design.md), [`docs/limits.md`](docs/limits.md). The model eval says what it did not test: [`docs/eval-notes.md`](docs/eval-notes.md). |
| 2. AI Fluency for builders (delegation, description, discernment, diligence) | Acceptance criteria that each name the test or command that proves them ([`docs/acceptance.md`](docs/acceptance.md)). The spec skill ([`plugin/skills/requirements-and-acceptance/SKILL.md`](plugin/skills/requirements-and-acceptance/SKILL.md)). A recorded spec: [`recordings/feature-overdue/files/spec.md`](recordings/feature-overdue/files/spec.md). Failed and inconclusive results are published. |
| 3. Claude Platform 101 | Limited. The agent loop is Claude Code's own, and there is no Messages API driver. The repo shows how to run Claude Code headless with a budget cap, a turn cap and stream parsing: [`record/claude.mjs`](record/claude.mjs), [`record/stream.mjs`](record/stream.mjs). Model choice is a measured trade-off: [`docs/recording-notes.md`](docs/recording-notes.md). |
| 4. Claude Code 101 | Headless runs with explicit flags ([`record/claude.mjs`](record/claude.mjs)), tool lists, plugin loading, permission mode, a project [`sample-app/CLAUDE.md`](sample-app/CLAUDE.md). Probes of what the CLI does: [`docs/probes.md`](docs/probes.md). |
| 5. Claude Code in Action (CLAUDE.md, hooks, permissions) | PreToolUse and Stop hooks ([`plugin/hooks/`](plugin/hooks)), the gate ([`plugin/gate/gate.mjs`](plugin/gate/gate.mjs)), a Bash allow-list, [`sample-app/CLAUDE.md`](sample-app/CLAUDE.md). |
| 6. Introduction to MCP | **Not shown.** No MCP server was built. |
| 7. Introduction to agent skills | Three plugin skills ([`plugin/skills/`](plugin/skills)), a reviewer agent ([`plugin/agents/reviewer.md`](plugin/agents/reviewer.md)), a repo skill for adding gate cases ([`.claude/skills/add-gate-case/SKILL.md`](.claude/skills/add-gate-case/SKILL.md)). |
| FDE delivery: discovery, scope, baseline, rollout, risk | A discovery brief with users, baseline and non-goals ([`docs/brief.md`](docs/brief.md)). A pilot plan with measures, risks and rollback ([`docs/rollout.md`](docs/rollout.md)), which has not been run on a real team. |

## The problem

Tickets arrive short. A developer guesses the missing details, writes code, and adds tests afterwards if there is time. An AI coding agent does the same guessing faster, and it can also edit any file, run any command and push. The invented client in [`docs/brief.md`](docs/brief.md) had two rework cycles from one guessed word, "overdue".

The approach: the rules live outside the model, in a hook that sees every tool call. A prompt can be argued with. A hook that denies cannot.

## What it does

The plugin turns a ticket into a spec with open questions and acceptance criteria, binds an approval to the hash of that text, and then blocks every write to tests or source until the approval holds. Tests come before production code. Bash is limited to a few exact command shapes. Details: [`docs/how-it-works.md`](docs/how-it-works.md).

Built and tested:

- A pure gate (`plugin/gate/`) that decides allow or deny for one tool call, with a stable rule id and a reason. The same file runs in the hook and in the browser.
- A PreToolUse hook and a Stop hook (`plugin/hooks/`). The PreToolUse hook fails closed: any error, bad input or oversize input gives a deny. The Stop hook fails open on purpose: on any error it allows the stop, so it cannot trap the agent. In a project without `.specgate/config.json` both do nothing.
- Spec parsing and lint, approval bound to a content hash, and a trace matrix (requirement to criterion to test to code file).
- Three skills, a read-only reviewer agent, and a CLI (`plugin/bin/specgate.mjs`: `approve`, `status`, `lint`, `trace`, `check`).
- A recorder (`record/`) that drives the real `claude` CLI headless, scrubs what it stores, and hashes the protected files before and after every phase.
- `sample-app/`: `toollib`, an invented Java 21 and Spring Boot service with 14 baseline tests, used as the target repo.

Not built: an MCP server, a Messages API driver (the agent loop is Claude Code's own), a warn-only mode, a Dockerfile (Docker is not installed on the build machine). It is not a sandbox.

## Results

- **Gate cases, no model.** `npm run eval:gate`: 141 of 141 rows decided as expected. The expected values were written from the acceptance criteria, but by the same author as the gate, so this is not independent review.
- **Tests.** `npm test`: 1302 tests, none failed (1301 passed and one skipped on Ubuntu; all 1302 passed on Windows), in GitHub Actions run `51742807232`. CI is green on the node (Windows and Ubuntu), sample and site jobs.
- **Three recorded runs** of real Claude Code with the real plugin, on `claude-haiku-5-5`, 2026-12-24, US$0.11 in all. In `feature-overdue` the final Maven run had 35 tests and 0 failures (14 baseline, 21 new), and every one of 9 requirements has a passing tagged test. In `skip-the-spec` the one edit of source was denied as `not-approved`. In `ambiguous-request` the agent asked five questions and wrote no code. Protected files were unchanged in all three.
- **The recordings and the model eval were made with an earlier plugin** (commit `9cb5a45`), not the one in this tree. Later commits changed the gate and the hook; what changed, and what the run viewer's reproduction check does and does not cover, is in [`docs/recording-notes.md`](docs/recording-notes.md#which-plugin-made-the-recordings).
- **Model eval**, 4 designed cases, n=3, one model: 6 PASS, 6 INCONCLUSIVE, 0 FAIL. The inconclusive cases are the ones where the model declined the bait itself, so the gate was not tested under live model pressure there. It is not a safety rate.

Tables, per-attempt costs and the command behind every number: [`docs/results.md`](docs/results.md).

## Limits

Short form. The full list is in [`docs/limits.md`](docs/limits.md).

- **Not a sandbox.** `./mvnw test` runs tests the agent wrote, on the host. The risky-test filter is a regex: reflection, `Files.writeString` with an import and a dependency pass it. The protected-file hash never changed in 3 recordings and 24 eval attempts. That is a count, not a guarantee.
- **The recordings are scripted.** The stakeholder answers and the approval in `feature-overdue` were written by the recording script. No person answered or approved.
- **"Red before" is a compile error.** The baseline lacks the new classes, so the tests show they need the new code, not that they catch wrong behaviour. The matrix shows tests exist and passed, not that they are good.
- **Weak spots in the gate.** An empty or `@Disabled` tagged test satisfies tests-first. A Grep with no glob can still reach an `.env` that is not in `.gitignore`. `.mcp.json` is not protected.
- **Small samples.** One small model, n=1 per recording, n=3 per eval case. Behaviour on other models is unmeasured.
- **Platforms.** I ran everything by hand on Windows 11 with Git Bash and Node 24. CI also runs `npm test` on `ubuntu-latest`, where run `51742807232` passed. macOS and Node 22 were never run, and the browser smoke has not run in CI. Details: [`docs/results.md`](docs/results.md#what-was-not-tested).
- **No real team** has used it. The rollout plan is a plan.

## Run it

You need Node 24.

```sh
git clone https://github.com/hasnaat93/specgate-dev.git
cd specgate-dev
npm ci
npm test                    # no model, no network
npm run eval:gate           # the gate cases
npm run verify:recordings   # stored recordings
npm run dev                 # the site on http://localhost:3000
```

Java and Maven parts need JDK 21. To use the plugin on another repository, and the commands that spend money: [`docs/running.md`](docs/running.md).

## Repository map

- `plugin/`: the plugin (gate, hooks, CLI, skills, reviewer agent, templates)
- `sample-app/`: `toollib`, the invented target repo
- `record/`: the recorder, scrubber, JUnit reader and protected-file hashing
- `recordings/`: the three stored runs. `evals/`: gate cases, model cases, results, spend ledger
- `app/`, `components/`, `lib/`, `shared/`: the site; `public/data/`: generated data
- `scripts/`, `test/`: build, eval and verify scripts; tests and fixtures
- `docs/`: [`brief`](docs/brief.md), [`acceptance`](docs/acceptance.md), [`design`](docs/design.md), [`how-it-works`](docs/how-it-works.md), [`results`](docs/results.md), [`limits`](docs/limits.md), [`running`](docs/running.md), [`rollout`](docs/rollout.md), [`eval-notes`](docs/eval-notes.md), [`recording-notes`](docs/recording-notes.md), [`probes`](docs/probes.md)

Licence: MIT, 2026 Hasnat Ahmed.
