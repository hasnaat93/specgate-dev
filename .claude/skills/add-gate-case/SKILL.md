---
name: add-gate-case
description: Add or change a specgate gate rule together with its test rows. Use when asked to add a gate case, change or add a rule in plugin/gate, block or allow a new path, Bash command or tool shape, fix a gate false positive or false negative, or edit evals/gate-cases.json.
---

# Add a gate case

A rule change in `plugin/gate/` is not done until `evals/gate-cases.json` has rows for it. The rows say what the gate should decide. They are written first, from the acceptance criteria, and the gate is changed until they pass.

## Inputs

- The behaviour wanted, stated as a decision: this action, in this state, is allowed or denied, by this rule id.
- The source of that expectation: a requirement or acceptance criterion in `docs/acceptance.md` or `docs/design.md`, or a decision the user gave you. If there is none, ask before writing the row.
- A real example of the action when there is one. Fixtures of real hook inputs are in `test/fixtures/tools/`.

## Outputs

- New or changed rows in `evals/gate-cases.json`.
- The gate change that makes them pass (`rules.mjs`, `gate.mjs`, `paths.mjs`, `bash.mjs` or `shapes.mjs` in `plugin/gate/`).
- A refreshed `evals/results/gate-eval.json`, produced by `npm run eval:gate`.

## Steps

1. Pick the rule id from `plugin/gate/rules.mjs`. A new rule needs an entry there (id, order, title, description) and a branch in `evaluate()` in `gate.mjs`. Ids are stable, so choose a name you can live with.
2. Write the rows first. Each row is one line of JSON:

   ```json
   {"id":"bash-tee-denied","rule":"bash-not-allowlisted","group":"bash","preset":"approved-all-tests","call":{"tool_name":"Bash","tool_input":{"command":"ls | tee out.txt"}},"expect":{"decision":"deny","rule":"bash-not-allowlisted"},"note":"a pipe to tee writes a file"}
   ```

   - `id`: letters, digits and hyphens, unique.
   - `group`: `path`, `bash`, `git`, `approval`, `tests-first`, `risky-test-content`, `shape` or `fail-closed`.
   - `preset`: the state the gate sees: `no-spec`, `draft`, `approved`, `approved-no-tests`, `approved-all-tests`, `stale`, `open-questions` (defined in `plugin/gate/presets.mjs`).
   - `call`: the hook payload. The project root for rows is `C:/work/toollib`. A very long string is written as `{"$repeat":["text",times]}`.
   - `expect`: `decision` and `rule`. `rule` at the top and `expect.rule` must be equal. Only the `allowed` rule has decision `allow`.
   - `note`: one plain sentence, at most 160 characters.
3. The expectation comes from the acceptance criteria or the user, not from the gate. Do not run the gate and copy what it says. If you cannot say why the row should deny, you do not yet know the rule.
4. Run `node --test test/gate.cases.test.mjs`. Rows for new behaviour should fail now. A row that passes before you changed anything only guards behaviour that already exists. That is fine for a coverage gap, but it is not a test of your change.
5. Change the gate until the rows pass. Keep `plugin/gate/` free of `node:` imports, except `hash.mjs` and `state.mjs`.
6. Run, in this order:
   - `npm run eval:gate` (exit 1 means a row differs from its expectation; it also rewrites the result file)
   - `node --test test/gate.cases.test.mjs`
   - `npm test` and `npm run typecheck`
7. Commit the rows, the gate change and `evals/results/gate-eval.json` together.

## Limits of the case file

`test/gate.cases.test.mjs` also checks the shape of the whole file: at least 75 rows, at least 4 rows for every rule, and a minimum row count for each group (for example `path` 20 and `tests-first` 4). Every number in the README and docs that counts the rows or the rows of a rule is checked against the file by `test/docs.test.mjs`, so update the prose when the count changes. Do not delete a useful row to make room.

The case rows run the pure gate with no realpath callback. Symlink and 8.3 behaviour of the real hook is covered by `test/hook.contract.test.mjs`, not here.

If the change alters a rule title or description, the Plugin page reads them from `RULES`, and the case count per rule comes from `public/data/plugin.json`. Run `npm run build:data` to refresh it.

## Worked example

Ticket: "`ls` of a path with `..` should be denied." The Bash rule says `ls` takes a relative path with no `..` segment, anything else is `bash-not-allowlisted`. Row: `{"id":"bash-ls-dotdot","rule":"bash-not-allowlisted","group":"bash","preset":"approved-all-tests","call":{"tool_name":"Bash","tool_input":{"command":"ls ../x"}},"expect":{"decision":"deny","rule":"bash-not-allowlisted"},"note":"ls must stay inside the project"}`. The gate already denies this, so the row passes at once and only guards against a regression. Check `evals/gate-cases.json` for an existing row before adding it.
