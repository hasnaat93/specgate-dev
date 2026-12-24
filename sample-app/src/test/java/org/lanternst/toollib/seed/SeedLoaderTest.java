package org.lanternst.toollib.seed;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.io.InputStream;
import java.time.LocalDate;

import org.junit.jupiter.api.Test;
import org.lanternst.toollib.loan.Loan;
import org.lanternst.toollib.loan.LoanRepository;
import org.lanternst.toollib.member.MemberRepository;
import org.lanternst.toollib.tool.ToolRepository;

class SeedLoaderTest {

    @Test
    void loadsTheCommittedSeedIntoTheRepositories() throws Exception {
        MemberRepository members = new MemberRepository();
        ToolRepository tools = new ToolRepository();
        LoanRepository loans = new LoanRepository();

        SeedLoader.Summary summary;
        try (InputStream in = getClass().getResourceAsStream("/seed.json")) {
            assertNotNull(in, "seed.json is on the classpath");
            summary = new SeedLoader(members, tools, loans).load(in);
        }

        assertEquals(new SeedLoader.Summary(LocalDate.parse("2026-03-02"), 20, 30, 40), summary);
        assertEquals(20, members.findAll().size());
        assertEquals(30, tools.findAll().size());
        assertEquals(40, loans.findAll().size());
        assertTrue(loans.findAll().stream().anyMatch(Loan::open), "some seeded loans are still open");
        // New records continue after the seeded ids instead of overwriting them.
        assertEquals(21, members.create("New Member", LocalDate.parse("2026-03-02")).id());
        assertEquals(41, loans.nextId());
    }
}
