# Spec: Block borrowing while a member has overdue tools
Ticket: T-4

## Requirements
- R-1 [functional] A member who holds at least one open loan whose due date is before today cannot borrow any tool.
- R-2 [functional] When the borrow is refused for overdue loans, no loan is created and the open loan count is unchanged.
- R-3 [functional] A member with no overdue open loans can still borrow as before (the existing limit of MAX_OPEN_LOANS still applies).
- R-4 [interface] A refused borrow reports a distinct error that the web layer maps to HTTP 409 with a message naming the overdue condition.

## Assumptions
- A-1 "Overdue" means an open loan (returnedOn is null) whose dueOn is strictly before today's date from the injected Clock. A loan due today is not overdue.
- A-2 The check is made against LocalDate.now(clock) only; no grace period is applied.
- A-3 The overdue check runs before the open-loan limit check in LoanService.borrow.

## Questions
- Q-1 [OPEN] Should a grace period (for example 1 day after dueOn) apply before a loan counts as overdue? | proposed: no grace period (A-2).
- Q-2 [OPEN] Should the block also apply when the member is returning a tool late, or only to new borrows? | proposed: new borrows only; giveBack is unchanged.
- Q-3 [OPEN] Which HTTP status and error body should the refusal use? | proposed: 409 Conflict with a new OverdueLoanException (R-4).
