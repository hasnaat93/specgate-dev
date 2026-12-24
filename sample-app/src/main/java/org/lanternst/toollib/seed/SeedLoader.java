package org.lanternst.toollib.seed;

import java.io.IOException;
import java.io.InputStream;
import java.time.LocalDate;
import java.util.List;

import org.lanternst.toollib.loan.Loan;
import org.lanternst.toollib.loan.LoanRepository;
import org.lanternst.toollib.member.Member;
import org.lanternst.toollib.member.MemberRepository;
import org.lanternst.toollib.tool.Tool;
import org.lanternst.toollib.tool.ToolRepository;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Component;
import tools.jackson.databind.json.JsonMapper;

/**
 * Loads the synthetic demo data from {@code seed.json} when {@code toollib.seed.enabled=true}.
 * The file is written by {@code scripts/gen-seed.mjs}. The data is dated around 2026-03-02, so the
 * demo is meant to run with {@code toollib.clock.fixed-at=2026-03-02T10:00:00}.
 */
@Component
@ConditionalOnProperty(name = "toollib.seed.enabled", havingValue = "true")
public class SeedLoader implements ApplicationRunner {

    /** Shape of seed.json. */
    record SeedFile(LocalDate today, List<Member> members, List<Tool> tools, List<Loan> loans) {
    }

    /** What a load put into the repositories. */
    public record Summary(LocalDate today, int members, int tools, int loans) {
    }

    private final MemberRepository members;
    private final ToolRepository tools;
    private final LoanRepository loans;
    private final JsonMapper mapper = JsonMapper.builder().build();

    public SeedLoader(MemberRepository members, ToolRepository tools, LoanRepository loans) {
        this.members = members;
        this.tools = tools;
        this.loans = loans;
    }

    @Override
    public void run(ApplicationArguments args) throws IOException {
        try (InputStream in = new ClassPathResource("seed.json").getInputStream()) {
            load(in);
        }
    }

    /** Reads seed JSON and stores it as it is. Loans are stored directly: history is not re-checked against the borrow limit. */
    public Summary load(InputStream json) {
        SeedFile seed = mapper.readValue(json, SeedFile.class);
        seed.members().forEach(members::put);
        seed.tools().forEach(tools::put);
        seed.loans().forEach(loans::put);
        return new Summary(seed.today(), seed.members().size(), seed.tools().size(), seed.loans().size());
    }
}
