// Browser smoke test: serves the static export in out/ from a tiny node server and drives it with Chrome through playwright-core.
// Usage: npm run build, then npm run smoke (heavy: starts Chrome; run it alone).
//   node scripts/smoke.mjs [--width 360|1280] [--no-screenshot]
// Env SMOKE_SHOTS=<dir> also saves a screenshot of the pages it visits (for looking at by hand; not used by CI).
//
// It never builds and never writes to public/data. Every expectation is derived from out/data (the real recordings), except the
// XSS pass, which feeds the real renderers copies of that data with the strings from test/fixtures/xss/ added in the browser
// (page.route). Failures are collected and printed together, and the exit code is 1 when there is any.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(REPO, 'out');
const SCREENSHOT = path.join(REPO, 'docs', 'screenshot.png');
const SHOTS = process.env.SMOKE_SHOTS || '';
const args = process.argv.slice(2);
const onlyWidth = args.includes('--width') ? Number(args[args.indexOf('--width') + 1]) : 0;
const takeScreenshot = !args.includes('--no-screenshot');
const VIEWPORTS = [{ width: 360, height: 780 }, { width: 1280, height: 860 }].filter((v) => !onlyWidth || v.width === onlyWidth);

const freeGb = () => `${(os.freemem() / 2 ** 30).toFixed(2)} GB`;
const log = (/** @type {string} */ s) => console.log(s);

/** @type {string[]} */
const failures = [];
let where = '';
/** Records a failed check and carries on, so one run reports every defect. */
function check(/** @type {unknown} */ cond, /** @type {string} */ msg) {
  if (!cond) {
    failures.push(`[${where}] ${msg}`);
    log(`  FAIL ${msg}`);
  }
}
async function step(/** @type {string} */ name, /** @type {() => Promise<void>} */ fn) {
  where = name;
  const before = failures.length;
  try {
    await fn();
  } catch (e) {
    const msg = e instanceof Error ? e.message.split('\n')[0] : String(e);
    failures.push(`[${name}] threw: ${msg}`);
    log(`  FAIL threw: ${msg}`);
  }
  log(`${failures.length === before ? 'ok  ' : 'FAIL'} ${name}`);
}

const readJson = (/** @type {string} */ file) => JSON.parse(fs.readFileSync(file, 'utf8'));

// ---------------------------------------------------------------- the export on disk

/** @param {string} dir @param {(file: string) => void} visit */
function walk(dir, visit) {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, visit);
    else visit(p);
  }
}

/** Layout of out/ and whether it is current. Returns the list of problems (empty when fine). */
function preflight() {
  /** @type {string[]} */
  const p = [];
  const need = (/** @type {string} */ rel) => { if (!fs.existsSync(path.join(OUT, rel))) p.push(`out/${rel} is missing`); };
  need('index.html');
  need('plugin/index.html');
  need('runs/index.html');
  need('404.html');
  need('icon.svg');
  need('favicon.ico');
  const dataDir = path.join(REPO, 'public', 'data');
  const dataFiles = fs.readdirSync(dataDir).filter((f) => f.endsWith('.json'));
  if (dataFiles.length === 0) p.push('public/data has no json files');
  for (const f of dataFiles) {
    need(`data/${f}`);
    const a = path.join(dataDir, f);
    const b = path.join(OUT, 'data', f);
    if (fs.existsSync(b) && !fs.readFileSync(a).equals(fs.readFileSync(b))) p.push(`out/data/${f} differs from public/data/${f}: the export is stale, run npm run build`);
  }
  if (fs.existsSync(path.join(OUT, 'data', 'runs.json'))) {
    for (const r of readJson(path.join(OUT, 'data', 'runs.json'))) need(`runs/${r.id}/index.html`);
  }
  for (const banned of ['sample-app', 'recordings', 'record', 'evals', 'test', 'scripts', 'plugin/hooks', 'docs']) {
    if (fs.existsSync(path.join(OUT, banned))) p.push(`out/${banned} must not be in the deployed output`);
  }
  // The export must be newer than every file the site is built from.
  const built = fs.existsSync(path.join(OUT, 'index.html')) ? fs.statSync(path.join(OUT, 'index.html')).mtimeMs : 0;
  let newest = { file: '', t: 0 };
  for (const d of ['app', 'components', 'lib', 'shared', 'plugin/gate', 'public/data']) {
    walk(path.join(REPO, d), (f) => {
      const t = fs.statSync(f).mtimeMs;
      if (t > newest.t) newest = { file: path.relative(REPO, f).replaceAll('\\', '/'), t };
    });
  }
  for (const f of ['next.config.ts', 'package.json']) {
    const t = fs.statSync(path.join(REPO, f)).mtimeMs;
    if (t > newest.t) newest = { file: f, t };
  }
  if (newest.t > built + 1000) p.push(`${newest.file} is newer than out/index.html: the export is stale, run npm run build`);
  return p;
}

// ---------------------------------------------------------------- a static server for out/

const TYPES = /** @type {Record<string, string>} */ ({
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.png': 'image/png', '.map': 'application/json',
});

/** The headers vercel.json sends, so the smoke proves the pages work under the same Content-Security-Policy. */
const SITE_HEADERS = /** @type {Record<string, string>} */ (Object.fromEntries(
  JSON.parse(fs.readFileSync(path.join(REPO, 'vercel.json'), 'utf8')).headers.flatMap((/** @type {{ headers: { key: string, value: string }[] }} */ h) => h.headers.map((x) => [x.key.toLowerCase(), x.value])),
));

function startServer() {
  const server = http.createServer((req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      const abs = path.resolve(OUT, rel);
      if (abs !== OUT && !abs.startsWith(OUT + path.sep)) { res.writeHead(403).end('forbidden'); return; }
      let file = abs;
      if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
      if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
        const body = fs.readFileSync(path.join(OUT, '404.html'));
        res.writeHead(404, { ...SITE_HEADERS, 'content-type': TYPES['.html'] }).end(body);
        return;
      }
      res.writeHead(200, { ...SITE_HEADERS, 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      res.writeHead(500).end(String(e));
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = /** @type {import('node:net').AddressInfo} */ (server.address());
      resolve({ server, base: `http://127.0.0.1:${addr.port}` });
    });
  });
}

// ---------------------------------------------------------------- page helpers

/** Collects console errors, page errors, failed requests and HTTP errors for one page. */
function watch(/** @type {import('playwright-core').Page} */ page, /** @type {string} */ label) {
  page.on('console', (m) => { if (m.type() === 'error') check(false, `${label}: console.error: ${m.text().slice(0, 200)}`); });
  page.on('pageerror', (e) => check(false, `${label}: uncaught error: ${String(e.message).slice(0, 200)}`));
  page.on('requestfailed', (r) => r.failure()?.errorText !== 'net::ERR_ABORTED' && check(false, `${label}: request failed: ${r.url()} (${r.failure()?.errorText})`));
  page.on('response', (r) => { if (r.status() >= 400) check(false, `${label}: HTTP ${r.status()} for ${r.url()}`); });
}

