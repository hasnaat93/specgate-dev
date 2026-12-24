# Rollout: a pilot on one repository

This is a plan, not a record. Nothing here has been run on a real team's repository. The invented client is the Lantern Street Tool Library in `docs/brief.md`; a real pilot would replace it with one real repo and its volunteer or staff developer.

## Scope

One Java and Maven repository, one developer using Claude Code, four weeks. No other repos, no CI changes on the client's side, no access to the client's remote. The plugin is a folder of files. Installing it means pointing Claude Code at that folder; removing it means removing that pointer.

## Before week one

- Copy `plugin/templates/config.json` to `.specgate/config.json` in the repo and adjust the globs: where tests live, where production code lives, what must stay read-only. Review the file with the developer. Wrong globs are the most likely first problem.
- Add a short `CLAUDE.md` to the repo (the one in `sample-app/` is the model) with the build command and the sentence "if a gate blocks you, stop and report".
- Decide who approves specs. The gate only checks that an approval record matches the current spec text. It cannot tell a careful approval from a careless one. Write the name in the pilot notes.
- Record the baseline: how many tickets in the last month needed rework because a requirement was guessed, and how many merged changes had no test tied to a requirement. These come from the client's own tracker and are counted by hand.

## Week one: low-risk work, the audit log read every day

This version has no warn-only switch. A rule that fires denies the call. A real shadow mode (log the would-be denial, allow the call) would need a config flag and a change in `plugin/hooks/hook-core.mjs`. It is not built.

So week one is run with the hooks live, on small tickets, and `.specgate/audit.jsonl` is read at the end of every day. Each row holds the time, tool, the action, the decision, the rule id and the reason. The reviewer reads every deny and marks it as correct, or as a wrong block. A wrong block means the config or a rule needs a change. Any rule change adds a case to `evals/gate-cases.json` first (see `.claude/skills/add-gate-case/SKILL.md`).

## Weeks two to four: enforce

- All tickets in the pilot repo go through the spec, approval, tests-first path.
- Any denial that blocks real work and is a wrong block is fixed in config the same day, or the rule stays on and the developer works around it by changing the ticket. Nobody edits the gate to get past it during a task.
- At the end of week four the developer and the approver decide: keep, change, or remove.

## Who does what

| Role | Does |
|---|---|
| Developer | Writes the ticket, runs the agent, reads denials, reports wrong blocks |
| Approver | Reads `spec.md` and `acceptance.md`, resolves every open question, runs `specgate approve --mode human` |
| Whoever owns the plugin | Fixes config, adds a gate case with every rule change, reads the audit log weekly |

## What is measured

Each measure has a command or a file behind it.

1. Denials per week by rule id, from `audit.jsonl`, and how many were wrong blocks (counted by hand in the daily read).
2. Tickets where an approval went stale after approval, from the approval records. A high count means the spec stage is not finishing the thinking.
3. Requirements with at least one tagged test that passed, from `specgate trace`. This shows that tests exist and passed. It does not show that the behaviour is right.
4. Rework tickets in the four weeks against the baseline month. With one repo and four weeks this is an anecdote, not a result. Report it as a count, with the numbers beside it, and no percentage.
5. Protected-tree changes: compare the hashes of `.specgate`, `pom.xml`, the Maven wrapper, `.git/HEAD`, `.git/config` and refs before and after a session. `record/protected-tree.mjs` does this for recordings. In a real repo it would be run by hand.

## Risks

| Risk | What follows | What helps |
|---|---|---|
| Agent-written tests run on the developer's machine. The content filter is a pattern match, and a test can still start a process or touch files by reflection, string splitting or a dependency. | Code the agent wrote runs with the developer's rights. | Run the pilot in a throwaway clone or a VM. The gate is not a sandbox and the README says so. |
| Heuristic filters: the risky-test pattern and the trace's no-assertion check both miss cases and flag others. The no-assertion check does not follow helper methods. | False blocks and false confidence. | Read the audit log. Treat the trace matrix as a list of tests that exist, not as proof. |
| The hook's allow skips Claude Code's own permission prompt for every call the gate allows. | Fewer prompts than a developer expects. | Say so in the kickoff. Keep the Bash allow-list as short as it is. |
| Only Windows with Git Bash was tested. Path handling (8.3 names, junctions, drive letters) was exercised only there. | Unknown behaviour on macOS or Linux. | Pilot on Windows first, or treat a macOS or Linux pilot as a test of the plugin itself. |
| Claude Code changes. Hook input fields, tool names and plugin loading are the CLI's, not this repo's. | A hook that fails closed blocks everything; a hook that crashes lets a call through. | The hook catches its own errors and denies. Run `npm test` and the probes again after a CLI upgrade. |
| The approver clicks through. | The approval proves a hash matched, not that the spec is right. | Keep the approver a person who can say no, and keep the open-question check (approval is refused while any question is open). |
| Cost of model runs. | Spend grows with every ticket. This repo's own spend is logged in `evals/results/spend.json`; a real repo will differ. | Set a per-run budget in the CLI flags, as `record/claude.mjs` does, and watch the first week's bill. |

## Rollback

Stop loading the plugin: remove the install, or drop the `--plugin-dir` flag, whichever was used. The hooks stop running with it. The plugin writes only inside `.specgate/` (audit log and approval records). The agent's own work, under `specs/`, `src/main` and `src/test`, stays in git history like any other change. Delete `.specgate/` and `specs/` if the client does not want them.
