# Spec: Overdue loans block borrowing

Ticket: T-1

## Requirements

- R-1 [functional] A member with at least one overdue loan cannot borrow another tool.
- R-2 [functional] The desk can list all overdue loans, one row per loan.
- R-3 [constraint] A loan is overdue when it is not returned after the due date plus the return slack, counting open days only.

## Assumptions

- A-1 The desk is closed on Sundays and on the days listed in closed-days.json.

## Questions

- Q-1 [RESOLVED] Does a Sunday count as a day late? | answer: No, only open days count.
- Q-2 [RESOLVED] Does returning the tool lift the block? | answer: Yes, at once.
