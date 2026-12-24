package org.lanternst.toollib.clock;

import java.time.Clock;
import java.time.LocalDateTime;
import java.time.ZoneId;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * The only source of "now" in the service. Production uses the system clock. Setting
 * {@code toollib.clock.fixed-at} (for example {@code 2026-03-02T10:00:00}) freezes it, which is
 * how the tests and the seed data line up.
 */
@Configuration
public class ClockConfig {

    @Bean
    public Clock clock(@Value("${toollib.clock.fixed-at:}") String fixedAt) {
        ZoneId zone = ZoneId.systemDefault();
        if (fixedAt == null || fixedAt.isBlank()) {
            return Clock.system(zone);
        }
        return Clock.fixed(LocalDateTime.parse(fixedAt.trim()).atZone(zone).toInstant(), zone);
    }
}
