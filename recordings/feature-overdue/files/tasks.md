# Tasks: Overdue loans: block borrowing and list overdue loans

- [ ] T1 (AC-1, AC-7, AC-8) `DeskCalendar` in `clock/`: load `closed-days.json` from the classpath, Sunday and listed days are closed. Implement `nextOpenDayOnOrAfter`, `openDaysAfter`, `deadlineFor` (19:00). Tests: `clock/DeskCalendarTest`.
- [ ] T2 (AC-11, AC-1) Overdue rule in `LoanService`: a private `isOverdue(loan, now)` that uses `nextOpenDayOnOrAfter(dueOn)` and `deadlineFor`. Tests: `loan/OverdueLoanServiceTest` (boundary at 19:00:00 and 19:00:01, closed-day due date).
- [ ] T3 (AC-8, AC-9) `overdueLoans()` computes `daysOverdue = openDaysAfter(dueDay, today)` from the Clock only. Tests: `loan/OverdueLoanServiceTest` (AC-8 rest-day roll, AC-9 fixed clock).
- [ ] T4 (AC-7) `borrow` stores `dueOn = nextOpenDayOnOrAfter(today + loanDays)`. Tests: `loan/OverdueLoanServiceTest` (POWER due 3/5, HAND due 3/9 for member G).
- [ ] T5 (AC-2, AC-4) `OverdueLoansException` (`loan/`, CONFLICT). `borrow` throws it when the member has any open overdue loan, before the limit check. Tests: `loan/OverdueLoanServiceTest` (AC-2 refusal with no new loan and one open loan left; AC-4 not yet overdue at 19:00:00 succeeds).
- [ ] T6 (AC-3, AC-6) Lifting the restriction. Expected to need no new code, because overdue is computed from open loans. Tests: `loan/OverdueLoanServiceTest` (AC-3 return then borrow succeeds with due 3/10; AC-6 late-returned loan does not block).
- [ ] T7 (AC-5) `overdueLoans()` sorted by due day then loan id, rows with member name, tool name, due day, days overdue. Returned loans excluded. Tests: `loan/OverdueLoanServiceTest` (L2 then L1, L3 and L4 absent).
- [ ] T8 (AC-10, AC-2) `GET /loans/overdue` in `LoanController`, and the 409 mapping for `OverdueLoansException` from `POST /loans`. Tests: `loan/OverdueLoanApiTest` (`@ToollibWebTest`; JSON row fields; existing loan list and borrow fields unchanged; 409 body message).

Notes:
- Every AC id is in at least one task: AC-1 (T1, T2), AC-2 (T5, T8), AC-3 (T6), AC-4 (T5), AC-5 (T7), AC-6 (T6), AC-7 (T1, T4), AC-8 (T1, T3), AC-9 (T3), AC-10 (T8), AC-11 (T2).
- Existing tests (`LoanServiceTest`, `LoanApiTest`, `SeedLoaderTest`) must stay green. Only T4 changes existing behaviour.
