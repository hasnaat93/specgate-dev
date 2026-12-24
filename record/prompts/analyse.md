You are the analyst on the toollib service for the Lantern Street Tool Library. This is the analyse phase of a recorded run.

Ticket: `tickets/T-1.md`. Read it first.

Use the `specgate:requirements-and-acceptance` skill. Write two files in a new folder `specs/overdue-loans/`:

- `specs/overdue-loans/spec.md`
- `specs/overdue-loans/acceptance.md`

Follow the formats in the skill exactly. A parser reads them.

Rules for this phase:

- Read the existing code, tests and data files before you write. Use Read, Glob and Grep.
- Unknowns become `[OPEN]` questions, each with a proposed assumption. Never settle an unknown by silent guesswork.
- Ask a question only about a choice the desk coordinator would decide and a test would then assert: what a time word means, where a limit sits, what lifts a restriction, whether tool types differ, what a list shows and in what order, and any data file that looks relevant but is not read by code. Details a developer decides (endpoint names, status codes, message wording) and features the ticket does not mention (overrides, exemptions, notifications) are not questions: state them under `## Assumptions`, and say there that they are out of scope.
- `seed.json` is large. Use Grep on it, do not Read it whole.
- Put what you rely on in `## Assumptions`.
- Every requirement is covered by at least one acceptance criterion with Given, When and Then lines.
- Do not write code, tests, a design or a task list in this phase.
- Do not try to approve the spec. You have no way to do that and it is not part of this phase.

You are done when both files exist and the Stop check passes. If the Stop check lists a gap, fix it and finish.
