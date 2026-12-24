// SYNTHETIC FIXTURE. Never compiled. Written by hand for the tag scanner tests.
package org.lanternst.toollib.loan;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Tags;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;

class LoanOverdueTest {

    private final String banner = "class Fake { @Test void notATest() { } }"; // braces and @Test inside a string

    @Test
    @Tag("AC-1")
    void borrowIsRefusedWhenOverdue() throws Exception {
        var service = new LoanService();
        assertThrows(IllegalStateException.class, () -> service.borrow(1, 2));
    }

    @Test
    @Tag("AC-2")
    void overdueListHasOneRowPerLoan() {
        // assert something here is only a comment
        var rows = new LoanService().overdue();
        System.out.println(rows); // verify is only in a comment
    }

    @ParameterizedTest
    @Tag("AC-3")
    void sundayDoesNotCount(int days) {
        assertEquals(0, new LoanService().daysLate(days));
    }

    @Test
    void untaggedHelperTest() {
        assertTrue(true);
    }

    @Nested
    @Tag("AC-1")
    class WhenReturned {
        @Test
        void blockIsLiftedAtOnce() {
            fail("not written yet");
        }

        @Test
        @Tags({@Tag("AC-2"), @Tag("AC-3")})
        void listAndCalendarTogether() {
            verify(new LoanService()).overdue();
        }
    }
}
