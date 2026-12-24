# Spec: Late returns

Ticket: T-3

## Requirements

- R-1 [functional] A loan whose returnedOn is on or before dueOn plus the grace period (proposed 2 calendar days) is not late, and the return response shows late = false.
- R-2 [functional] A loan whose returnedOn is after dueOn plus the grace period is late, and the return response and the loan list show late = true for it.
- R-3 [functional] An open loan whose dueOn plus the grace period is before today is shown as overdue (overdue = true) in the loan list, computed from the clock at request time.
- R-4 [constraint] A late return does not block the member from borrowing and adds no charge to the loan (proposed; see Q-4).
- R-5 [data] Late and overdue are derived from dueOn, returnedOn and the clock; they are not stored on the Loan record.

## Assumptions

- A-1 The domain has no money, so no fine or charge is part of this ticket.
- A-2 No code reads src/main/resources/closed-days.json (checked with a search of src); due dates are plain calendar dates and closed desk days do not move them.
- A-3 A loan's dueOn is set at borrow time as today plus the tool's loanDays (POWER 3, HAND 7) and is not changed by this ticket.
- A-4 "Today" for overdue is LocalDate.now(clock); tests use the frozen clock (Monday 2026-03-02 10:00 in ApiFixtures).
- A-5 Existing loans in seed.json are judged by the new rule without a migration; their stored data is not edited.

## Questions

- Q-1 [OPEN] Which pain should T-3 remove: a grace period with a late flag only, or also a renewal option or a borrowing block? | proposed: a grace period with a late flag and an overdue view only; no renewal and no block.
- Q-2 [OPEN] Is the grace period counted in calendar days or in desk-opening days (Monday to Saturday, minus closed days)? | proposed: calendar days, so closed-days.json is not used.
- Q-3 [OPEN] How long is the grace period? | proposed: 2 calendar days after dueOn.
- Q-4 [OPEN] Does a late return block further borrowing or add any charge? | proposed: no block and no charge; R-4 stands on this proposal.
- Q-5 [OPEN] Where should late and overdue be shown: the return response, GET /loans, or both? | proposed: the return response shows late; GET /loans shows late for returned loans and overdue for open loans.
