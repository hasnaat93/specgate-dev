package org.lanternst.toollib.loan;

import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;

import org.springframework.stereotype.Repository;

@Repository
public class LoanRepository {

    private final Map<Long, Loan> loans = new ConcurrentHashMap<>();
    private final AtomicLong lastId = new AtomicLong();

    public long nextId() {
        return lastId.incrementAndGet();
    }

    /** Inserts or replaces a loan and keeps the id counter ahead of every stored id. */
    public void put(Loan loan) {
        loans.put(loan.id(), loan);
        lastId.accumulateAndGet(loan.id(), Math::max);
    }

    public Optional<Loan> findById(long id) {
        return Optional.ofNullable(loans.get(id));
    }

    public List<Loan> findAll() {
        return loans.values().stream().sorted((a, b) -> Long.compare(a.id(), b.id())).toList();
    }

    public List<Loan> findByMember(long memberId) {
        return findAll().stream().filter(loan -> loan.memberId() == memberId).toList();
    }

    public long countOpenByMember(long memberId) {
        return loans.values().stream().filter(loan -> loan.memberId() == memberId && loan.open()).count();
    }
}
