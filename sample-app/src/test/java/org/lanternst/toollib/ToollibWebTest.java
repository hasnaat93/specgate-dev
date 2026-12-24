package org.lanternst.toollib;

import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;

/**
 * One shared setup for every MockMvc test, so Spring builds a single application context for the whole run
 * (the context cache is keyed by this configuration). The clock is frozen on Monday 2026-03-02 at 10:00 and the
 * demo seed is off, so each test starts from an empty service.
 */
@Retention(RetentionPolicy.RUNTIME)
@Target(ElementType.TYPE)
@SpringBootTest(properties = {
        "toollib.seed.enabled=false",
        "toollib.clock.fixed-at=2026-03-02T10:00:00",
        "logging.level.org.springframework.boot.StartupInfoLogger=WARN"
})
@AutoConfigureMockMvc
public @interface ToollibWebTest {
}