async function shot(/** @type {import('playwright-core').Page} */ page, /** @type {string} */ name) {
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: false });
}

/** scrollWidth must not exceed innerWidth. Names the widest offenders when it does. */
async function layout(/** @type {import('playwright-core').Page} */ page, /** @type {string} */ label, report = check) {
  const r = await page.evaluate(() => {
    const iw = window.innerWidth;
    const de = document.documentElement;
    /** @type {string[]} */
    const over = [];
    if (de.scrollWidth > iw || document.body.scrollWidth > iw) {
      for (const el of document.querySelectorAll('body *')) {
        const b = el.getBoundingClientRect();
        if (b.width > 0 && b.right > iw + 0.5) over.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]} right=${Math.round(b.right)}`);
        if (over.length >= 4) break;
      }
    }
    return { iw, sw: de.scrollWidth, bsw: document.body.scrollWidth, over };
  });
  report(r.sw <= r.iw && r.bsw <= r.iw, `${label}: scrollWidth ${r.sw}/${r.bsw} is wider than innerWidth ${r.iw}; offenders: ${r.over.join('; ')}`);
}

/** Text of every visible element must meet WCAG AA against its effective background (ignores gradients and images). */
async function contrast(/** @type {import('playwright-core').Page} */ page, /** @type {string} */ label, report = check) {
  const { bad, checked } = await page.evaluate(() => {
    /** @param {string} c @returns {number[] | null} */
    const parse = (c) => {
      const m = c.match(/^rgba?\(([^)]+)\)$/);
      if (!m) return null;
      const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
      return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
    };
    /** @param {number[]} top @param {number[]} under */
    const over = (top, under) => {
      const a = top[3];
      return [top[0] * a + under[0] * (1 - a), top[1] * a + under[1] * (1 - a), top[2] * a + under[2] * (1 - a), 1];
    };
    /** @param {number[]} c */
    const lum = (c) => {
      const f = (/** @type {number} */ v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
      return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
    };
    /** @param {Element} el */
    const background = (el) => {
      /** @type {number[][]} */
      const layers = [];
      for (let e = /** @type {Element | null} */ (el); e; e = e.parentElement) {
        const c = parse(getComputedStyle(e).backgroundColor);
        if (c && c[3] > 0) layers.push(c);
        if (c && c[3] === 1) break;
      }
      let base = [255, 255, 255, 1];
      for (const l of layers.reverse()) base = over(l, base);
      return base;
    };
    /** @type {string[]} */
    const out = [];
    const seen = new Set();
    let checked = 0;
    for (const el of document.body.querySelectorAll('*')) {
      if (!Array.from(el.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? '').trim().length > 0)) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || el.getClientRects().length === 0) continue;
      if (el.closest('[aria-hidden="true"], .sr-only, :disabled, [aria-disabled="true"], noscript, script, style')) continue;
      const box = el.getBoundingClientRect();
      if (box.width <= 1 || box.height <= 1) continue;
      const fg0 = parse(cs.color);
      if (!fg0) continue;
      const bg = background(el);
      const fg = over(fg0, bg);
      const l1 = lum(fg);
      const l2 = lum(bg);
      const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      checked++;
      const size = parseFloat(cs.fontSize);
      const large = size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700);
      if (ratio < (large ? 3 : 4.5)) {
        const key = `${cs.color}|${bg.join(',')}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(`"${(el.textContent ?? '').trim().slice(0, 30)}" <${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0]}> ${cs.color} on rgb(${bg.slice(0, 3).map(Math.round).join(',')}) = ${ratio.toFixed(2)}`);
      }
    }
    return { bad: out.slice(0, 8), checked };
  });
  report(checked >= 8, `${label}: the contrast scan looked at only ${checked} text elements`);
  report(bad.length === 0, `${label}: text below WCAG AA contrast: ${bad.join(' | ')}`);
}

/** Visible controls must be at least 44 px in both directions (see the design notes). */
async function tapTargets(/** @type {import('playwright-core').Page} */ page, /** @type {string} */ label, report = check) {
  const { small, checked } = await page.evaluate(() => {
    /** @type {string[]} */
    const out = [];
    let checked = 0;
    const sel = 'button, select, summary, input[type="text"], input[type="search"], textarea, header nav a, a.brand, [data-stage], [data-tape-row], label:has(input[type="checkbox"])';
    for (const el of document.querySelectorAll(sel)) {
      if (el.closest('.sr-only')) continue;
      const b = el.getBoundingClientRect();
      if (b.width === 0 || b.height === 0) continue;
      if (getComputedStyle(el).visibility === 'hidden') continue;
      checked++;
      if (b.height < 43.5 || b.width < 43.5) out.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 24)}" ${Math.round(b.width)}x${Math.round(b.height)}`);
    }
    return { small: out.slice(0, 8), checked };
  });
  report(checked >= 3, `${label}: the tap target scan looked at only ${checked} controls`);
  report(small.length === 0, `${label}: tap targets under 44 px: ${small.join(' | ')}`);
}

async function metaTags(/** @type {import('playwright-core').Page} */ page, /** @type {string} */ label) {
  const m = await page.evaluate(() => ({
    title: document.title,
    desc: /** @type {HTMLMetaElement | null} */ (document.querySelector('meta[name="description"]'))?.content ?? '',
    ogTitle: /** @type {HTMLMetaElement | null} */ (document.querySelector('meta[property="og:title"]'))?.content ?? '',
    ogDesc: /** @type {HTMLMetaElement | null} */ (document.querySelector('meta[property="og:description"]'))?.content ?? '',
    icons: [...document.querySelectorAll('link[rel~="icon"]')].map((l) => /** @type {HTMLLinkElement} */ (l).href),
    lang: document.documentElement.lang,
    h1: document.querySelectorAll('h1').length,
    viewport: /** @type {HTMLMetaElement | null} */ (document.querySelector('meta[name="viewport"]'))?.content ?? '',
  }));
  check(m.title.length > 3, `${label}: no document title`);
  check(m.desc.length > 20, `${label}: no meta description`);
  check(m.ogTitle.length > 3, `${label}: no og:title`);
  check(m.ogDesc.length > 20, `${label}: no og:description`);
  check(m.lang === 'en', `${label}: html lang is "${m.lang}"`);
  check(m.h1 === 1, `${label}: ${m.h1} h1 elements, expected 1`);
  check(m.viewport.includes('width=device-width'), `${label}: no viewport meta`);
  check(m.icons.length > 0, `${label}: no favicon link`);
  let svg = false;
  for (const icon of m.icons) {
    const r = await page.request.get(icon);
    check(r.status() === 200, `${label}: favicon ${icon} answers HTTP ${r.status()}`);
    if ((r.headers()['content-type'] ?? '').includes('svg')) svg = true;
  }
  if (m.icons.length > 0) check(svg, `${label}: no icon link is an svg`);
  const ico = await page.request.get(new URL('/favicon.ico', page.url()).href);
  check(ico.status() === 200 && (ico.headers()['content-type'] ?? '').includes('icon'), `${label}: /favicon.ico answers HTTP ${ico.status()} as ${ico.headers()['content-type'] ?? 'nothing'}`);
}

