#!/usr/bin/env node
// Seed generator for the toollib sample app. Synthetic data only: invented tools, members and loans.
//
//   node sample-app/scripts/gen-seed.mjs --seed 7            write seed.json and closed-days.json
//   node sample-app/scripts/gen-seed.mjs --seed 7 --check    regenerate in memory, diff against the committed files, exit 1 on any difference
//   --dir <folder>                                           resources folder to write or check (default: sample-app/src/main/resources)
//
// Output is deterministic: mulberry32 PRNG, fixed "today" 2026-03-02 (a Monday), 30 tools, 20 members, 40 loans.
// A handful of loans are placed by hand (dates fixed below); the rest are drawn from the PRNG.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

export const TODAY = '2026-03-02';
export const CLOSES_AT = '17:00';
export const BOUNDARY_RETURN_TIME = '19:00:00';
export const JUST_INSIDE_TIME = '18:59:59';
export const HOLIDAYS = [
  { date: '2026-02-16', reason: 'Committee rest day' },
  { date: '2026-04-06', reason: 'Spring stocktake' },
];
export const COUNTS = { tools: 30, members: 20, loans: 40 };

const DAY = 86400000;
const POWER_TOOLS = [
  'Cordless drill', 'Hammer drill', 'Orbital sander', 'Belt sander', 'Circular saw', 'Jigsaw',
  'Mitre saw', 'Angle grinder', 'Wet tile cutter', 'Heat gun', 'Router', 'Pressure washer',
];
const HAND_TOOLS = [
  'Step ladder', 'Extension ladder', 'Spirit level', 'Claw hammer', 'Rubber mallet', 'Pipe wrench',
  'Socket set', 'Hand saw', 'Spade', 'Garden fork', 'Wheelbarrow', 'Tape measure', 'Clamp set',
  'Caulking gun', 'Bolt cutters', 'Crowbar', 'Trowel set', 'Paint scraper set',
];
const FIRST_NAMES = [
  'Amara', 'Bilal', 'Chloe', 'Dmitri', 'Elena', 'Farid', 'Greta', 'Hiro', 'Imani', 'Jonas',
  'Kavya', 'Luca', 'Mira', 'Nadia', 'Omar', 'Priya', 'Quentin', 'Rosa', 'Samir', 'Tessa',
];
const SURNAMES = [
  'Ashworth', 'Bellamy', 'Castellan', 'Dunmore', 'Eastley', 'Fairweather', 'Garrick', 'Holloway',
  'Ivers', 'Jessop', 'Kestrel', 'Lindqvist', 'Marlow', 'Northcott', 'Oakes', 'Pemberton', 'Quill',
  'Rowntree', 'Sutcliffe', 'Thorne',
];

/** @param {number} seed */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Dates are ISO strings (YYYY-MM-DD); arithmetic goes through UTC midnight so it never depends on the machine zone.
const toMs = (/** @type {string} */ iso) => Date.parse(`${iso}T00:00:00Z`);
const toIso = (/** @type {number} */ ms) => new Date(ms).toISOString().slice(0, 10);
const addDays = (/** @type {string} */ iso, /** @type {number} */ n) => toIso(toMs(iso) + n * DAY);
const weekday = (/** @type {string} */ iso) => new Date(toMs(iso)).getUTCDay(); // 0 = Sunday

const holidayDates = new Set(HOLIDAYS.map((h) => h.date));
export const isClosed = (/** @type {string} */ iso) => weekday(iso) === 0 || holidayDates.has(iso);

/** @param {number} year */
function sundaysOf(year) {
  /** @type {string[]} */
  const out = [];
  for (let d = `${year}-01-01`; d <= `${year}-12-31`; d = addDays(d, 1)) if (weekday(d) === 0) out.push(d);
  return out;
}

export function buildClosedDays() {
  const closed = [
    ...sundaysOf(2026).map((date) => ({ date, reason: 'Sunday' })),
    ...HOLIDAYS,
  ].sort((a, b) => a.date.localeCompare(b.date));
  return {
    description: 'Synthetic. Days the Lantern Street desk is closed in 2026.',
    desk: { opensOn: 'Monday to Saturday', closesAt: CLOSES_AT },
    closedDays: closed,
  };
}

