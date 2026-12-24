# Acceptance: Overdue loans: block borrowing and list overdue loans

Dates below use open days (Monday to Saturday, not closed-days.json). Today is Monday 2026-03-02 at 10:00 unless a criterion sets another clock. Values follow the resolved answers in spec.md. Clock times are the times set by the criterion.

## AC-1 (covers R-1, R-7)

- Given an open HAND loan due on Sunday 2026-03-01, which is a closed day, so its due day is Monday 2026-03-02
- And the clock is fixed at 2026-03-02T19:00:01
- When the overdue list is requested
- Then the loan is in the list with due day 2026-03-02 and 0 days overdue

## AC-11 (covers R-1)

- Given an open HAND loan due on Monday 2026-03-02
- And the clock is fixed at 2026-03-02T19:00:00
- When the overdue list is requested
- Then the loan is not in the list
- And when the clock is fixed at 2026-03-02T19:00:01 the loan is in the list with 0 days overdue

## AC-2 (covers R-2)

- Given member A with one open HAND loan due on Monday 2026-03-02
- And the clock is fixed at 2026-03-03T10:00, so the loan is overdue by 1 day
- When member A asks to borrow a tool
- Then the request is refused with a message that says the member has overdue loans
- And no new loan exists for member A
- And member A still has exactly one open loan

## AC-3 (covers R-3)

- Given member A with the open HAND loan from AC-2, which is overdue, and the request in AC-2 was refused
- When the overdue loan is returned on 2026-03-03 and member A asks to borrow a HAND tool with 7 loan days on the same day
- Then the borrow succeeds
- And the new loan has due day 2026-03-10

## AC-4 (covers R-2)

- Given member B with one open HAND loan due on Monday 2026-03-02
- And the clock is fixed at 2026-03-02T19:00, so the loan is not yet overdue
- When member B asks to borrow a tool
- Then the borrow succeeds

## AC-5 (covers R-4, R-5)

- Given the clock is fixed at 2026-03-04T10:00
- And open loan L1 for member A, HAND, due 2026-03-02
- And open loan L2 for member B, POWER, due 2026-02-26
- And open loan L3 for member C, HAND, due 2026-03-04
- And loan L4 for member D, HAND, due 2026-02-20, returned late on 2026-02-25
- When the overdue list is requested
- Then the list contains exactly L2 then L1, in that order
- And the row for L2 shows member B's name, L2's tool name, due day 2026-02-26 and 5 days overdue
- And the row for L1 shows member A's name, L1's tool name, due day 2026-03-02 and 2 days overdue
- And L3 and L4 are not in the list

## AC-6 (covers R-5)

- Given member D whose only loan past its due day, L4 with due day 2026-02-20, was returned late on 2026-02-25
- And the clock is fixed at 2026-03-02T10:00
- When member D asks to borrow a HAND tool
- Then the borrow succeeds

## AC-7 (covers R-6)

- Given the clock is fixed at 2026-03-02T10:00
- And member E with one open POWER loan due on Wednesday 2026-02-25
- And member F with one open HAND loan due on Wednesday 2026-02-25
- When the overdue list is requested
- Then both loans are in the list with 4 days overdue
- When each member asks to borrow a tool
- Then both requests are refused
- And a POWER tool borrowed on 2026-03-02 by a member G with no loans has due day 2026-03-05
- And a HAND tool borrowed on 2026-03-02 by a member G with no loans has due day 2026-03-09

## AC-8 (covers R-7)

- Given an open HAND loan borrowed on 2026-02-09 with a 7-day loan, so its computed due date is 2026-02-16
- And 2026-02-16 is listed in closed-days.json as a committee rest day, so the due day is 2026-02-17
- And the clock is fixed at 2026-02-18T10:00
- When the overdue list is requested
- Then the loan is listed with due day 2026-02-17 and 1 day overdue

## AC-9 (covers R-8)

- Given the clock is fixed at 2026-03-02T10:00 and the system date is different
- And an open loan due on Friday 2026-02-27
- When the overdue list is requested
- Then the loan is listed with 2 days overdue, so the result follows the fixed clock and not the system date

## AC-10 (covers R-9)

- Given at least one overdue open loan exists
- When the overdue list is requested
- Then the response is JSON and each row has the member name, the tool name, the due day and the days overdue
- And the existing loan list and the borrow and return responses have the same fields as before
