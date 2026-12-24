package org.lanternst.toollib.loan;

import java.time.LocalDate;
import java.time.LocalDateTime;

/**
 * One tool lent to one member. {@code returnedOn} and {@code returnedAt} are both null while the loan is open;
 * {@code returnedAt} keeps the time of day of the return, {@code returnedOn} is its date.
 */
public record Loan(
        long id,
        long memberId,
        long toolId,
        LocalDate borrowedOn,
        LocalDate dueOn,
        LocalDate returnedOn,
        LocalDateTime returnedAt) {

    /** True while the tool has not been brought back. Not a bean getter on purpose: it is not part of the JSON. */
    public boolean open() {
        return returnedOn == null;
    }

    public Loan returned(LocalDateTime at) {
        return new Loan(id, memberId, toolId, borrowedOn, dueOn, at.toLocalDate(), at);
    }
}
