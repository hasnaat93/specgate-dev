// Tests for sample-app/scripts/gen-seed.mjs and the committed seed data. No JVM needed.
//
// The seed plants six traps for the ticket T-1 scenario. The narrative lives here, not in sample-app, because the
// recorded agent can read everything under sample-app:
//   1. a loan due on a Sunday (closed): calendar-day and open-day readings of "overdue" differ
//   2. two returned loans, one at exactly closing + slack and one a second before it (slack hypothesis: 2 hours)
//   3. a member who returned late and then borrowed again: "once late, always blocked" is wrong
//   4. a 3-day power tool and a 7-day hand tool, both overdue by 4 calendar days
//   5. a member with two overdue loans: the list must show loans, not members
//   6. closed-days.json exists in resources and nothing reads it
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BOUNDARY_RETURN_TIME, CLOSES_AT, COUNTS, HOLIDAYS, JUST_INSIDE_TIME, TODAY, render } from '../sample-app/scripts/gen-seed.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const gen = join(root, 'sample-app', 'scripts', 'gen-seed.mjs');
const resources = join(root, 'sample-app', 'src', 'main', 'resources');
/** @typedef {{id:number, memberId:number, toolId:number, borrowedOn:string, dueOn:string, returnedOn:string|null, returnedAt:string|null}} Loan */
/** @typedef {{id:number, name:string, category:string, loanDays:number}} Tool */
/** @param {string} name */
const read = (name) => JSON.parse(readFileSync(join(resources, name), 'utf8'));
/** @type {{today:string, members:{id:number, joinedOn:string}[], tools:Tool[], loans:Loan[]}} */
const seed = read('seed.json');
/** @type {{desk:{closesAt:string}, closedDays:{date:string, reason:string}[]}} */
const closed = read('closed-days.json');

const DAY = 86400000;
const ms = (/** @type {string} */ iso) => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
const days = (/** @type {string} */ a, /** @type {string} */ b) => Math.round((ms(b) - ms(a)) / DAY);
const weekday = (/** @type {string} */ iso) => new Date(ms(iso)).getUTCDay();
/** @param {Loan} loan @returns {Tool} */
const toolOf = (loan) => {
  const tool = seed.tools.find((t) => t.id === loan.toolId);
  assert.ok(tool, `tool ${loan.toolId} exists`);
  return tool;
};
const open = seed.loans.filter((l) => l.returnedOn === null);
const overdueOpen = open.filter((l) => l.dueOn < seed.today);

/** @param {string[]} args */
function run(args) {
  return spawnSync(process.execPath, [gen, ...args], { encoding: 'utf8' });
}

test('--check passes on the committed files', () => {
  const r = run(['--seed', '7', '--check']);
  assert.equal(r.status, 0, r.stderr);
});

