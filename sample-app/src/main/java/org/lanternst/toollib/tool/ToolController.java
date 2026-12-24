package org.lanternst.toollib.tool;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;

import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/tools")
public class ToolController {

    public record CreateToolRequest(@NotBlank String name, @NotNull ToolCategory category) {
    }

    private final ToolRepository tools;

    public ToolController(ToolRepository tools) {
        this.tools = tools;
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public Tool create(@Valid @RequestBody CreateToolRequest request) {
        return tools.create(request.name().trim(), request.category());
    }
}
