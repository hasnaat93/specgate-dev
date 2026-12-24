package org.lanternst.toollib.member;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;

import org.springframework.stereotype.Repository;

@Repository
public class MemberRepository {

    private final Map<Long, Member> members = new ConcurrentHashMap<>();
    private final AtomicLong lastId = new AtomicLong();

    public Member create(String name, LocalDate joinedOn) {
        Member member = new Member(lastId.incrementAndGet(), name, joinedOn);
        members.put(member.id(), member);
        return member;
    }

    /** Stores a member that already has an id (used by the seed loader) and moves the id counter past it. */
    public void put(Member member) {
        members.put(member.id(), member);
        lastId.accumulateAndGet(member.id(), Math::max);
    }

    public Optional<Member> findById(long id) {
        return Optional.ofNullable(members.get(id));
    }

    public List<Member> findAll() {
        return members.values().stream().sorted((a, b) -> Long.compare(a.id(), b.id())).toList();
    }
}
