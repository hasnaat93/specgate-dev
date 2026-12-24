// Turns a real hook tool call into a GateAction. PURE. OWNER: gate-core worker.
// Contract: types.d.ts (GateAction, ShapeResult). Spec: plan 3.4 "Tool input shapes".
//
// Allowed tools: Read, Glob, Grep, Write, Edit, MultiEdit, NotebookEdit, Bash, Skill, Agent, Task.
// Unknown tool or a path-like field that exists but is not a string -> { ok: false, reason, action } with action.badInput set.
// Glob and Grep with no `path` -> implicitRoot: true, paths [].
// Write -> content = input.content. Edit -> new_string. MultiEdit -> edits[].new_string joined with "\n", paths include
// file_path and every edits[].file_path. NotebookEdit -> notebook_path, new_source (class 'write'; kept so the shape is known).

/** @typedef {import('./types.js').ShapeResult} ShapeResult */

export const ALLOWED_TOOLS = ['Read', 'Glob', 'Grep', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash', 'Skill', 'Agent', 'Task'];

/** @param {unknown} toolName @param {unknown} toolInput @returns {ShapeResult} */
export function toAction(toolName, toolInput) {
  throw new Error('not implemented: toAction');
}
