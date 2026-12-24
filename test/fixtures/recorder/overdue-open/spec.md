# Spec: Overdue loans block borrowing

Ticket: T-1

## Requirements

- R-1 [functional] A member with at least one overdue loan cannot borrow another tool.
- R-2 [functional] The desk can list overdue loans, one row per loan.

## Assumptions

- A-1 The desk is closed on Sundays.

## Questions

- Q-1 [OPEN] Does returning the last overdue tool lift the block at once? | proposed: yes