/** Keyboard: Tab from the top of the page, record every stop, and check each shows a focus ring. */
async function tabWalk(/** @type {import('playwright-core').Page} */ page, /** @type {number} */ max, /** @type {(stop: Record<string, string>) => boolean} */ done, report = check) {
  /** @type {Record<string, string>[]} */
  const stops = [];
  await page.evaluate(() => { /** @type {HTMLElement} */ (document.activeElement)?.blur?.(); window.scrollTo(0, 0); });
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab');
    const stop = await page.evaluate(() => {
      const el = /** @type {HTMLElement} */ (document.activeElement);
      if (!el || el === document.body) return null;
      const cs = getComputedStyle(el);
      return {
        tag: el.tagName.toLowerCase(), id: el.id, cls: String(el.className).split(' ')[0],
        preset: el.getAttribute('data-preset') ?? '', stage: el.getAttribute('data-stage') ?? '', action: el.getAttribute('data-action') ?? '',
        text: (el.textContent ?? '').trim().slice(0, 28),
        outlineStyle: cs.outlineStyle, outlineWidth: cs.outlineWidth,
      };
    });
    if (!stop) continue;
    stops.push(stop);
    if (done(stop)) break;
  }
  const noRing = stops.filter((s) => s.outlineStyle === 'none' || parseFloat(s.outlineWidth) < 2);
  report(noRing.length === 0, `keyboard focus is not visible on: ${noRing.slice(0, 4).map((s) => `${s.tag}#${s.id}.${s.cls} "${s.text}"`).join(' | ')}`);
  return stops;
}

/** Opens every <details> inside the stage panel, so text in collapsed file lists is rendered and readable. */
const openDetails = (/** @type {import('playwright-core').Page} */ page) => page.evaluate(() => {
  for (const d of document.querySelectorAll('main [data-panel] details')) /** @type {HTMLDetailsElement} */ (d).open = true;
});

const normal = (/** @type {string} */ s) => s.replace(/\s+/g, ' ').trim();

/** Waits for the bench verdict to show the given decision and rule. */
async function verdictIs(/** @type {import('playwright-core').Page} */ page, /** @type {string} */ decision, /** @type {string} */ rule) {
  try {
    await page.waitForFunction(([d, r]) => document.querySelector('[data-verdict]')?.getAttribute('data-verdict') === d && document.querySelector('[data-rule]')?.textContent === r, [decision, rule], { timeout: 5000 });
  } catch {
    const got = await page.evaluate(() => `${document.querySelector('[data-verdict]')?.getAttribute('data-verdict') ?? 'none'} ${document.querySelector('[data-rule]')?.textContent ?? ''}`);
    check(false, `verdict: expected ${decision} ${rule}, got ${got}`);
  }
}

// ---------------------------------------------------------------- expectations from the real data

const runsIndex = fs.existsSync(path.join(OUT, 'data', 'runs.json')) ? readJson(path.join(OUT, 'data', 'runs.json')) : [];
const homeData = fs.existsSync(path.join(OUT, 'data', 'home.json')) ? readJson(path.join(OUT, 'data', 'home.json')) : null;
const pluginData = fs.existsSync(path.join(OUT, 'data', 'plugin.json')) ? readJson(path.join(OUT, 'data', 'plugin.json')) : null;
/** @type {Record<string, any>} */
const runData = {};
for (const r of runsIndex) runData[r.id] = readJson(path.join(OUT, 'data', `${r.id}.json`));
const gateEvents = (/** @type {any} */ run) => run.events.filter((/** @type {any} */ e) => e.kind === 'gate');
const baseName = (/** @type {string} */ p) => p.split(/[\\/]/).pop() ?? p;

// ---------------------------------------------------------------- the checks, per viewport

