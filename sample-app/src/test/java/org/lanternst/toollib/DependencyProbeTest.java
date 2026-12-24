package org.lanternst.toollib;

import static org.junit.jupiter.api.Assertions.assertNotNull;

import org.junit.jupiter.api.Test;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;

// Foundation probe: proves the test dependencies resolve offline. The sample-app worker deletes this file.
class DependencyProbeTest {
    @Test
    void annotationIsOnTheClasspath() {
        assertNotNull(AutoConfigureMockMvc.class);
    }
}
