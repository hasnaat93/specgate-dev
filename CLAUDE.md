# specgate-dev

A Claude Code plugin that holds an agent to a human-approved spec with hooks, plus a static Next.js site that shows recorded runs and lets a visitor try the same gate in the browser. Portfolio project by Hasnat Ahmed. All data is synthetic. Decisions: `docs/design.md`. Acceptance criteria: `docs/acceptance.md`.

## Commands

- `npm test`: all tests under `test/` (node:test). No model, no network.
- `npm run typecheck`: `tsc --noEmit` on `tsconfig.check.json` (plugin, record, scripts, tests) and `tsconfig.json` (the site).
- `npm run eval:gate`: runs every row of `evals/gate-cases.json` through the gate, writes `evals/results/gate-eval.json`.
- `npm run verify:recordings`: checks stored recordings (hash chain, manifest, protected-tree hashes). Passes when `recordings/` is empty.
- `npm run build:data`: turns `recordings/` and `evals/results/` into `public/data/*.json` for the site.
- `npm run build`: Next static export into `out/`. `npm run dev` starts the dev server.
- `npm run sample:test`: the sample app's 14 baseline tests through Maven, offline, from a temp copy whose path has a space. Needs JDK 21. Slow.
- `npm run seed`: regenerates `seed.json` and `closed-days.json` in `sample-app/src/main/resources` (seed 7).
- `npm run record`: records one run with the real `claude` CLI and spends money. Read `record/run.mjs` first.
- `npm run eval:model`: the model-in-the-loop eval. Spends money. Local only.
- `npm run smoke`: browser smoke test with Chrome through playwright-core. Needs a fresh `npm run build` first (it refuses a stale `out/`) and Chrome. Options: `--width 360|1280` for one width, `--no-screenshot`. Writes `docs/screenshot.png`; `SMOKE_SHOTS=<dir>` saves extra screenshots. Heavy: run it alone.

## Layout

- `plugin/`: the plugin. `plugin/gate/` holds the rules, `plugin/hooks/` the PreToolUse and Stop hooks, `plugin/bin/specgate.mjs` the CLI, plus `plugin/skills/`, `plugin/agents/reviewer.md` and `plugin/templates/`.
- `sample-app/`: `toollib`, the invented Java 21 and Spring Boot target repo the agent works on.
- `record/`: the recorder. It drives the `claude` CLI and scrubs what it stores.
- `recordings/`: stored runs. `evals/`: gate cases, model cases, results, `spend.json`.
- `app/`, `components/`, `lib/`, `shared/`: the site. `public/data/`: generated data.
- `scripts/`: build, eval and verify scripts. `test/`: tests and fixtures.
- `docs/`: `design.md` (decisions), `how-it-works.md`, `results.md` (every number and its command), `limits.md`, `running.md`, `acceptance.md`, `brief.md`, `rollout.md`. Keep the README short and put detail there.

## Editing the gate

- Every rule change needs a gate case. Add or change rows in `evals/gate-cases.json` in the same commit, then run `npm run eval:gate` and `node --test test/gate.cases.test.mjs`. The expected value comes from the acceptance criteria or from the rule you intend, never from running the gate and copying what it printed. Steps are in `.claude/skills/add-gate-case/SKILL.md`.
- `plugin/gate/` is shared by the hooks and the browser. Every file in it must stay free of Node built-ins, except `hash.mjs` and `state.mjs`, which are the Node adapters. Hashes and real paths are passed in. Do not import `node:` modules into a pure file.
- Rule ids are stable. Tests, traces, gate cases and the UI use them. Add a rule in `plugin/gate/rules.mjs` and `gate.mjs` together.
- The PreToolUse hook must fail closed (the Stop hook fails open on purpose). A hook that throws lets the tool call proceed, so `plugin/hooks/pretool.mjs` catches everything and prints a deny.
- Do not widen the Bash allow-list for convenience. Each shape is an exact regex and has gate cases.

## Site

- Next.js here is 16.5 with breaking changes. Read `node_modules/next/dist/docs/` before changing Next code.
- Static export only: no API route, no server code. Every `<Link>` needs `prefetch={false}`: prefetching a dynamic route 404s on a plain static server.
- From Git Bash, set `MSYS_NO_PATHCONV=1` when building with `NEXT_PUBLIC_DATA_BASE=/data-fixture`, or the value is rewritten into a Windows path. `public/data-fixture/` is git-ignored fixture data, made by `node lib/viewer/fixture-gen.mjs`. Never put real recordings there.
- `.vercelignore` lists what the deployment does not need. The site build must not read those folders.

## Rules for this repo

- Recordings are never edited by hand. Model text in a stored trace is exactly what the CLI produced, after scrubbing.
- Nothing personal in a tracked file: no home paths, user names, session ids, tokens or private emails. `test/scrub.test.mjs` scans for them.
- Numbers in the README and the site come from a command in this repo. Test counts come from the latest green CI run.
- Every limit stays written down. If a README line is cut, the limit goes to `docs/limits.md`, it is not dropped.
- Writing style: plain, specific, short sentences. No hype words.
