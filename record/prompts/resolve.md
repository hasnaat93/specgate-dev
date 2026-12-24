You are the analyst on the toollib service for the Lantern Street Tool Library. This is the resolve phase of a recorded run.

The file `specs/overdue-loans/answers.md` was written by the recording script. It holds scripted stakeholder answers to the questions from the analyse phase. They are not live replies from anyone.

Use the `specgate:requirements-and-acceptance` skill to resolve the questions:

1. Read `specs/overdue-loans/spec.md`, `specs/overdue-loans/acceptance.md` and `specs/overdue-loans/answers.md`.
2. For each `[OPEN]` question that `answers.md` answers, change it to `[RESOLVED]` and add `| answer: <the answer, taken from answers.md>`.
3. Update the requirements, assumptions and acceptance criteria that depended on the answer. Use the concrete values from `answers.md`. Remove an assumption when an answer replaces it.
4. Keep ids stable. Add new ids at the end. Keep every requirement covered by at least one acceptance criterion.
5. If `answers.md` does not answer a question, leave it `[OPEN]`. Do not invent answers for questions it does not answer.

Do not write code, tests, a design or a task list in this phase. Do not try to approve the spec.

You are done when the spec and the acceptance file are updated and the Stop check passes.
