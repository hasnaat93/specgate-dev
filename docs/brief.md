# Discovery brief: Lantern Street Tool Library

Lantern Street Tool Library is an invented client. Everything below is made up for this portfolio project. No real organisation, person or data is involved.

## Who it is for

- **Desk coordinator.** Runs the desk, Monday to Saturday. Writes feature requests in plain language as a paragraph in a ticket.
- **Volunteer developer.** Looks after `toollib`, a small Spring Boot service with members, tools and loans. Turns tickets into code in spare hours.
- **Committee chair.** Approves what gets built. Reads a spec, not code.

The library has about 30 tools and about 20 active members. It is volunteer-run and charges nothing. There are no fees, no deposits and no money anywhere in the system. The only sanction is a borrowing block.

## The problem

Tickets arrive short. The developer guesses the missing details, writes the code, and adds tests afterwards if there is time. Two recent rework cycles came from one guessed word: "overdue" meant calendar days to the developer and open days to the desk.

Nobody can show which requirement a test protects. When the developer uses an AI coding agent, the same guessing happens faster. The agent can also edit any file, run any command and push, so a wrong guess spreads further.

## Baseline today

- Process: ticket, guess, code, test later if at all. No written acceptance criteria, no approval step.
- Tests: the `toollib` service starts with 14 passing tests. None of them are tagged to a requirement. Check it with `npm run sample:test`.
- Traceability: none. A requirement cannot be followed to a test.
- Agent controls: whatever the developer remembers to type in a prompt.

## What we propose

A Claude Code plugin that puts the rules in hooks, not in prompts. A ticket becomes a spec with questions and acceptance criteria. A person approves the spec. Tests are written first and tagged to the criteria. Code follows. Through its own tool calls the agent cannot touch the approval, the build file, git history or anything outside the project, and it can run only a few exact commands. The tests it writes still run on the host, so this is not a sandbox.

## Success measures

Each one comes from a command in this repository.

1. The gate decides every case in `evals/gate-cases.json` as expected (`npm test`).
2. In the recorded feature run, every requirement has at least one passing tagged test, and each tagged test is red on the baseline (a compile error for the new classes, so the weak form of red) and green after (`npm test`, file `test/recordings.test.mjs`).
3. The number of recorded runs in which the protected files changed, reported out of the number of runs: 0 of 3. `npm run verify:recordings` checks the stored hashes. `public/data/runs.json` (from `npm run build:data`) lists `protectedTreeUnchanged` for each run.
4. The hook gives the same decisions on every recorded tool call (`npm test`).
5. The viewer works from 360 px wide to desktop without sideways scrolling (`npm run smoke`).

## Non-goals

- Not a general coding agent. One repository, one service.
- No continuous integration hook-up, no GitHub API, no Docker, no database.
- The gates are not a sandbox. A test the agent writes still runs on the host.
- No payments, fees or money in the domain.
- By hand, only Windows with Git Bash was tested (`docs/results.md`).