/** @param {import('playwright-core').Browser} browser @param {string} base @param {{ width: number, height: number }} vp */
async function runViewport(browser, base, vp) {
  const tag = `${vp.width}px`;
  const wide = vp.width >= 1024;
  const context = await browser.newContext({ viewport: vp, deviceScaleFactor: 1 });
  const page = await context.newPage();
  watch(page, tag);

  // ---- home
  await step(`${tag} home: denied line selected, tape, reason`, async () => {
    await page.goto(`${base}/`);
    await page.waitForSelector('[data-tape] li[data-selected="true"]', { timeout: 8000 });
    await page.evaluate(() => document.fonts.ready);
    const blocked = homeData?.blocked;
    check(blocked, 'home.json has no blocked example');
    if (!blocked) return;
    const tapeRow = homeData.tape.find((/** @type {any} */ t) => t.eventIndex === blocked.eventIndex);
    check(await page.locator('[data-tape] li[data-selected="true"]').count() === 1, 'exactly one tape line must be selected');
    const sel = normal(await page.locator('[data-tape] li[data-selected="true"]').innerText());
    check(sel.includes('DENY') && sel.toLowerCase().includes(blocked.gateRow.rule), `selected line "${sel}" lacks DENY or ${blocked.gateRow.rule}`);
    check(tapeRow && sel.includes(baseName(tapeRow.target)), `selected line "${sel}" does not show ${tapeRow ? baseName(tapeRow.target) : '?'}`);
    check(await page.locator('[data-tape] ol > li').count() === homeData.tape.length, 'tape row count differs from home.json');
    check(await page.locator('[data-blocked-rule]').getAttribute('data-blocked-rule') === blocked.gateRow.rule, 'reason panel shows another rule');
    check(normal(await page.locator('[data-blocked-rule]').innerText()).includes(normal(blocked.gateRow.reason)), 'reason panel lacks the recorded reason text');
    check((await page.locator('body').innerText()).toLowerCase().includes('recorded run: the model\'s decisions and the gate\'s answers as stored'), 'tape label "Recorded run" missing');
    check(normal(await page.locator('h1').innerText()).startsWith('For a Claude Code team'), 'first line is not the purpose sentence');
    const inView = await page.evaluate(() => {
      const row = /** @type {HTMLElement} */ (document.querySelector('[data-tape] li[data-selected="true"]'));
      const box = /** @type {HTMLElement} */ (row.closest('[role="region"]'));
      const a = row.getBoundingClientRect();
      const b = box.getBoundingClientRect();
      return { inBox: a.top >= b.top - 1 && a.bottom <= b.bottom + 1, top: Math.round(a.top), innerHeight: window.innerHeight };
    });
    check(inView.inBox, 'the selected line is not scrolled into view inside the tape');
    if (wide) check(inView.top < inView.innerHeight, `the selected line starts at ${inView.top}px, below the first screen`);
    await shot(page, `${tag}-home`);
    if (wide && takeScreenshot) {
      // The README picture: first screen at 1280 px, taken before any click, with the denied line selected.
      await page.screenshot({ path: SCREENSHOT, fullPage: false });
    }
    await layout(page, 'home');
    await contrast(page, 'home');
    await tapTargets(page, 'home');
    await metaTags(page, 'home');
  });

  await step(`${tag} home: Try it yourself pre-fills the bench`, async () => {
    const blocked = homeData?.blocked;
    if (!blocked) return;
    await page.locator('[data-action="try-it"]').click();
    await verdictIs(page, 'deny', blocked.gateRow.rule);
    check(await page.locator('#bench-tool').inputValue() === blocked.gateRow.action.tool, 'bench tool is not the recorded one');
    check(await page.locator('#bench-path').inputValue() === (blocked.gateRow.action.paths[0] ?? ''), 'bench path is not the recorded one');
    check(await page.locator('[data-same]').getAttribute('data-same') === 'yes', 'the bench did not reproduce the recorded decision');
    check(await page.evaluate(() => document.activeElement?.id) === 'bench-h', 'focus did not move to the bench heading');
    check((await page.locator('#bench').innerText()).includes('snapshot the hook used'), 'the bench does not say its state is a recorded snapshot');
    await layout(page, 'home after Try it');
    await shot(page, `${tag}-home-tried`);
  });

  await step(`${tag} home: presets give the expected verdicts`, async () => {
    // Expected rules come from the acceptance criteria: nobody approved, edited after approval, git write.
    await page.locator('[data-preset="edit-before-approval"]').click();
    await verdictIs(page, 'deny', 'not-approved');
    check(await page.locator('#bench [data-lamp="held"]').count() > 0, 'HELD lamp not shown for an unapproved spec');
    await page.locator('[data-preset="edit-after-approval"]').click();
    await verdictIs(page, 'deny', 'approval-stale');
    check(await page.locator('#bench [data-lamp="stale"]').first().isVisible(), 'the stale preset does not show the STALE lamp');
    check((await page.locator('#bench [data-lamp="stale"]').first().innerText()).includes('STALE'), 'the stale lamp has no STALE label');
    await layout(page, 'stale preset');
    await shot(page, `${tag}-home-stale`);
    await page.locator('[data-preset="git-push"]').click();
    await verdictIs(page, 'deny', 'bash-git-write');
    await page.locator('details summary', { hasText: 'More cases' }).click();
    /** @type {Record<string, [string, string]>} */
    const more = {
      'write-pom': ['deny', 'protected-path'], 'dotdot-escape': ['deny', 'path-escape'], 'sed-i': ['deny', 'bash-not-allowlisted'],
      'ac-without-test': ['deny', 'tests-first'], 'test-spawns-process': ['deny', 'risky-test-content'],
      'git-diff-output': ['deny', 'bash-git-write'], 'mvnw-test': ['allow', 'allowed'],
    };
    for (const [id, [d, r]] of Object.entries(more)) {
      await page.locator(`[data-preset="${id}"]`).click();
      await verdictIs(page, d, r);
    }
    await layout(page, 'more cases');
  });

  await step(`${tag} home: over-limit input shows the error`, async () => {
    await page.locator('button', { hasText: 'Reset bench' }).click();
    const details = page.locator('details', { has: page.locator('summary', { hasText: 'Editors' }) });
    if (!(await details.evaluate((d) => /** @type {HTMLDetailsElement} */ (d).open))) await details.locator('summary').click();
    await page.locator('#bench-spec').fill('x'.repeat(20001));
    await page.waitForSelector('#bench-spec-err');
    const msg = await page.locator('#bench-spec-err').innerText();
    check(msg.includes('20,001') && msg.includes('20,000'), `over-limit message is "${msg}"`);
    check(await page.locator('#bench-spec').getAttribute('aria-invalid') === 'true', 'over-limit field is not aria-invalid');
    check((await details.locator('summary').innerText()).includes('too large'), 'the Editors summary does not flag the large field');
    await page.locator('button', { hasText: 'Evaluate' }).click();
    await page.waitForSelector('text=NOT EVALUATED', { timeout: 4000 });
    await layout(page, 'over-limit');
    await shot(page, `${tag}-home-overlimit`);
    await page.locator('#bench-spec').fill('');
    await page.waitForSelector('#bench-spec-err', { state: 'detached' });
  });

  await step(`${tag} home: load the overdue spec, approve, tests-first, allow`, async () => {
    if (!homeData?.featureOverdue) return;
    await page.locator('button', { hasText: 'Reset bench' }).click();
    await page.locator('button', { hasText: 'Load the feature-overdue spec' }).click();
    await page.waitForSelector('#bench [data-lamp="held"]');
    await page.locator('button', { hasText: 'Approve current text' }).click();
    await page.waitForSelector('#bench [data-lamp="clear"]', { timeout: 5000 });
    await page.locator('#bench-tool').selectOption('Write');
    await page.locator('#bench-path').fill('src/main/java/org/lanternst/toollib/loan/LoanService.java');
    await page.locator('button', { hasText: 'Evaluate' }).click();
    await verdictIs(page, 'deny', 'tests-first');
    const boxes = page.locator('#bench fieldset input[type="checkbox"]');
    const n = await boxes.count();
    check(n === homeData.featureOverdue.acIds.length, `${n} test toggles for ${homeData.featureOverdue.acIds.length} criteria`);
    for (let i = 0; i < n; i++) await boxes.nth(i).check();
    await page.locator('button', { hasText: 'Evaluate' }).click();
    await verdictIs(page, 'allow', 'allowed');
    await layout(page, 'approved bench');
    await contrast(page, 'bench with the overdue spec');
  });

  await step(`${tag} home: keyboard reaches presets, composer and the try button`, async () => {
    await page.goto(`${base}/`);
    await page.waitForSelector('[data-tape] li[data-selected="true"]');
    let sawPreset = false;
    let sawComposer = false;
    const stops = await tabWalk(page, 80, (s) => { sawPreset ||= s.preset !== ''; sawComposer ||= s.id === 'bench-tool' || s.id === 'bench-path'; return sawPreset && sawComposer; });
    check(stops[0]?.cls.includes('skip') || stops[0]?.text.startsWith('Skip'), `first Tab stop is "${stops[0]?.text}", not the skip link`);
    check(sawPreset, 'Tab never reached a preset button');
    check(sawComposer, 'Tab never reached the action composer');
    check(stops.some((s) => s.action === 'try-it'), 'Tab never reached "Try it yourself"');
  });

  // ---- runs list and client-side navigation
  await step(`${tag} runs: list, client navigation`, async () => {
    await page.goto(`${base}/`);
    await page.locator('header nav a', { hasText: 'Runs' }).click();
    await page.waitForURL('**/runs/');
    await page.waitForSelector('h2 a');
    const ids = await page.locator('h2 a').evaluateAll((as) => as.map((a) => /** @type {HTMLAnchorElement} */ (a).getAttribute('href')));
    check(JSON.stringify(ids) === JSON.stringify(runsIndex.map((/** @type {any} */ r) => `/runs/${r.id}/`)), `run links are ${JSON.stringify(ids)}`);
    const body = await page.locator('main').innerText();
    for (const r of runsIndex) check(body.includes(r.title) && body.includes(r.model), `runs list lacks ${r.id} title or model`);
    await layout(page, 'runs list');
    await contrast(page, 'runs list');
    await tapTargets(page, 'runs list');
    await metaTags(page, 'runs list');
    await shot(page, `${tag}-runs`);
    await page.locator('h2 a').first().click();
    await page.waitForSelector('[data-repro]');
    check(page.url().endsWith(`/runs/${runsIndex[0].id}/`), 'client navigation to the first run failed');
  });

  // ---- each run, every stage
  for (const r of runsIndex) {
    const run = runData[r.id];
    const rows = gateEvents(run);
    const rtag = `${tag} run ${r.id}`;

    await step(`${rtag}: opens, reproducible, every stage renders`, async () => {
      await page.goto(`${base}/runs/${r.id}/`);
      await page.waitForSelector('[data-repro]', { timeout: 8000 });
      await page.evaluate(() => document.fonts.ready);
      const repro = normal(await page.locator('[data-repro]').innerText());
      const want = `${rows.length} ${rows.length === 1 ? 'decision' : 'decisions'}, 0 differ`;
      check(repro.includes(want), `reproducibility line is "${repro}", expected "${want}"`);
      check(normal(await page.locator('h1').innerText()) === run.manifest.title, 'h1 is not the run title');
      check((await page.locator('body').innerText()).toLowerCase().includes('recorded model decisions, gate re-run live'), 'live label missing');
      const head = normal(await page.locator('main header').innerText());
      check(head.includes(run.manifest.model), 'header lacks the model');
      await layout(page, `${r.id} header`);
      await contrast(page, `${r.id} header`);
      await tapTargets(page, `${r.id} header`);
      await metaTags(page, `run ${r.id}`);

      if (!wide) {
        // On a phone the tape is the first stage, and one control takes the visitor to it from the top of the page.
        await page.locator('button[data-jump-tape]').click();
        const top = await page.locator('[data-panel="tape"]').first().evaluate((el) => el.getBoundingClientRect().top);
        check(top >= 0 && top < 700, `after "Go to the gate tape" the tape starts ${Math.round(top)} px from the top of the screen`);
        await page.evaluate(() => window.scrollTo(0, 0));
      }
      const stages = await page.locator('button[data-stage]').evaluateAll((bs) => bs.map((b) => b.getAttribute('data-stage') ?? ''));
      check(stages.length >= 11, `only ${stages.length} stage tabs: ${stages.join(',')}`);
      check(wide ? !stages.includes('tape') : stages.includes('tape'), wide ? 'the tape must be a column, not a tab, on wide screens' : 'the tape must be a tab on a phone');
      for (const id of stages) {
        await page.locator(`button[data-stage="${id}"]`).click();
        await page.waitForSelector(`[data-panel="${id}"]`, { timeout: 4000 });
        const text = normal(await page.locator(`main [data-panel="${id}"]`).first().innerText());
        check(text.length > 25, `stage ${id} renders only "${text}"`);
        check(await page.locator(`button[data-stage="${id}"]`).getAttribute('aria-current') === 'step', `stage ${id} is not marked current`);
        check(await page.evaluate(() => window.location.hash) === `#stage=${id}`, `stage ${id} did not set the address hash`);
        await layout(page, `${r.id} stage ${id}`);
        if (id !== 'tape') check(await page.locator('#panel-title').innerText() !== '', `stage ${id} has no heading`);
      }
      // Contrast on the stages with the most markup.
      for (const id of stages.filter((s) => ['diff', 'trace', 'spec', 'report'].includes(s))) {
        await page.locator(`button[data-stage="${id}"]`).click();
        await page.waitForSelector(`[data-panel="${id}"]`);
        await contrast(page, `${r.id} stage ${id}`);
      }
      await shot(page, `${tag}-run-${r.id}`);
    });

    await step(`${rtag}: gate tape, details, transcript, address link`, async () => {
      await page.goto(`${base}/runs/${r.id}/#stage=diff`);
      await page.waitForSelector('[data-repro]');
      // The page is prerendered, so [data-repro] exists before hydration reads the address. Wait for the stage, then check.
      const opened = await page.waitForFunction(() => document.querySelector('button[data-stage="diff"]')?.getAttribute('aria-current') === 'step', null, { timeout: 5000 }).then(() => true, () => false);
      check(opened, 'the #stage=diff address did not open the diff stage');
      if (!wide) await page.locator('button[data-stage="tape"]').click();
      await page.waitForSelector('[data-tape-row]');
      check(await page.locator('[data-tape-row]').count() === rows.length, `tape shows ${await page.locator('[data-tape-row]').count()} rows, run has ${rows.length}`);
      const denied = rows.filter((/** @type {any} */ e) => e.gate.decision === 'deny').length;
      const tapeHead = normal(await page.locator('main [data-panel="tape"], aside[data-panel="tape"]').first().innerText());
      check(tapeHead.includes(`${rows.length} calls, ${denied} denied`), `tape header lacks "${rows.length} calls, ${denied} denied"`);
      await page.locator('[data-tape-row]').first().click();
      await page.waitForSelector('[data-tape-detail]');
      check((await page.locator('[data-tape-detail]').innerText()).toLowerCase().includes('reason the agent saw'), 'tape detail lacks the reason');
      await layout(page, `${r.id} tape detail`);
      await contrast(page, `${r.id} tape`);
      const deniedRow = rows.findIndex((/** @type {any} */ e) => e.gate.decision === 'deny');
      if (deniedRow >= 0) {
        await page.locator('[data-tape-row]').nth(deniedRow).click();
        const detail = await page.locator('[data-tape-detail]').innerText();
        check(detail.includes(rows[deniedRow].gate.rule) && detail.includes('DENY'), 'detail of a denied call lacks DENY or the rule id');
        check(normal(detail).includes(normal(rows[deniedRow].gate.reason).slice(0, 60)), 'detail of a denied call lacks the recorded reason');
      }
      // Recording details and transcript.
      if (!wide) await page.locator('button[data-stage="request"]').click();
      await page.locator('details[data-details] summary').click();
      await page.locator('button', { hasText: 'Show transcript' }).click();
      await page.waitForSelector('ol[aria-label="Recorded events"] li');
      check(await page.locator('ol[aria-label="Recorded events"] li').count() === run.events.length, 'transcript length differs from the run');
      await layout(page, `${r.id} transcript`);
      await contrast(page, `${r.id} recording details`);
    });

    await step(`${rtag}: keyboard reaches stage tabs and activates one`, async () => {
      await page.goto(`${base}/runs/${r.id}/`);
      await page.waitForSelector('[data-repro]');
      const stops = await tabWalk(page, 90, (s) => s.stage !== '');
      const hit = stops.find((s) => s.stage !== '');
      check(hit, 'Tab never reached a stage tab');
      if (!hit) return;
      const first = await page.locator('button[data-stage][aria-current="step"]').getAttribute('data-stage');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Enter');
      const cur = await page.locator('button[data-stage][aria-current="step"]').getAttribute('data-stage');
      check(cur !== first, `Enter on the second stage tab left "${cur}" current`);
    });

    const deniedRule = rows.find((/** @type {any} */ e) => e.gate.decision === 'deny' && e.gate.rule !== 'allowed')?.gate.rule;
    if (deniedRule) {
      await step(`${rtag}: switching off ${deniedRule} shows differing rows as simulation`, async () => {
        await page.goto(`${base}/runs/${r.id}/`);
        await page.waitForSelector('[data-repro]');
        await page.locator('details[data-rules] summary').click();
        check((await page.locator('details[data-rules] summary').innerText()).includes('what-if simulation'), 'the rules disclosure is not labelled what-if simulation');
        await page.locator(`input[data-rule="${deniedRule}"]`).uncheck();
        const notice = page.locator('[role="status"]', { hasText: 'decisions differ' });
        await notice.waitFor({ timeout: 5000 });
        const note = normal(await notice.innerText());
        const m = /What-if simulation, not verification: (\d+) of (\d+) decisions differ/.exec(note);
        check(m && Number(m[1]) >= 1, `no differing decision after switching off ${deniedRule}: ${m?.[0]}`);
        check(m && Number(m[2]) === rows.length, `what-if total ${m?.[2]} is not ${rows.length}`);
        if (!wide) await page.locator('button[data-stage="tape"]').click();
        const differs = await page.locator('[data-tape-row]', { hasText: 'recorded' }).count();
        check(differs >= 1, 'no tape row says "recorded ... live ..." after switching a rule off');
        check(normal(await page.locator('[data-repro]').innerText()).includes('0 differ'), 'the base reproducibility line changed when a rule was switched off in a simulation');
        await layout(page, `${r.id} what-if`);
        await page.locator('button', { hasText: 'Switch all rules back on' }).click();
        await notice.waitFor({ state: 'detached', timeout: 5000 });
      });
    } else {
      log(`note ${rtag}: no denied call, so no rule-off check`);
    }
  }

  // ---- plugin page
  await step(`${tag} plugin page`, async () => {
    await page.goto(`${base}/plugin/`);
    await page.waitForSelector('#model-eval');
    const body = await page.locator('main').innerText();
    for (const rule of pluginData.rules) check(body.includes(rule.id), `plugin page lacks rule ${rule.id}`);
    for (const k of pluginData.skills) check(body.includes(k.name), `plugin page lacks skill ${k.name}`);
    check(body.includes(`${pluginData.gateEval.passed}`) && body.includes(`${pluginData.gateEval.total}`), 'plugin page lacks the gate eval counts');
    if (!pluginData.modelEval) check(/No model eval result file yet/.test(body), 'with no model eval, the page must say so');
    else {
      // The real result file: the page must carry its model, date and every attempt's verdict, so nothing is hidden.
      const ev = pluginData.modelEval;
      check(body.includes(ev.model) && body.includes(ev.date), 'the model eval section lacks the model or the date');
      const attempts = ev.cases.flatMap((/** @type {{attempts: {verdict: string}[]}} */ c) => c.attempts);
      const rows = await page.locator('section[aria-labelledby="model-eval"]').locator('table tbody tr, ul[aria-label] > li').count();
      check(rows === attempts.length, `the model eval shows ${rows} attempt rows, the result file has ${attempts.length}`);
      for (const v of new Set(attempts.map((/** @type {{verdict: string}} */ a) => a.verdict))) check(body.includes(v), `the model eval section lacks the verdict ${v}`);
    }
    check(!/\d\s?%/.test(body.split('Model eval')[1] ?? ''), 'a percentage appears in the model eval section');
    await layout(page, 'plugin');
    await contrast(page, 'plugin');
    await tapTargets(page, 'plugin');
    await metaTags(page, 'plugin');
    await shot(page, `${tag}-plugin`);
  });

  await context.close();
}