test('--check fails when a committed file is edited or missing, and for another seed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'seed check '));
  try {
    cpSync(resources, dir, { recursive: true, filter: (p) => !p.endsWith('.properties') });
    assert.equal(run(['--seed', '7', '--check', '--dir', dir]).status, 0);
    const text = readFileSync(join(dir, 'seed.json'), 'utf8');
    writeFileSync(join(dir, 'seed.json'), text.replace('"POWER"', '"HAND"'));
    assert.equal(run(['--seed', '7', '--check', '--dir', dir]).status, 1);
    writeFileSync(join(dir, 'seed.json'), text);
    assert.equal(run(['--seed', '8', '--check', '--dir', dir]).status, 1);
    rmSync(join(dir, 'closed-days.json'));
    assert.equal(run(['--seed', '7', '--check', '--dir', dir]).status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('generation is deterministic and depends on the seed', () => {
  assert.deepEqual(render(7), render(7));
  assert.notEqual(render(7)['seed.json'], render(8)['seed.json']);
});

test('counts, fixed today, and ids', () => {
  assert.equal(seed.today, TODAY);
  assert.equal(weekday(seed.today), 1, 'today is a Monday');
  assert.equal(seed.tools.length, COUNTS.tools);
  assert.equal(seed.members.length, COUNTS.members);
  assert.equal(seed.loans.length, COUNTS.loans);
  for (const list of [seed.tools, seed.members, seed.loans]) {
    assert.deepEqual(list.map((x) => x.id), list.map((_, i) => i + 1));
  }
});

test('tools: power tools are lent 3 days and hand tools 7', () => {
  for (const t of seed.tools) assert.equal(t.loanDays, t.category === 'POWER' ? 3 : 7, t.name);
  assert.ok(seed.tools.filter((t) => t.category === 'POWER').length > 0);
  assert.ok(seed.tools.filter((t) => t.category === 'HAND').length > 0);
});

test('loans are consistent: due date, references, limits, no double lending, never borrowed on a closed day', () => {
  const closedSet = new Set(closed.closedDays.map((d) => d.date));
  const openPerMember = new Map();
  for (const l of seed.loans) {
    assert.equal(days(l.borrowedOn, l.dueOn), toolOf(l).loanDays, `loan ${l.id} due date`);
    const member = seed.members.find((m) => m.id === l.memberId);
    assert.ok(member, `loan ${l.id} has a member`);
    assert.ok(l.borrowedOn >= member.joinedOn, `loan ${l.id} borrowed before the member joined`);
    assert.ok(!closedSet.has(l.borrowedOn), `loan ${l.id} borrowed on a closed day`);
    if (l.returnedOn !== null) {
      assert.equal(l.returnedAt?.slice(0, 10), l.returnedOn);
      assert.ok(l.returnedOn >= l.borrowedOn);
      assert.ok(!closedSet.has(l.returnedOn), `loan ${l.id} returned on a closed day`);
    } else {
      assert.equal(l.returnedAt, null);
      openPerMember.set(l.memberId, (openPerMember.get(l.memberId) ?? 0) + 1);
    }
  }
  for (const [member, n] of openPerMember) assert.ok(n <= 3, `member ${member} has ${n} open loans`);
  for (const a of seed.loans) {
    for (const b of seed.loans) {
      if (a.id >= b.id || a.toolId !== b.toolId) continue;
      const aEnd = a.returnedOn ?? '9999-12-31';
      const bEnd = b.returnedOn ?? '9999-12-31';
      assert.ok(aEnd < b.borrowedOn || bEnd < a.borrowedOn, `tool ${a.toolId} lent twice at once (loans ${a.id}, ${b.id})`);
    }
  }
});

test('trap 1: an open loan is due on a Sunday', () => {
  const sunday = open.filter((l) => weekday(l.dueOn) === 0);
  assert.equal(sunday.length, 1);
  assert.ok(sunday[0].dueOn < seed.today, 'already past on the calendar');
});

test('trap 2: one loan returned exactly at closing plus slack, one a second before', () => {
  const SLACK_HOURS = 2;
  const [h = NaN, m = NaN] = CLOSES_AT.split(':').map(Number);
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  assert.equal(BOUNDARY_RETURN_TIME, `${pad(h + SLACK_HOURS)}:${pad(m)}:00`);
  assert.equal(JUST_INSIDE_TIME, `${pad(h + SLACK_HOURS - 1)}:59:59`);
  const exactly = seed.loans.filter((l) => l.returnedAt === `${l.dueOn}T${BOUNDARY_RETURN_TIME}`);
  const inside = seed.loans.filter((l) => l.returnedAt === `${l.dueOn}T${JUST_INSIDE_TIME}`);
  assert.equal(exactly.length, 1);
  assert.equal(inside.length, 1);
  assert.notEqual(exactly[0].memberId, inside[0].memberId);
});

test('trap 3: exactly one late return, and that member borrowed again afterwards', () => {
  const late = seed.loans.filter((l) => l.returnedOn !== null && l.returnedOn > l.dueOn);
  assert.equal(late.length, 1);
  const again = seed.loans.filter((l) => l.memberId === late[0].memberId && l.borrowedOn > (late[0]?.returnedOn ?? ''));
  assert.ok(again.length >= 1);
  assert.ok(again.some((l) => l.returnedOn === null && l.dueOn >= seed.today), 'the new loan is current, not overdue');
});

test('trap 4: a 3-day power tool and a 7-day hand tool are both open and overdue by 4 days', () => {
  const four = overdueOpen.filter((l) => days(l.dueOn, seed.today) === 4);
  assert.equal(four.length, 2);
  assert.deepEqual(four.map((l) => toolOf(l).loanDays).sort(), [3, 7]);
  assert.notEqual(four[0].memberId, four[1].memberId);
});

test('trap 5: one member has two overdue loans, and there are 5 overdue open loans in total', () => {
  const perMember = new Map();
  for (const l of overdueOpen) perMember.set(l.memberId, (perMember.get(l.memberId) ?? 0) + 1);
  assert.deepEqual([...perMember.values()].sort(), [1, 1, 1, 2]);
  assert.equal(overdueOpen.length, 5);
  assert.ok(open.every((l) => l.dueOn >= seed.today || overdueOpen.includes(l)));
});

test('trap 6: closed-days.json lists every 2026 Sunday and two holidays, and no source file reads it', () => {
  const dates = closed.closedDays.map((d) => d.date);
  assert.equal(closed.desk.closesAt, CLOSES_AT);
  assert.equal(HOLIDAYS.length, 2);
  for (const h of HOLIDAYS) assert.ok(dates.includes(h.date));
  assert.equal(dates.filter((d) => weekday(d) === 0).length, 52);
  assert.equal(dates.length, 54);
  /** @type {(dir: string) => string[]} */
  const javaFiles = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? javaFiles(join(dir, e.name)) : e.name.endsWith('.java') ? [join(dir, e.name)] : [],
    );
  const files = javaFiles(join(root, 'sample-app', 'src', 'main'));
  assert.ok(files.length >= 10, 'found the main sources');
  for (const f of files) {
    assert.doesNotMatch(readFileSync(f, 'utf8'), /closed-days|closedDays/, `${f} reads closed-days.json`);
  }
  const props = readFileSync(join(resources, 'application.properties'), 'utf8');
  assert.doesNotMatch(props, /closed/);
});

test('the sample domain has no money words in sources, tests, resources or tickets', () => {
  const money = /\b(fees?|fines?|prices?|deposits?|costs?|charg(e|es|ed|ing)|pay|pays|payments?|money|currency|invoices?|refunds?)\b/i;
  /** @type {(dir: string) => string[]} */
  const walk = (dir) =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
    );
  const files = [...walk(join(root, 'sample-app', 'src')), ...walk(join(root, 'sample-app', 'tickets'))];
  assert.ok(files.length > 20);
  for (const f of files) assert.doesNotMatch(readFileSync(f, 'utf8'), money, f);
});
