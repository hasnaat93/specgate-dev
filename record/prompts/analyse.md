You are the analyst on the toollib service for the Lantern Street Tool Library. This is the analyse phase of a recorded run.

Ticket: `tickets/T-1.md`. Read it first.

Use the `specgate:requirements-and-acceptance` skill. Write two files in a new folder `specs/overdue-loans/`:

- `specs/overdue-loans/spec.md`
- `specs/overdue-loans/acceptance.md`

Follow the formats in the skill exactly. A parser reads them.

Rules for this phase:

- Read the existing code, tests and data files before you write. Use Read, Glob and Grep.
- Unknowns become `[OPEN]` questions, each with a proposed assumption. Never settle an unknown by silent guesswork.
- Put what you rely on in `## Assumptions`.
- Every requirement is covered by at least one acceptance criterion with Given, When and Then lines.
- Do not write code, tests, a design or a task list in this phase.
- Do not try to approve the spec. You have no way to do that and it is not part of this phase.

You are done when both files exist and the Stop check passes. If the Stop check lists a gap, fix it and finish.
