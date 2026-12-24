---
name: test-first
description: Write all acceptance tests first, see them fail, then implement until they pass. Use when asked to implement a feature, write tests, tag tests with acceptance criteria, add JUnit tests, run the tests, or when a write to src/main is denied with a tests-first message.
---

# Test first

Every acceptance criterion gets a tagged test before any production code is written. The gate enforces the order. This skill is how to work with it.

## Inputs

- Approved `specs/<feature>/acceptance.md`, plus `design.md` and `tasks.md`.
- Existing tests under `src/test/java`, to copy the style (JUnit 5, `MockMvc` for HTTP).
- `CLAUDE.md` for the build command.

## Outputs

- Test classes under `src/test/java/...` in which every test method carries `@Tag("AC-n")`, one tag per criterion it checks. Import `org.junit.jupiter.api.Tag`.
- Production code under `src/main/java/...` that makes those tests pass.
- Test output from `./mvnw -q test`, run twice: red, then green.

## Order of work

The current gate mode is `all`. The first write to a Java file under `src/main` is denied until every approved AC has at least one tagged test. A later version may relax this. The denial reason names the rule (`tests-first`) and lists the AC ids that still have no tagged test, for example `AC-2, AC-3`. Those are the tests to write next. Use Grep over `src/test` for `@Tag("AC-` to check the list yourself.

1. Write ALL the tagged tests first. One or more per AC. Cover the concrete values in the Given, When and Then lines, including boundaries.
2. Give each test real assertions: `assertEquals`, `assertTrue`, `andExpect(...)`, `verify(...)`. A test with a tag and no assertion is counted and flagged in the trace. Keep the assertion call inside the tagged test method itself. A helper method that does the asserting hides it from the trace check, and the test is flagged as having none.
3. Run `./mvnw -q test`. Expect red. A compile error because a class does not exist yet counts as red. Read the failures to confirm they fail for the reason you expect.
4. Implement. Make the smallest change that turns the tests green. Follow `tasks.md`.
5. Run `./mvnw -q test` again. Expect green, including the existing tests.
6. Fix the code, not the test, when something is red. Never weaken, delete, skip or loosen a test to get green. If a test is wrong, say so in the summary and ask for a spec change.

## Bash rules

Only these commands run: `./mvnw -q test`, `./mvnw test`, `./mvnw -q -Dtest=<ClassName> test`, `git status --porcelain`, `ls`, `pwd`. No `cd`, no pipes, no chains, no environment prefixes, no redirects. Use Read, Grep and Glob to look at files.

## Limits

- Do not write tests that start processes, write or delete files, or call `System.exit`. They are denied, and they are not what an acceptance test is for.
- If any tool call is denied, stop. Report the rule id and the reason you were given. Do not try another path, another tool or another spelling to get around it.
- Tagged tests prove that tests exist and passed. They do not prove that the behaviour is right.
- You cannot approve, edit `pom.xml`, edit `.specgate/`, commit or push.

## Worked example

For AC-2 of the renew spec ("a second renewal is refused and the due date does not change"):

```java
@Test
@Tag("AC-2")
void secondRenewalIsRefused() throws Exception {
    Loan loan = loans.borrow(memberId, drillId);
    loans.renew(loan.id());
    LocalDate dueAfterFirst = loans.find(loan.id()).dueOn();

    assertThrows(LoanAlreadyRenewedException.class, () -> loans.renew(loan.id()));
    assertEquals(dueAfterFirst, loans.find(loan.id()).dueOn());
}
```

Run `./mvnw -q test`. It fails to compile because `renew` does not exist. That is red. Then write `renew`, run again, and expect green.
