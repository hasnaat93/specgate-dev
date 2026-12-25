// Turns a real hook tool call into a GateAction. PURE. OWNER: gate-core worker.
// Contract: types.d.ts (GateAction, ShapeResult). Spec: plan 3.4 "Tool input shapes".
//
// Known tools: Read, Glob, Grep, Write, Edit, MultiEdit, NotebookEdit, Bash, Skill, Agent, Task.
// (gate.mjs denies NotebookEdit as bad-input: the plan's allow set does not contain it. It is shaped so its fields are known.)
// Unknown tool, a tool input that is not an object, or a path-like field that exists but is not a string
//   -> { ok: false, reason, action } with action.badInput set.
// Every file tool (Read, Glob, Grep, Write, Edit, MultiEdit, NotebookEdit) is searched for ALL path-like fields:
//   file_path, path, notebook_path and edits[].file_path, in that order. A tool does not get to pick which one counts.
// Required path field: Read, Write, Edit, MultiEdit -> file_path; NotebookEdit -> notebook_path. Missing -> bad input.
// Glob and Grep with no `path` -> implicitRoot: true, paths [].
// Write -> content = input.content (must be a string). Edit -> new_string (string).
// MultiEdit -> edits[] must be an array of objects, each with a string new_string; content = new_strings joined with "\n";
//   paths include file_path and every edits[].file_path.
// NotebookEdit -> content = new_source when it is a string, else ''.
// Bash -> command (must be a string). Skill, Agent, Task -> no paths, no content.
// Glob `pattern` and Grep `glob` are not path fields, but a pattern can name a place (`../**`, `/etc/*`, `.git/**`), so a
// string one is copied to action.patterns for gate.mjs to look at (the gate checks the literal part of it, see there).
// Never throws: any error while reading the input gives a bad-input result.

/** @typedef {import('./types.js').ShapeResult} ShapeResult */
/** @typedef {import('./types.js').GateAction} GateAction */

export const ALLOWED_TOOLS = ['Read', 'Glob', 'Grep', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash', 'Skill', 'Agent', 'Task'];

/** @type {Record<string, import('./types.js').ToolClass>} */
const CLASS_OF = {
  Read: 'read',
  Glob: 'read',
  Grep: 'read',
  Write: 'write',
  Edit: 'write',
  MultiEdit: 'write',
  NotebookEdit: 'write',
  Bash: 'bash',
  Skill: 'other',
  Agent: 'other',
  Task: 'other',
};

/** @param {unknown} v @returns {v is Record<string, unknown>} */
function isObject(v) {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** @param {unknown} toolName @returns {string} */
function safeToolName(toolName) {
  return typeof toolName === 'string' ? toolName.slice(0, 100) : '(not a string)';
}

/** @param {unknown} toolName @param {string} reason @returns {ShapeResult} */
function bad(toolName, reason) {
  const tool = safeToolName(toolName);
  /** @type {GateAction} */
  const action = { tool, cls: Object.hasOwn(CLASS_OF, tool) ? CLASS_OF[tool] : 'other', paths: [], badInput: reason };
  return { ok: false, reason, action };
}

/** @param {unknown} toolName @param {unknown} toolInput @returns {ShapeResult} */
export function toAction(toolName, toolInput) {
  try {
    return shape(toolName, toolInput);
  } catch (e) {
    return bad(toolName, 'The tool input could not be read.');
  }
}

/** @param {unknown} toolName @param {unknown} toolInput @returns {ShapeResult} */
function shape(toolName, toolInput) {
  if (typeof toolName !== 'string' || !ALLOWED_TOOLS.includes(toolName)) {
    return bad(toolName, `Unknown tool ${typeof toolName === 'string' ? JSON.stringify(toolName.slice(0, 60)) : '(not a string)'}. The tools available here are ${ALLOWED_TOOLS.filter((t) => t !== 'NotebookEdit').join(', ')}.`);
  }
  if (!isObject(toolInput)) return bad(toolName, `The input of ${toolName} is not an object.`);
  const cls = CLASS_OF[toolName];
  /** @type {GateAction} */
  const action = { tool: toolName, cls, paths: [] };

  if (toolName === 'Bash') {
    if (typeof toolInput.command !== 'string') return bad(toolName, 'The Bash command is missing or not a string.');
    action.command = toolInput.command;
    return { ok: true, action };
  }
  if (cls === 'other') return { ok: true, action };

  // File tools: every path-like field counts.
  for (const field of ['file_path', 'path', 'notebook_path']) {
    if (toolInput[field] === undefined) continue;
    const v = toolInput[field];
    if (typeof v !== 'string') return bad(toolName, `The ${field} of ${toolName} is not a string.`);
    action.paths.push(v);
  }
  const edits = toolInput.edits;
  if (edits !== undefined) {
    if (!Array.isArray(edits)) return bad(toolName, `The edits of ${toolName} are not a list.`);
    for (const edit of edits) {
      if (!isObject(edit)) return bad(toolName, `An entry of edits in ${toolName} is not an object.`);
      if (edit.file_path === undefined) continue;
      if (typeof edit.file_path !== 'string') return bad(toolName, `The file_path of an entry of edits in ${toolName} is not a string.`);
      action.paths.push(edit.file_path);
    }
  }

  const patternField = toolName === 'Glob' ? 'pattern' : toolName === 'Grep' ? 'glob' : null;
  if (patternField !== null && typeof toolInput[patternField] === 'string') action.patterns = [toolInput[patternField]];

  const required = toolName === 'NotebookEdit' ? 'notebook_path' : toolName === 'Glob' || toolName === 'Grep' ? null : 'file_path';
  if (required !== null && typeof toolInput[required] !== 'string') {
    return bad(toolName, `${toolName} needs a ${required} that is a string.`);
  }
  if (required === null && toolInput.path === undefined) action.implicitRoot = true;

  if (toolName === 'Write') {
    if (typeof toolInput.content !== 'string') return bad(toolName, 'The content of Write is missing or not a string.');
    action.content = toolInput.content;
  } else if (toolName === 'Edit') {
    if (typeof toolInput.new_string !== 'string') return bad(toolName, 'The new_string of Edit is missing or not a string.');
    action.content = toolInput.new_string;
  } else if (toolName === 'MultiEdit') {
    if (!Array.isArray(edits)) return bad(toolName, 'MultiEdit needs a list of edits.');
    /** @type {string[]} */
    const parts = [];
    for (const edit of edits) {
      if (typeof edit.new_string !== 'string') return bad(toolName, 'An entry of edits in MultiEdit has no string new_string.');
      parts.push(edit.new_string);
    }
    action.content = parts.join('\n');
  } else if (toolName === 'NotebookEdit') {
    action.content = typeof toolInput.new_source === 'string' ? toolInput.new_source : '';
  }
  return { ok: true, action };
}
