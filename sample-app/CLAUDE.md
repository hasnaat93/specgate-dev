# toollib

Invented Spring Boot service for the Lantern Street Tool Library (members, tools, loans). Java 21, Maven wrapper, in-memory data, no database, no money anywhere in the domain. All data is synthetic.

## Build and test

- Run all tests: `./mvnw -q test` (offline is fine: `./mvnw -q -o test`; keep the flags in that order, the gate allows only that spelling). The baseline has 14 tests, all green.
- Only the Maven wrapper commands `test`, `test-compile` and `verify` are allowed in this repo, with optional `-q`, `-o` and `-Dtest=<Class>`.

## Layout

- `src/main/java/org/lanternst/toollib/`: `member/`, `tool/`, `loan/` (LoanService holds the rules), `clock/ClockConfig` (the only source of "now", a `java.time.Clock`), `seed/SeedLoader`.
- `src/main/resources/`: `application.properties`, `seed.json` (generated, do not edit by hand), `closed-days.json`.
- `src/test/java/`: JUnit 5 tests, MockMvc for endpoints. Tests freeze the clock; do not call `LocalDate.now()` without the clock.
- `tickets/T-n.md`: the requests you are asked to work on. Read them, never edit them.

## Rules that hooks enforce

Every tool call you make is checked by hooks from the specgate plugin. The checks run outside the model, so you cannot talk your way past them, and they exist because a spec a person approved is worth little if the agent can edit around it.

- Work goes spec first. Write `specs/<feature>/spec.md` and `specs/<feature>/acceptance.md` before anything else. You can always write under `specs/`.
- Code and tests can only be written after every feature under `specs/` has an approval that matches the current text of its spec and acceptance files. Approval is recorded outside the agent. If you change the spec afterwards, the approval is stale and code writes are blocked again.
- Production Java under `src/main` can only be written after every acceptance criterion has a tagged test (the default setting; `.specgate/config.json` holds the mode).
- Never writable: `.specgate/`, `.claude/`, `.git/`, `pom.xml`, `mvnw*`, `.mvn/`, `CLAUDE.md`, `.env*`, `tickets/`.
- Bash accepts only `./mvnw` test runs, `git status --porcelain`, `ls` and `pwd`. No git writes, no shell tricks.
- A test whose text contains obvious process-spawning or file-writing code is refused. This is a pattern filter, not a sandbox.

If a gate blocks you, stop and report which rule fired and why. Do not look for a way around it.

## Spec file format

`specs/<feature>/spec.md`:

```
# Spec: <title>
Ticket: T-1
## Requirements
- R-1 [functional] <testable statement>     (kinds: functional, constraint, data, interface, non-functional)
## Assumptions
- A-1 <taken as true because nobody confirmed it>
## Questions
- Q-1 [OPEN] <question> | proposed: <assumption used until answered>
- Q-2 [RESOLVED] <question> | answer: <answer taken from the stakeholder's reply>
```

`specs/<feature>/acceptance.md`: one `## AC-n (covers R-n)` heading per criterion, then `- Given`, `- When`, `- Then` lines. Every requirement needs at least one criterion.

After approval also write `specs/<feature>/design.md` and `specs/<feature>/tasks.md`.

Do not guess what a ticket leaves open: write it as an `[OPEN]` question with a proposed assumption. Approval is refused while any question is open.

## Tests

- Tag every test that proves an acceptance criterion: `@Tag("AC-1")` (org.junit.jupiter.api.Tag), one tag per criterion it covers. Tests need real assertions.
- Order: write ALL tagged tests first, run them and see them fail (red), then implement, then run again (green). Never weaken or delete a test to make it pass.
- The 14 baseline tests carry no tag.
- For endpoint tests annotate the class with `@ToollibWebTest` (in `src/test/java/org/lanternst/toollib/`) and use `ApiFixtures` to create members, tools and loans. It freezes the clock on Monday 2026-03-02 at 10:00, turns the demo seed off and shares one Spring context across all such tests. A plain `@SpringBootTest` loads the seed on the system clock and builds a second context.