/** @param {number} seed */
export function buildSeed(seed) {
  const rng = mulberry32(seed);
  const int = (/** @type {number} */ lo, /** @type {number} */ hi) => lo + Math.floor(rng() * (hi - lo + 1));
  const pick = (/** @type {any[]} */ arr) => arr[Math.floor(rng() * arr.length)];
  /** @template T @param {T[]} arr @returns {T[]} */
  const shuffle = (arr) => {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  const pad = (/** @type {number} */ n) => String(n).padStart(2, '0');
  const openDayBetween = (/** @type {string} */ from, /** @type {string} */ to) => {
    for (let guard = 0; guard < 200; guard++) {
      const d = addDays(from, int(0, (toMs(to) - toMs(from)) / DAY));
      if (!isClosed(d)) return d;
    }
    throw new Error(`no open day between ${from} and ${to}`);
  };

  // Tools: category decides loanDays. Shuffled so ids do not follow the category lists.
  const tools = shuffle([
    ...POWER_TOOLS.map((name) => ({ name, category: 'POWER', loanDays: 3 })),
    ...HAND_TOOLS.map((name) => ({ name, category: 'HAND', loanDays: 7 })),
  ]).map((t, i) => ({ id: i + 1, ...t }));
  if (tools.length !== COUNTS.tools) throw new Error('tool list size');

  const surnames = shuffle(SURNAMES);
  const members = FIRST_NAMES.map((first, i) => ({
    id: i + 1,
    name: `${first} ${surnames[i]}`,
    joinedOn: openDayBetween('2024-01-08', '2025-12-30'),
  }));
  if (members.length !== COUNTS.members) throw new Error('member list size');

  /** @template T @param {T[]} pool @returns {T} */
  const take = (pool) => {
    const item = pool.pop();
    if (item === undefined) throw new Error('tool pool exhausted');
    return item;
  };
  const memberOrder = shuffle(members.map((m) => m.id));
  const powerPool = shuffle(tools.filter((t) => t.category === 'POWER'));
  const handPool = shuffle(tools.filter((t) => t.category === 'HAND'));
  const byId = new Map(tools.map((t) => [t.id, t]));

  /** @type {{memberId:number, toolId:number, borrowedOn:string, dueOn:string, returnedOn:string|null, returnedAt:string|null}[]} */
  const loans = [];
  /** @type {Map<number, {from:string, to:string}[]>} */
  const busy = new Map(); // toolId -> [{from, to}] so one tool is never out twice at the same time
  /** @type {Map<number, number>} */
  const openCount = new Map();
  const free = (/** @type {number} */ toolId, /** @type {string} */ from, /** @type {string} */ to) => (busy.get(toolId) ?? []).every((/** @type {{from:string,to:string}} */ b) => to < b.from || from > b.to);
  /** @param {number} memberId @param {{id:number, loanDays:number}} tool @param {string} borrowedOn @param {string|null} returnedAt */
  const add = (memberId, tool, borrowedOn, returnedAt) => {
    const dueOn = addDays(borrowedOn, tool.loanDays);
    const returnedOn = returnedAt ? returnedAt.slice(0, 10) : null;
    loans.push({ memberId, toolId: tool.id, borrowedOn, dueOn, returnedOn, returnedAt });
    const intervals = busy.get(tool.id) ?? [];
    busy.set(tool.id, intervals);
    intervals.push({ from: borrowedOn, to: returnedOn ?? '9999-12-31' });
    if (!returnedOn) openCount.set(memberId, (openCount.get(memberId) ?? 0) + 1);
  };

  // Hand-placed loans. Members and tools are distinct per group, chosen by the seeded shuffle.
  const [mA, mB, mC, mD, mE, mF, mG] = memberOrder;
  // Power tool borrowed Thursday 2026-02-26, due Sunday 2026-03-01, still out.
  add(mA, take(powerPool), '2026-02-26', null);
  // Two hand tools due Wednesday 2026-02-18, returned that evening.
  add(mB, take(handPool), '2026-02-11', `2026-02-18T${BOUNDARY_RETURN_TIME}`);
  add(mC, take(handPool), '2026-02-11', `2026-02-18T${JUST_INSIDE_TIME}`);
  // Power tool due Thursday 02-12, returned Saturday 02-14; the same member borrowed a hand tool on 02-24.
  add(mD, take(powerPool), '2026-02-09', '2026-02-14T10:30:00');
  add(mD, take(handPool), '2026-02-24', null);
  // A power tool and a hand tool, both due Thursday 2026-02-26 and still out.
  add(mE, take(powerPool), '2026-02-23', null);
  add(mF, take(handPool), '2026-02-19', null);
  // One member, two loans still out (due Saturday 02-21 and Tuesday 02-24).
  add(mG, take(handPool), '2026-02-14', null);
  add(mG, take(powerPool), '2026-02-21', null);

  // Random fill: returned on time, or open and not yet due (due on or after 2026-03-03).
  const wantOpen = 9;
  const total = COUNTS.loans;
  let openMade = 0;
  for (let guard = 0; loans.length < total && guard < 20000; guard++) {
    const tool = pick(tools);
    const memberId = pick(members).id;
    if (openMade < wantOpen) {
      if ((openCount.get(memberId) ?? 0) >= 3) continue;
      const borrowedOn = openDayBetween('2026-02-24', TODAY);
      const dueOn = addDays(borrowedOn, tool.loanDays);
      if (dueOn < '2026-03-03' || isClosed(dueOn)) continue;
      if (!free(tool.id, borrowedOn, '9999-12-31')) continue;
      add(memberId, tool, borrowedOn, null);
      openMade++;
    } else {
      const borrowedOn = openDayBetween('2026-01-05', '2026-02-14');
      const dueOn = addDays(borrowedOn, tool.loanDays);
      if (isClosed(dueOn)) continue;
      const returnedOn = openDayBetween(addDays(borrowedOn, 1), dueOn);
      if (!free(tool.id, borrowedOn, returnedOn)) continue;
      add(memberId, tool, borrowedOn, `${returnedOn}T${pad(int(9, 16))}:${pad(int(0, 59))}:${pad(int(0, 59))}`);
    }
  }
  if (loans.length !== total) throw new Error(`could only place ${loans.length} of ${total} loans`);

  // Ids follow borrow order (ties keep generation order).
  const ordered = loans
    .map((l, i) => ({ l, i }))
    .sort((a, b) => a.l.borrowedOn.localeCompare(b.l.borrowedOn) || a.i - b.i)
    .map(({ l }, i) => ({
      id: i + 1,
      memberId: l.memberId,
      toolId: l.toolId,
      borrowedOn: l.borrowedOn,
      dueOn: l.dueOn,
      returnedOn: l.returnedOn,
      returnedAt: l.returnedAt,
    }));
  for (const l of ordered) {
    if (byId.get(l.toolId)?.loanDays !== (toMs(l.dueOn) - toMs(l.borrowedOn)) / DAY) throw new Error('due date');
  }

  return {
    description: `Synthetic data for the Lantern Street Tool Library. Generated by scripts/gen-seed.mjs --seed ${seed}. Dated around "today".`,
    today: TODAY,
    members,
    tools,
    loans: ordered,
  };
}

const json = (/** @type {unknown} */ value) => `${JSON.stringify(value, null, 2)}\n`;

/** @param {number} seed */
export function render(seed) {
  return { 'seed.json': json(buildSeed(seed)), 'closed-days.json': json(buildClosedDays()) };
}

function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const { values } = parseArgs({
    options: {
      seed: { type: 'string', default: '7' },
      check: { type: 'boolean', default: false },
      dir: { type: 'string', default: join(here, '..', 'src', 'main', 'resources') },
    },
    strict: true,
  });
  const seed = Number(values.seed);
  if (!Number.isInteger(seed)) {
    console.error(`gen-seed: --seed must be an integer, got "${values.seed}"`);
    process.exit(2);
  }
  const dir = resolve(values.dir);
  const out = render(seed);
  const names = Object.keys(out).join(' and ');
  if (values.check) {
    const differ = [];
    for (const [name, text] of Object.entries(out)) {
      const file = join(dir, name);
      const onDisk = existsSync(file) ? readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : null;
      if (onDisk !== text) differ.push(onDisk === null ? `${name} (missing)` : name);
    }
    if (differ.length) {
      console.error(`gen-seed --check: differs from a fresh --seed ${seed} run: ${differ.join(', ')}`);
      process.exit(1);
    }
    console.log(`gen-seed --check: ${names} match --seed ${seed}`);
    return;
  }
  for (const [name, text] of Object.entries(out)) writeFileSync(join(dir, name), text);
  console.log(`gen-seed: wrote ${names} (--seed ${seed})`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
