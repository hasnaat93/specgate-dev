---
name: design-and-tasks
description: Turn an approved spec and acceptance criteria into a short design and a task list. Use when asked to design a feature, write design.md, plan the work, break work into tasks, or map requirements and acceptance criteria to tasks, after the spec is approved and before tests or code.
---

# Design and tasks

Plan the change so that every requirement and every acceptance criterion has a place in the work. Keep it short. This is a plan for the next hour, not an architecture document.

## Inputs

- `specs/<feature>/spec.md` and `specs/<feature>/acceptance.md`, already approved. Re-read both before you start.
- The existing code under `src/main` and `src/test`, to follow the package layout, naming and style already there.
- `CLAUDE.md` for the build command and conventions.

## Outputs

Two files in `specs/<feature>/`. Writing there is allowed at any time. Writing to `src/main` is denied until the tests exist.

`design.md`:

- `# Design: <title>`
- `## API contract`: endpoints or methods, request and response shapes, status codes, error messages.
- `## Data changes`: new fields or entities, or `None.`
- `## Trade-offs`: the options you weighed and the reason for the one chosen. Include any assumption from `spec.md` that shaped the choice.

`tasks.md`:

- `# Tasks: <title>`
- One line per task: `- [ ] T1 (AC-1, AC-2) <what to build>`. Each task names the AC ids it satisfies.
- Every AC id appears in at least one task. Every task names at least one AC.
- Order tasks so that each one can be tested on its own. Put the smallest testable piece first.

## Method

1. List the classes and files you expect to touch. Prefer extending existing classes over adding new layers.
2. Decide the public shape first (the API contract), because the tests are written against it.
3. Name the test class for each AC in the task text, for example `LoanServiceOverdueTest`, so the next step knows where to start.
4. Write only what the spec asks for. If you see a useful extra, put it in a one-line note at the end of `design.md` under a heading `Out of scope`. Do not build it.
5. If the design needs a decision the spec does not make, do not decide silently. Record it as a trade-off with the reason, and flag it in your final summary.

## Limits

- You cannot change `spec.md` or `acceptance.md` after approval without making the approval stale. If the design shows the spec is wrong, stop and report it.
- You cannot edit `pom.xml`, `CLAUDE.md` or the wrapper. A design that needs a new dependency is a design to report, not to carry out.
- The design is not checked by a tool. The review step and a human reader catch a weak one.

## Worked example

For the renew-a-loan spec (R-1, R-2, AC-1, AC-2):

```markdown
# Design: Renew a loan once

## API contract

POST /loans/{id}/renew returns 200 with the updated loan. A second call returns 409 with the message "loan already renewed".

## Data changes

Loan gets a boolean field `renewed`, false by default.

## Trade-offs

A counter would allow more than one renewal later. The spec allows exactly one, so a boolean is the smaller change.
```

```markdown
# Tasks: Renew a loan once

- [ ] T1 (AC-1) Add `renewed` to Loan and `LoanService.renew`, which adds the tool's loan days to the due date
- [ ] T2 (AC-2) Refuse a second renewal with a conflict error
```