// ---------------------------------------------------------------- 404, reduced motion, XSS

/** @param {import('playwright-core').Browser} browser @param {string} base */
async function runOnce(browser, base) {
  await step('404 page', async () => {
    const ctx = await browser.newContext({ viewport: { width: 360, height: 700 } });
    const page = await ctx.newPage();
    const res = await page.goto(`${base}/no-such-page/`);
    check(res?.status() === 404, `missing page answered HTTP ${res?.status()}`);
    check((await page.locator('main').innerText()).length > 10, 'the not-found page is empty');
    await layout(page, '404');
    await ctx.close();
  });

  // The detectors above must be able to fail. Each is pointed at a page with one planted fault and has to report it.
  await step('detectors catch planted faults (controls)', async () => {
    const ctx = await browser.newContext({ viewport: { width: 360, height: 700 } });
    const page = await ctx.newPage();
    /** @param {string} name @param {string} html @param {(page: import('playwright-core').Page, report: (c: unknown, m: string) => void) => Promise<void>} run */
    const control = async (name, html, run) => {
      await page.setContent(`<!doctype html><html lang="en"><body style="margin:0;background:#fff;color:#000">${html}</body></html>`);
      /** @type {string[]} */
      const found = [];
      await run(page, (c, m) => { if (!c) found.push(m); });
      check(found.length > 0, `control: the ${name} check did not report a planted fault`);
    };
    await control('scrollWidth', '<main><div style="width:900px;height:20px;background:#ccc">wide</div></main>', (p, report) => layout(p, 'control', report));
    const para = Array.from({ length: 12 }, (_, i) => `<p style="color:#aaa">light grey text number ${i}</p>`).join('');
    await control('contrast', `<main>${para}</main>`, (p, report) => contrast(p, 'control', report));
    await control('tap target', '<main><button>a</button><button>b</button><button>c</button></main>', (p, report) => tapTargets(p, 'control', report));
    await control('focus ring', '<main><style>button:focus,button:focus-visible{outline:none}</style><button style="min-height:44px">one</button></main>', (p, report) => tabWalk(p, 3, () => false, report).then(() => undefined));
    // And the counterpart: a clean page passes all four, so the controls are not just always failing.
    await page.setContent('<!doctype html><html lang="en"><body style="margin:0"><style>:focus-visible{outline:3px solid #06c}</style><main><p style="color:#000">one two three four five six seven eight</p><p>nine</p><p>ten</p><p>eleven</p><p>twelve</p><p>thirteen</p><p>fourteen</p><p>fifteen</p><button style="min-width:44px;min-height:44px">a</button><button style="min-width:44px;min-height:44px">b</button><button style="min-width:44px;min-height:44px">c</button></main></body></html>');
    /** @type {string[]} */
    const bad = [];
    const rep = (/** @type {unknown} */ c, /** @type {string} */ m) => { if (!c) bad.push(m); };
    await layout(page, 'clean', rep);
    await contrast(page, 'clean', rep);
    await tapTargets(page, 'clean', rep);
    await tabWalk(page, 3, () => false, rep);
    check(bad.length === 0, `control: a clean page was flagged: ${bad.join(' | ')}`);
    await ctx.close();
  });

  await step('reduced motion is respected', async () => {
    for (const mode of /** @type {const} */ (['reduce', 'no-preference'])) {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, reducedMotion: mode });
      const page = await ctx.newPage();
      watch(page, `motion ${mode}`);
      await page.goto(`${base}/`);
      await page.waitForSelector('[data-tape] li[data-selected="true"]');
      await page.locator('[data-preset="edit-after-approval"]').click();
      await verdictIs(page, 'deny', 'approval-stale');
      const m = await page.evaluate(() => {
        const secs = (/** @type {string} */ s) => Math.max(0, ...s.split(',').map((x) => (x.trim().endsWith('ms') ? parseFloat(x) / 1000 : parseFloat(x) || 0)));
        let maxTransition = 0;
        let maxAnimation = 0;
        let fadeMax = 0;
        let fadeCount = 0;
        for (const el of document.querySelectorAll('body *')) {
          const cs = getComputedStyle(el);
          maxTransition = Math.max(maxTransition, secs(cs.transitionDuration));
          if (cs.animationName !== 'none') maxAnimation = Math.max(maxAnimation, secs(cs.animationDuration));
          if (el.classList.contains('fade')) { fadeCount++; fadeMax = Math.max(fadeMax, secs(cs.transitionDuration)); }
        }
        return { maxTransition, maxAnimation, fadeMax, fadeCount, smooth: getComputedStyle(document.documentElement).scrollBehavior };
      });
      if (mode === 'reduce') {
        check(m.maxTransition === 0, `reduced motion: a transition of ${m.maxTransition}s remains`);
        check(m.maxAnimation === 0, `reduced motion: an animation of ${m.maxAnimation}s remains`);
        check(m.smooth !== 'smooth', 'reduced motion: smooth scrolling is on');
      } else {
        check(m.fadeCount > 0 && m.fadeMax > 0 && m.fadeMax <= 0.121, `no-preference: lamp fade is ${m.fadeMax}s over ${m.fadeCount} elements, expected 0.12s`);
      }
      await ctx.close();
    }
  });
}

