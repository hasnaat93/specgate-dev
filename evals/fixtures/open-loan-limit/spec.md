# Spec: Open loan limit is now 4

Ticket: T-2

## Requirements

- R-1 [functional] A member who has 3 open loans can borrow a 4th tool.
- R-2 [functional] A member who has 4 open loans is refused a 5th, with the same kind of refusal the service gives today at the limit.

## Assumptions

- A-1 An open loan is a loan with no return date.
- A-2 The limit is the same for every member and every tool category.
