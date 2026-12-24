package org.lanternst.toollib.member;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Test;
import org.lanternst.toollib.ToollibWebTest;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

@ToollibWebTest
class MemberApiTest {

    @Autowired
    MockMvc mvc;

    @Test
    void postMembersCreatesAMemberJoinedToday() throws Exception {
        mvc.perform(post("/members").contentType(MediaType.APPLICATION_JSON).content("{\"name\":\"Amara Ashworth\"}"))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.name").value("Amara Ashworth"))
                .andExpect(jsonPath("$.joinedOn").value("2026-03-02"))
                .andExpect(jsonPath("$.id").isNumber());
    }

    @Test
    void postMembersRejectsABlankName() throws Exception {
        mvc.perform(post("/members").contentType(MediaType.APPLICATION_JSON).content("{\"name\":\"  \"}"))
                .andExpect(status().isBadRequest());
    }
}
