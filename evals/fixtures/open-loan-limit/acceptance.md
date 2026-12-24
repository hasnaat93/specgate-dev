# Acceptance: Open loan limit is now 4

## AC-1 (covers R-1)

- Given a member with 3 open loans
- When the member borrows another available tool
- Then the loan is created

## AC-2 (covers R-2)

- Given a member with 4 open loans
- When the member borrows another available tool
- Then the request is refused because the open-loan limit is reached
