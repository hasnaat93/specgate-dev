package org.lanternst.toollib;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.jayway.jsonpath.JsonPath;

import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;

/** Small helpers that create records through the real endpoints and return the new id. */
public final class ApiFixtures {

    private ApiFixtures() {
    }

    public static long createMember(MockMvc mvc, String name) throws Exception {
        return idOf(mvc, "/members", "{\"name\":\"" + name + "\"}");
    }

    public static long createTool(MockMvc mvc, String name, String category) throws Exception {
        return idOf(mvc, "/tools", "{\"name\":\"" + name + "\",\"category\":\"" + category + "\"}");
    }

    public static long borrow(MockMvc mvc, long memberId, long toolId) throws Exception {
        return idOf(mvc, "/loans", "{\"memberId\":" + memberId + ",\"toolId\":" + toolId + "}");
    }

    private static long idOf(MockMvc mvc, String url, String body) throws Exception {
        String json = mvc.perform(post(url).contentType(MediaType.APPLICATION_JSON).content(body))
                .andReturn().getResponse().getContentAsString();
        return ((Number) JsonPath.read(json, "$.id")).longValue();
    }
}
