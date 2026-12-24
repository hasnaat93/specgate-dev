package org.lanternst.toollib.loan;

import java.time.Clock;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.List;

import org.lanternst.toollib.member.MemberRepository;
import org.lanternst.toollib.tool.Tool;
import org.lanternst.toollib.tool.ToolRepository;
import org.springframework.stereotype.Service;

@Service
public class LoanService {

    /** A member may hold at most this many open loans. */
    public static final int MAX_OPEN_LOANS = 3;

    private final MemberRepository members;
    private final ToolRepository tools;
    private final LoanRepository loans;
    private final Clock clock;

    public LoanService(MemberRepository members, ToolRepository tools, LoanRepository loans, Clock clock) {
        this.members = members;
        this.tools = tools;
        this.loans = loans;
        this.clock = clock;
    }

    /** Lends a tool to a member today. The due date is today plus the tool's loan days. */
    public synchronized Loan borrow(long memberId, long toolId) {
        members.findById(memberId).orElseThrow(() -> new NotFoundException("No member " + memberId));
        Tool tool = tools.findById(toolId).orElseThrow(() -> new NotFoundException("No tool " + toolId));
        if (loans.countOpenByMember(memberId) >= MAX_OPEN_LOANS) {
            throw new LoanLimitExceededException(
                    "Member " + memberId + " already has " + MAX_OPEN_LOANS + " open loans");
        }
        LocalDate today = LocalDate.now(clock);
        Loan loan = new Loan(loans.nextId(), memberId, toolId, today, today.plusDays(tool.loanDays()), null, null);
        loans.put(loan);
        return loan;
    }

    /** Records the return of a tool at the current time. A loan can be returned once. */
    public synchronized Loan giveBack(long loanId) {
        Loan loan = loans.findById(loanId).orElseThrow(() -> new NotFoundException("No loan " + loanId));
        if (!loan.open()) {
            throw new AlreadyReturnedException("Loan " + loanId + " was already returned on " + loan.returnedOn());
        }
        Loan returned = loan.returned(LocalDateTime.now(clock));
        loans.put(returned);
        return returned;
    }

    /** All loans, or the loans of one member (open and returned) when a member id is given. */
    public List<Loan> list(Long memberId) {
        if (memberId == null) {
            return loans.findAll();
        }
        members.findById(memberId).orElseThrow(() -> new NotFoundException("No member " + memberId));
        return loans.findByMember(memberId);
    }
}
