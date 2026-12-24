# Acceptance: Block borrowing while a member has overdue tools

## AC-1 (covers R-1)
- Given a member with an open loan whose due date is yesterday
- When that member borrows any tool today
- Then the borrow is refused and the member gets no new loan

## AC-2 (covers R-2)
- Given a member with one overdue open loan and fewer than MAX_OPEN_LOANS open loans
- When the member tries to borrow a tool
- Then no new loan is stored and the count of open loans is unchanged

## AC-3 (covers R-3)
- Given a member whose open loans are all due today or later
- When the member borrows a tool
- Then the borrow succeeds with the due date today plus the tool's loan days

## AC-4 (covers R-4)
- Given a member with an overdue open loan
- When the member borrows through the endpoint
- Then the response status is 409 and the body message names the overdue loan condition
