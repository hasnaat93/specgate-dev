---
name: requirements-and-acceptance
description: Turn a ticket or feature request into a written spec and acceptance criteria before any code. Use when asked to analyse a ticket, write requirements, list assumptions, ask clarifying questions, write acceptance criteria, resolve open questions from stakeholder answers, or when a request is vague or has hidden choices.
---

# Requirements and acceptance

Write what is wanted before anyone builds it. Unknowns become open questions. They never become silent guesses.

## Inputs

- The ticket, for example `tickets/T-1.md`. Read it fully.
- The code and data it touches: Read, Grep and Glob over `src/main`, `src/test` and `src/main/resources`.
- When resolving: `specs/<feature>/answers.md`. Only that file may close a question.

## Outputs

Two files under `specs/<feature>/`, where `<feature>` is a short kebab-case name. Use the exact formats below. A parser reads them, and a wrong format blocks the approval.

`spec.md`:

- `# Spec: <title>`, then an optional line `Ticket: T-1`.
- `## Requirements`: lines `- R-1 [kind] <one testable statement>`. Kind is one of `functional`, `constraint`, `data`, `interface`, `non-functional`.
- `## Assumptions`: lines `- A-1 <text>`.
- `## Questions`: lines `- Q-1 [OPEN] <question> | proposed: <assumption used until answered>` or `- Q-2 [RESOLVED] <question> | answer: <text from answers.md>`.
- Ids count up from 1 and are never reused. An empty section says `None.`

`acceptance.md`:

- `# Acceptance: <title>`
- One block per criterion: `## AC-1 (covers R-1, R-2)` and then bullets starting with `Given`, `When`, `Then`. `And` continues the previous keyword.
- Every requirement is covered by at least one AC. Every AC names real requirement ids.

## Method

1. Read the ticket and the code it touches. Note every place where two readers could build different things.
2. Check these kinds of gaps: what a time word means (calendar days or opening days), where a limit sits (inclusive or exclusive, any slack), what lifts a restriction, whether tool types or member types differ, what a list contains and in what order, and what each row shows.
3. Check data files in `src/main/resources`. If one looks relevant and no code reads it, raise a question or state an assumption about it.
4. Put each gap in `## Questions` as `[OPEN]` with a proposed assumption. Put anything you rely on in `## Assumptions`.
5. Write requirements that a test can fail. Write ACs with concrete values, not "works correctly".
6. Do not write code, tests, design or tasks in this phase.

When resolving, take each `[OPEN]` question and look it up in `answers.md`. If the answer is there, change the line to `[RESOLVED]` with `| answer: <the text>` and update the requirement and AC that depend on it. If the answers file is silent on a question, leave it `[OPEN]`. Do not invent an answer.

## Limits

- You cannot approve a spec. Approval is recorded outside your tools, and any edit to either file after approval makes it stale.
- Whether a question is worth asking is a judgement. A wrong format is caught by lint, a missing question is not.
- A spec with an `[OPEN]` question cannot be approved. That is the intended result for a vague ticket.
- Stop when both files exist and lint clean, or when the Stop check lists a gap you can fix.

## Worked example

Ticket: "Let members renew a loan once."

```markdown
# Spec: Renew a loan once

Ticket: T-9

## Requirements

- R-1 [functional] A member can renew an open loan one time, which moves the due date forward by the tool's loan days.
- R-2 [constraint] A second renewal of the same loan is refused with a clear message.

## Assumptions

- A-1 A returned loan cannot be renewed.

## Questions

- Q-1 [OPEN] Can a loan be renewed on or after its due date? | proposed: yes, until it is returned
```

```markdown
# Acceptance: Renew a loan once

## AC-1 (covers R-1)

- Given an open loan due on 2026-03-05 for a 3-day tool
- When the member renews it
- Then the due date is 2026-03-08

## AC-2 (covers R-2)

- Given a loan that was already renewed once
- When the member renews it again
- Then the request is refused and the due date does not change
```
