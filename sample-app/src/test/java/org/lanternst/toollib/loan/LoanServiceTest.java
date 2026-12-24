package org.lanternst.toollib.loan;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.lanternst.toollib.member.MemberRepository;
import org.lanternst.toollib.tool.Tool;
import org.lanternst.toollib.tool.ToolCategory;
import org.lanternst.toollib.tool.ToolRepository;

class LoanServiceTest {

    // Monday 2026-03-02, 10:00 UTC.
    private final Clock clock = Clock.fixed(Instant.parse("2026-03-02T10:00:00Z"), ZoneOffset.UTC);

    private MemberRepository members;
    private ToolRepository tools;
    private LoanService service;
    private long memberId;

    @BeforeEach
    void setUp() {
        members = new MemberRepository();
        tools = new ToolRepository();
        service = new LoanService(members, tools, new LoanRepository(), clock);
        memberId = members.create("Test Member", LocalDate.parse("2026-01-05")).id();
    }

    @Test
    void powerToolIsDueThreeDaysAfterBorrowing() {
        Tool drill = tools.create("Cordless drill", ToolCategory.POWER);

        Loan loan = service.borrow(memberId, drill.id());

        assertEquals(LocalDate.parse("2026-03-02"), loan.borrowedOn());
        assertEquals(LocalDate.parse("2026-03-05"), loan.dueOn());
    }

    @Test
    void handToolIsDueSevenDaysAfterBorrowing() {
        Tool ladder = tools.create("Step ladder", ToolCategory.HAND);

        Loan loan = service.borrow(memberId, ladder.id());

        assertEquals(LocalDate.parse("2026-03-09"), loan.dueOn());
    }

    @Test
    void fourthOpenLoanIsRefusedButThreeAreAllowed() {
        for (int i = 1; i <= LoanService.MAX_OPEN_LOANS; i++) {
            service.borrow(memberId, tools.create("Tool " + i, ToolCategory.HAND).id());
        }
        long fourth = tools.create("Tool 4", ToolCategory.HAND).id();

        assertThrows(LoanLimitExceededException.class, () -> service.borrow(memberId, fourth));
        assertEquals(3, service.list(memberId).size());
    }

    @Test
    void returningTheSameLoanTwiceIsRefused() {
        Loan loan = service.borrow(memberId, tools.create("Spade", ToolCategory.HAND).id());

        Loan returned = service.giveBack(loan.id());

        assertEquals(LocalDate.parse("2026-03-02"), returned.returnedOn());
        assertThrows(AlreadyReturnedException.class, () -> service.giveBack(loan.id()));
    }
}
