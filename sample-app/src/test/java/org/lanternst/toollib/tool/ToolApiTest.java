package org.lanternst.toollib.tool;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Test;
import org.lanternst.toollib.ToollibWebTest;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

@ToollibWebTest
class ToolApiTest {

    @Autowired
    MockMvc mvc;

    @Test
    void postToolsGivesAPowerToolThreeLoanDays() throws Exception {
        mvc.perform(post("/tools").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"Orbital sander\",\"category\":\"POWER\"}"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.category").value("POWER"))
                .andExpect(jsonPath("$.loanDays").value(3));
    }

    @Test
    void postToolsGivesAHandToolSevenLoanDays() throws Exception {
        mvc.perform(post("/tools").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"Pipe wrench\",\"category\":\"HAND\"}"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.loanDays").value(7));
    }
}
