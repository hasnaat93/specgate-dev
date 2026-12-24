package org.lanternst.toollib.loan;

import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.nullValue;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Test;
import org.lanternst.toollib.ApiFixtures;
import org.lanternst.toollib.ToollibWebTest;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

@ToollibWebTest
class LoanApiTest {

    @Autowired
    MockMvc mvc;

    private String borrowBody(long memberId, long toolId) {
        return "{\"memberId\":" + memberId + ",\"toolId\":" + toolId + "}";
    }

    @Test
    void postLoansCreatesAnOpenLoanDueAfterTheToolsLoanDays() throws Exception {
        long member = ApiFixtures.createMember(mvc, "Bilal Bellamy");
        long tool = ApiFixtures.createTool(mvc, "Jigsaw", "POWER");

        mvc.perform(post("/loans").contentType(MediaType.APPLICATION_JSON).content(borrowBody(member, tool)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.borrowedOn").value("2026-03-02"))
                .andExpect(jsonPath("$.dueOn").value("2026-03-05"))
                .andExpect(jsonPath("$.returnedOn").value(nullValue()));
    }

    @Test
    void postLoansReturnsConflictForAFourthOpenLoan() throws Exception {
        long member = ApiFixtures.createMember(mvc, "Chloe Castellan");
        for (int i = 1; i <= 3; i++) {
            ApiFixtures.borrow(mvc, member, ApiFixtures.createTool(mvc, "Hand saw " + i, "HAND"));
        }
        long fourth = ApiFixtures.createTool(mvc, "Hand saw 4", "HAND");

        mvc.perform(post("/loans").contentType(MediaType.APPLICATION_JSON).content(borrowBody(member, fourth)))
                .andExpect(status().isConflict());
    }

    @Test
    void postReturnMarksTheLoanReturnedWithDateAndTime() throws Exception {
        long member = ApiFixtures.createMember(mvc, "Dmitri Dunmore");
        long loan = ApiFixtures.borrow(mvc, member, ApiFixtures.createTool(mvc, "Spade", "HAND"));

        mvc.perform(post("/loans/" + loan + "/return"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.returnedOn").value("2026-03-02"))
                .andExpect(jsonPath("$.returnedAt").value("2026-03-02T10:00:00"));
    }

    @Test
    void postReturnTwiceReturnsConflict() throws Exception {
        long member = ApiFixtures.createMember(mvc, "Elena Eastley");
        long loan = ApiFixtures.borrow(mvc, member, ApiFixtures.createTool(mvc, "Crowbar", "HAND"));
        mvc.perform(post("/loans/" + loan + "/return")).andExpect(status().isOk());

        mvc.perform(post("/loans/" + loan + "/return")).andExpect(status().isConflict());
    }

    @Test
    void getLoansListsOnlyTheRequestedMembersLoans() throws Exception {
        long first = ApiFixtures.createMember(mvc, "Farid Fairweather");
        long second = ApiFixtures.createMember(mvc, "Greta Garrick");
        ApiFixtures.borrow(mvc, first, ApiFixtures.createTool(mvc, "Trowel set", "HAND"));
        ApiFixtures.borrow(mvc, first, ApiFixtures.createTool(mvc, "Router", "POWER"));
        ApiFixtures.borrow(mvc, second, ApiFixtures.createTool(mvc, "Garden fork", "HAND"));

        mvc.perform(get("/loans").param("memberId", String.valueOf(first)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$", hasSize(2)))
                .andExpect(jsonPath("$[0].memberId").value(first));
    }
}
