# Design: Overdue loans: block borrowing and list overdue loans

## API contract

- `GET /loans/overdue` returns 200 with a JSON array, read only. Each row:
  `{"loanId": long, "memberId": long, "memberName": string, "toolName": string, "dueOn": "yyyy-MM-dd", "daysOverdue": long}`.
  Order: `dueOn` ascending, then `loanId` ascending (A-7). Empty array when nothing is overdue.
- `POST /loans` (existing) returns 409 with a message such as
  "Member 7 has overdue loans and cannot borrow until they are returned" when the member has an overdue open loan.
  No loan is created. The 409 matches the existing `LoanLimitExceededException` status (A-3 leaves the code to us).
- `POST /loans/{id}/return` and `GET /loans` keep their existing shape and status codes (R-9).

Java shape the tests are written against:

- `LoanService.overdueLoans() : List<OverdueLoan>`, where `record OverdueLoan(long loanId, long memberId, String memberName, String toolName, LocalDate dueOn, long daysOverdue)`.
- `LoanService.borrow(memberId, toolId)` throws `OverdueLoansException` (new, `loan` package, `@ResponseStatus(CONFLICT)`) before the existing limit check.
- `DeskCalendar` (new `@Component` in `clock/`): `LocalDate nextOpenDayOnOrAfter(LocalDate)`, `long openDaysAfter(LocalDate from, LocalDate to)` (counts open days d with from < d <= to), `LocalDateTime deadlineFor(LocalDate dueDay)` returning dueDay at 19:00 (17:00 close plus 2 h slack), and a no-argument constructor that reads `closed-days.json` from the classpath.

## Data changes

None persisted. `Loan` is unchanged; no field is added and nothing is stored about "overdue". Overdue is computed from open loans and the Clock on every call, so a return lifts the restriction at once (R-3) without a flag to keep in step.

Behaviour change to note: `borrow` now sets `dueOn` to the open day on or after `borrowedOn + loanDays` (R-7). Before, it stored the raw date, so a due date on a closed day is now moved. The field name and shape are the same.

## Trade-offs

- **Computed, not stored, overdue state.** A stored `overdue` flag would need updating as time passes, which nothing does. Computing from the Clock each time matches R-1 and R-8 and makes R-3 automatic.
- **Due day rolled at read time as well as at borrow time.** `overdueLoans` and the borrow check apply `nextOpenDayOnOrAfter` to the stored `dueOn`. This makes loans with an unrolled stored date (such as the AC-8 fixture, or older data) behave correctly. Cost: a small amount of repeated work. Accepted.
- **Deadline at 19:00 on the due day.** Overdue when `now.isAfter(deadline)`, so exactly 19:00:00 is on time and 19:00:01 is overdue (Q-2, AC-11).
- **Days overdue** = `openDaysAfter(dueDay, today)`. It counts open days after the due day up to and including today. Closed days never count (Q-1, R-7). Check against AC-5: due Thu 2/26, today Wed 3/4 gives Fri 2/27, Sat 2/28, Mon 3/2, Tue 3/3, Wed 3/4 = 5 open days (Sunday 3/1 is closed and not counted).
- **Time-dependent tests without a shared clock.** The web test context freezes the clock on 2026-03-02 10:00 and is shared, so it cannot show other instants. Clock-dependent acceptance tests therefore build `LoanService` directly with `Clock.fixed(...)` at each instant, sharing the repositories. Endpoint tests use `@ToollibWebTest` and insert overdue loans through the autowired `LoanRepository`.
- **Order of the refusal check.** The overdue check runs before the three-loan limit check. The spec does not order them. Either order satisfies R-2; overdue is checked first because it is the restriction the desk cares about.
- **Calendar loaded once, at bean creation.** `closed-days.json` is read from the classpath when the bean is built, not on each request. The file is still read at runtime (R-7) and not hard-coded.
- **Ties.** Loans with the same due day sort by loan id (A-7).
- **Open question handled as an assumption, not a decision.** AC-9 says the system date differs. We cannot change the JVM date in a test, so AC-9 is checked by the fixed-clock result only. This gap is flagged in the final summary.

## Out of scope

- Staff overrides, reminders, fines, enforcing desk hours on borrow or return, filtering the overdue list by member or category (A-1).
