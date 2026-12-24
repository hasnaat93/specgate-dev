# Acceptance: Late returns

## AC-1 (covers R-1)

- Given an open power-tool loan borrowed on 2026-03-02 with dueOn 2026-03-05
- When the loan is returned on 2026-03-07 at 10:00
- Then the response has late = false

## AC-2 (covers R-2)

- Given an open power-tool loan with dueOn 2026-03-05
- When the loan is returned on 2026-03-08 at 10:00
- Then the response has late = true
- And GET /loans for that member shows late = true for the same loan

## AC-3 (covers R-3)

- Given an open power-tool loan with dueOn 2026-03-05 and no return
- When the loan list is read on 2026-03-07
- Then the loan shows overdue = false
- And when the loan list is read on 2026-03-08
- Then the loan shows overdue = true

## AC-4 (covers R-4)

- Given a member whose loan was returned late and who has fewer than 3 open loans
- When the member borrows a tool
- Then the borrow succeeds with status 201 and no charge field appears on any loan

## AC-5 (covers R-5)

- Given a returned loan with dueOn 2026-03-05 and returnedOn 2026-03-08
- When the Loan record is serialized
- Then its JSON has no late or overdue field
