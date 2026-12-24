Scripted stakeholder answers written by the recording script, not real users.

# Stakeholder answers for ticket T-1

These answers are matched by topic, not by question number. The analyst chooses the Q ids. Each section is a decision as a desk coordinator at the Lantern Street Tool Library would give it. There are no fees, deposits or money in this library. The only consequence of an overdue loan is the borrowing block.

## What counts as overdue

The desk is open Monday to Saturday. It is closed on Sundays and on the holidays listed in `closed-days.json`. A closed day does not count as a day for returning tools.

- Overdue is counted in open days, not calendar days.
- If the due date of a loan falls on a closed day, the loan is due on the next open day.
- The desk closes at 17:00 on every open day.
- A loan is overdue once its due day has ended and the return slack (see below) has passed without the tool coming back.
- Days overdue is the number of open days after the due day, up to and including today. On the first day a loan is overdue the count is 0.

Use `closed-days.json` for the list of holidays. Do not hard-code them.

## Return slack

Members get 2 hours after closing to bring a tool back. On the due day the desk closes at 17:00, so the slack ends at 19:00.

- A tool handed back at exactly 19:00 is still on time.
- A tool is overdue from one second after 19:00.

## Does returning lift the block

Yes. A member is blocked only while at least one of their loans is overdue and not returned. When the last overdue tool comes back, the block ends at once.

- A past late return does not count against the member.
- A member who returned late and then borrowed again is treated like anyone else.

## Different loan lengths

Power tools are lent for 3 days and hand tools for 7 days. Each loan uses its own due date, which is already stored on the loan. The overdue rule, the slack and the block are the same for both. A 3-day loan and a 7-day loan that are both 4 open days late are listed with the same days overdue.

## What the list shows

The desk wants a list of overdue loans. It lists loans, not members.

- A member with two overdue loans appears twice, once per loan.
- Each row shows the member name, the tool name, the due date and the days overdue.
- Returned loans are not listed.
- The most overdue loan comes first.
- When nothing is overdue the list is empty.
- The list is read only. The desk does not change anything from it.

When a member is blocked, the borrow request is refused with a message that says the member has overdue loans.
