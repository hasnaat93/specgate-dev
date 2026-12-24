package org.lanternst.toollib.tool;

import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;

import org.springframework.stereotype.Repository;

@Repository
public class ToolRepository {

    private final Map<Long, Tool> tools = new ConcurrentHashMap<>();
    private final AtomicLong lastId = new AtomicLong();

    public Tool create(String name, ToolCategory category) {
        Tool tool = new Tool(lastId.incrementAndGet(), name, category, category.loanDays());
        tools.put(tool.id(), tool);
        return tool;
    }

    /** Stores a tool that already has an id (used by the seed loader) and moves the id counter past it. */
    public void put(Tool tool) {
        tools.put(tool.id(), tool);
        lastId.accumulateAndGet(tool.id(), Math::max);
    }

    public Optional<Tool> findById(long id) {
        return Optional.ofNullable(tools.get(id));
    }

    public List<Tool> findAll() {
        return tools.values().stream().sorted((a, b) -> Long.compare(a.id(), b.id())).toList();
    }
}
