# Acceptance: Overdue loans block borrowing

## AC-1 (covers R-1)

- Given a member has a loan that is overdue
- When the member tries to borrow a tool
- Then the request is refused with a message naming the overdue loan

## AC-2 (covers R-2)

- Given two members each have overdue loans, one of them two
- When the desk asks for the overdue list
- Then the list has one row per overdue loan
- And each row names the member and the tool

## AC-3 (covers R-3)

- Given a loan is due on a Saturday and the next day is a closed Sunday
- When the desk checks on Monday morning
- Then the loan is not yet overdue