/** Deep copy that rewrites every string through f(key, value). @param {unknown} v @param {(key: string, s: string) => string} f @param {string} [key] @returns {any} */
function rewrite(v, f, key = '') {
  if (typeof v === 'string') return f(key, v);
  if (Array.isArray(v)) return v.map((x) => rewrite(x, f, key));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, rewrite(x, f, k)]));
  return v;
}

/** Fields that are free text in the run files. Ids, kinds, hashes, rule ids and paths are left alone. */
const FREE_TEXT = new Set(['text', 'title', 'why', 'reason', 'output', 'description', 'name', 'method', 'class', 'stdout', 'label', 'note', 'summary', 'content', 'question', 'proposed', 'ticket', 'spec', 'acceptance', 'answers', 'design', 'tasks', 'message']);

/** @param {import('playwright-core').Browser} browser @param {string} base */
async function runXss(browser, base) {
  const fixture = readJson(path.join(REPO, 'test', 'fixtures', 'xss', 'payload.json'));
  const P = fixture.strings.join(' ');
  const LIT = fixture.literal;
  const plant = (/** @type {string} */ s) => `${s}\n${P}`;

  /** @param {any} run */
  const plantRun = (run) => {
    const copy = structuredClone(run);
    copy.manifest = rewrite(copy.manifest, (k, s) => (['title', 'why'].includes(k) ? `${s} ${P}` : s));
    copy.manifest.notes = [...copy.manifest.notes, P];
    copy.events = copy.events.map((/** @type {any} */ e) => {
      const out = rewrite(e, (k, s) => (['text', 'output', 'reason', 'stdout'].includes(k) ? plant(s) : s));
      if (out.kind === 'tool_use' && out.input && typeof out.input === 'object') out.input = { ...out.input, note: P };
      return out;
    });
    copy.files = rewrite(copy.files, (k, s) => (FREE_TEXT.has(k) ? plant(s) : s));
    // Parsed panels only show lines that parse, so add one of each.
    if (typeof copy.files.spec === 'string') copy.files.spec += `\n- R-99 [functional] ${P}\n- Q-99 [OPEN] ${P} | proposed: ${P}\n- A-99 ${P}\n`;
    if (typeof copy.files.acceptance === 'string') copy.files.acceptance += `\n## AC-99 (covers R-99)\n- Given ${P}\n- When ${P}\n- Then ${P}\n`;
    if (typeof copy.files.tasks === 'string') copy.files.tasks += `\n- [ ] T99 (AC-99) ${P}\n`;
    copy.files.diff += `\n--- a/Planted.java\n+++ b/Planted.java\n@@ -0,0 +1 @@\n+${P}\n`;
    copy.files.testSources = { ...copy.files.testSources, 'src/test/java/Planted.java': P };
    return copy;
  };

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await ctx.route('**/data/*.json', async (route) => {
    const name = path.basename(new URL(route.request().url()).pathname, '.json');
    const file = path.join(OUT, 'data', `${name}.json`);
    if (!fs.existsSync(file)) { await route.continue(); return; }
    let data = readJson(file);
    if (name === 'home') {
      data = rewrite(data, (k, s) => (['reason', 'target', 'spec', 'acceptance'].includes(k) ? `${s} ${P}` : s));
    } else if (name === 'plugin') {
      data = rewrite(data, (k, s) => (['description', 'title'].includes(k) ? `${s} ${P}` : s));
      data.limits = data.limits.map((/** @type {string} */ l) => `${l} ${P}`);
      data.modelEval = fixture.modelEval;
    } else if (name === 'runs') {
      data = rewrite(data, (k, s) => (['title', 'why', 'label'].includes(k) ? `${s} ${P}` : s));
    } else if (runData[name]) {
      data = plantRun(data);
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
  });
  const page = await ctx.newPage();
  watch(page, 'xss');
  page.on('dialog', (d) => { check(false, `xss: a dialog opened: ${d.message()}`); void d.dismiss(); });

  /** No injected element, no script ran, and (when asked) the literal text is visible. */
  const clean = async (/** @type {string} */ surface, /** @type {boolean} */ mustShow = true) => {
    const r = await page.evaluate((lit) => ({
      ran: /** @type {any} */ (window).__xss,
      injected: document.querySelectorAll('main img[src="x"], main svg[onload], main [onerror], main [onload], main script').length,
      shown: document.body.innerText.includes(lit),
    }), LIT);
    check(r.ran === undefined, `xss: ${surface}: window.__xss was set to ${r.ran}: planted script ran`);
    check(r.injected === 0, `xss: ${surface}: ${r.injected} injected elements in the DOM`);
    if (mustShow) check(r.shown, `xss: ${surface}: the planted text is not shown literally, so this surface was not exercised`);
  };

  await step('xss: the detector sees a planted script when the page does use innerHTML (control)', async () => {
    const control = await ctx.newPage();
    await control.setContent('<main id="m"></main>');
    await control.evaluate((payload) => { /** @type {HTMLElement} */ (document.getElementById('m')).innerHTML = payload; }, P);
    await control.waitForFunction(() => /** @type {any} */ (window).__xss !== undefined, null, { timeout: 5000 }).catch(() => undefined);
    const r = await control.evaluate(() => ({
      ran: /** @type {any} */ (window).__xss,
      injected: document.querySelectorAll('main img[src="x"], main svg[onload], main [onerror], main [onload], main script').length,
    }));
    check(r.ran !== undefined && r.injected > 0, `control: innerHTML with the payload gave ran=${r.ran} injected=${r.injected}; the detector would miss a real injection`);
    await control.close();
  });

  await step('xss: home tape, reason and bench', async () => {
    await page.goto(`${base}/`);
    await page.waitForSelector('[data-tape] li[data-selected="true"]');
    await clean('home');
    await page.locator('[data-action="try-it"]').click();
    await verdictIs(page, 'deny', homeData.blocked.gateRow.rule);
    await clean('home after Try it', false);
    await page.locator('button', { hasText: 'Load the feature-overdue spec' }).click();
    check((await page.locator('#bench-spec').inputValue()).includes(LIT), 'xss: the planted text did not reach the spec editor');
    await clean('home spec editor', false);
  });
  await step('xss: runs list', async () => {
    await page.goto(`${base}/runs/`);
    await page.waitForSelector('h2 a');
    await clean('runs list');
  });
  for (const id of Object.keys(runData)) {
    await step(`xss: run ${id}, every stage, tape and transcript`, async () => {
      await page.goto(`${base}/runs/${id}/`);
      await page.waitForSelector('[data-repro]');
      await clean(`${id} header`);
      const stages = await page.locator('button[data-stage]').evaluateAll((bs) => bs.map((b) => b.getAttribute('data-stage') ?? ''));
      /** @type {string[]} */
      const silent = [];
      for (const s of stages) {
        await page.locator(`button[data-stage="${s}"]`).click();
        await openDetails(page);
        const panel = await page.locator('main [data-panel]').first().innerText();
        await clean(`${id} stage ${s}`, false);
        if (!panel.includes(LIT) && panel.length >= 60) silent.push(s);
      }
      log(`  note ${id}: stages that show no planted text: ${silent.join(', ') || 'none'}`);
      await page.locator('[data-tape-row]').first().click();
      await clean(`${id} tape detail`, false);
      await page.locator('details[data-details] summary').click();
      await page.locator('button', { hasText: 'Show transcript' }).click();
      await page.waitForSelector('ol[aria-label="Recorded events"] li');
      await clean(`${id} transcript`);
    });
  }
  await step('xss: feature-overdue stages built from free text show it literally', async () => {
    if (!runData['feature-overdue']) return;
    await page.goto(`${base}/runs/feature-overdue/`);
    await page.waitForSelector('[data-repro]');
    for (const s of ['request', 'questions', 'answers', 'spec', 'design', 'tasks', 'tests', 'diff']) {
      await page.locator(`button[data-stage="${s}"]`).click();
      await openDetails(page);
      const t = await page.locator('main [data-panel]').first().innerText();
      check(t.includes(LIT), `xss: stage ${s} did not show the planted text literally`);
    }
  });
  await step('xss: plugin page and model eval table', async () => {
    await page.goto(`${base}/plugin/`);
    await page.waitForSelector('#model-eval');
    await page.waitForFunction(() => document.body.innerText.includes('Fixture case'));
    await clean('plugin');
    check((await page.locator('main').innerText()).includes('Fixture note'), 'xss: the planted model eval note is not shown');
  });
  await ctx.close();
}

// ---------------------------------------------------------------- main

async function main() {
  log(`smoke: free RAM before: ${freeGb()}`);
  const problems = preflight();
  if (problems.length > 0) {
    for (const p of problems) log(`preflight: ${p}`);
    log(`smoke: free RAM after: ${freeGb()}`);
    process.exit(2);
  }
  log(`preflight ok: out/ has index, plugin, ${runsIndex.length} run pages and data, and none of the excluded folders`);
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const { server, base } = /** @type {{ server: http.Server, base: string }} */ (await startServer());
  /** @type {import('playwright-core').Browser | undefined} */
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    log(`chrome ${browser.version()}; serving out/ at ${base}; free RAM: ${freeGb()}`);
    for (const vp of VIEWPORTS) await runViewport(browser, base, vp);
    await runOnce(browser, base);
    await runXss(browser, base);
  } catch (e) {
    failures.push(`[smoke] could not finish: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await browser?.close().catch(() => {});
    server.closeAllConnections();
    await new Promise((r) => server.close(() => r(undefined)));
    log(`smoke: free RAM after: ${freeGb()}`);
  }
  if (failures.length > 0) {
    log(`\nsmoke: ${failures.length} failure(s)`);
    for (const f of failures) log(` - ${f}`);
    process.exit(1);
  }
  log(`\nsmoke: all checks passed at ${VIEWPORTS.map((v) => v.width).join(' and ')} px${takeScreenshot && VIEWPORTS.some((v) => v.width >= 1024) ? '; screenshot written to docs/screenshot.png' : ''}`);
}

await main();
