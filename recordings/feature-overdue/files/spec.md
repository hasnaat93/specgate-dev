# Spec: Overdue loans: block borrowing and list overdue loans

Ticket: T-1

## Requirements

- R-1 [functional] An open loan is overdue from one second after 19:00 on its due day, and on every later instant until it is returned. The desk closes at 17:00 on open days and members get 2 hours of return slack. A tool returned at exactly 19:00 on the due day is on time. A loan is not overdue at any time before that on its due day.
- R-2 [functional] A member who has at least one overdue open loan is refused a new loan. The refusal creates no loan, leaves the member's open loan count unchanged, and its message says that the member has overdue loans.
- R-3 [functional] The borrowing restriction in R-2 is lifted at once when the member's last overdue loan is returned. Returning the overdue loan lifts it. No other action lifts it.
- R-4 [functional] The desk can get a list of all overdue loans, that is every open loan that is overdue under R-1 at the time of the request. Each row shows the member name, the tool name, the due day and the days overdue. A member with two overdue loans appears twice, once per loan. The list is ordered most overdue first, which is by due day, oldest first. When nothing is overdue the list is empty. The list is read only.
- R-5 [functional] A loan that has been returned, even late, is never in the overdue list and does not restrict its member. A member who returned late and then borrowed again is treated like any other member.
- R-6 [constraint] The overdue rule, the return slack and the borrowing restriction are the same for every tool category. HAND tools are lent for 7 days and POWER tools for 3 days. Each loan uses its own due day. A 3-day loan and a 7-day loan that are both 4 open days late show the same days overdue.
- R-7 [data] Due days and days overdue count open days only. Closed days are Sundays and every date listed in src/main/resources/closed-days.json, and that file is read at runtime so the holidays are not hard-coded. A due day that falls on a closed day moves to the next open day. Days overdue is the number of open days after the due day, up to and including today. On the due day itself, and on the first open day after it is considered, the count is 0 on the due day and rises by one for each later open day.
- R-8 [constraint] "Today" and the time of day come only from the application Clock bean. No code path reads the system date or time directly.
- R-9 [interface] The overdue list is a read-only JSON response. It does not change the existing loan list or the existing borrow and return responses.

## Assumptions

- A-1 Out of scope for this ticket: overrides or staff exemptions, reminders or notifications, fines or any money (the domain has no money), enforcing desk opening hours on borrow or return, and changes to existing behaviour other than the new borrow refusal.
- A-2 "Today" and the time of day are taken from the Clock bean in its zone, as the existing LoanService does.
- A-3 The existing limit of three open loans (LoanLimitExceededException) still applies unchanged. The overdue refusal is a separate error. Its status code is for the developer to choose.
- A-4 The endpoint path, status codes, JSON field names and the exact wording of the refusal message are chosen by the developer, within the content stated in R-2, R-4 and R-9.
- A-5 Loan lengths are HAND 7 days and POWER 3 days, per ToolCategory and seed.json. Due day is borrow date plus the loan length, moved to the next open day when it falls on a closed day (R-7).
- A-6 A returned loan has a return date, so it is never open and never counted as overdue, whatever the return date.
- A-7 The answers do not say how to order loans with the same due day. They are ordered by loan id, ascending.
- A-8 The member name and tool name shown in a row are the existing name fields of the member and tool records.

## Questions

- Q-1 [RESOLVED] Are overdue days counted in calendar days, so that a closed day (a Sunday or a date in closed-days.json) counts as a day overdue? | answer: Overdue is counted in open days, not calendar days. A closed day does not count as a day for returning tools.
- Q-2 [RESOLVED] Does the due date itself count as on time, so that a loan is overdue only from the day after its due date, and is the time of day ignored? | answer: The desk closes at 17:00 on every open day. Members get 2 hours after closing, so the slack ends at 19:00 on the due day. A tool handed back at exactly 19:00 is still on time, and a tool is overdue from one second after 19:00. Time of day is not ignored.
- Q-3 [RESOLVED] Should closed-days.json (Sundays, the committee rest day 2026-02-16, the spring stocktake 2026-04-06) move due dates or extend the loan period? It is not read by any code today. | answer: Yes. The file is used for the list of holidays and must not be hard-coded. If a due date falls on a closed day, the loan is due on the next open day.
- Q-4 [RESOLVED] What lifts the borrowing restriction? | answer: Returning the overdue tool lifts it. A member is blocked only while at least one of their loans is overdue and not returned. When the last overdue tool comes back, the block ends at once.
- Q-5 [RESOLVED] Do HAND and POWER tools differ in the overdue rule or the restriction? | answer: No. Power tools are lent for 3 days and hand tools for 7 days. Each loan uses its own due date. The overdue rule, the slack and the block are the same for both.
- Q-6 [RESOLVED] What does the overdue list contain, and in what order? | answer: The list shows loans, not members. A member with two overdue loans appears twice. Each row shows the member name, the tool name, the due date and the days overdue. Returned loans are not listed. The most overdue loan comes first. When nothing is overdue the list is empty. The list is read only.
