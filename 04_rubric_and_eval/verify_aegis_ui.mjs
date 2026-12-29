#!/usr/bin/env node
/**
 * verify_aegis_ui.mjs — Complete 22-criterion visual, functional & quantitative Playwright + pngjs
 * evaluator for AegisDock (ClawHunt Order #10180).
 *
 * Usage:
 *   node 04_rubric_and_eval/verify_aegis_ui.mjs [--dist 03_reference_solution/dist] [--out 04_rubric_and_eval/eval_artifacts]
 * Output:
 *   <out>/eval_report.json (passed === 22 && failed === 0),
 *   <out>/aegis_docking_1440.png, <out>/aegis_carrier_boss_1440.png, plus intermediate check PNGs.
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runSimChecks, evaluateBossVisualClearance } from './verify_aegis_sim.mjs';

const EVAL_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(EVAL_DIR, '..');
const SOL = path.join(ROOT, '03_reference_solution');
const INPUTS = path.join(ROOT, '02_inputs');

const requireSol = createRequire(path.join(SOL, 'package.json'));
const { chromium } = requireSol('playwright-core');
const { PNG } = requireSol('pngjs');

const catalog = JSON.parse(fs.readFileSync(path.join(INPUTS, 'module_catalog.json'), 'utf8'));
const waves = JSON.parse(fs.readFileSync(path.join(INPUTS, 'carrier_waves.json'), 'utf8'));
const rubric = JSON.parse(fs.readFileSync(path.join(EVAL_DIR, 'rubric.json'), 'utf8'));

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const k = argv[i].slice(2);
      if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) out[k] = argv[++i];
      else out[k] = true;
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const DIST = path.resolve(args.dist || path.join(SOL, 'dist'));
const OUT = path.resolve(args.out || path.join(EVAL_DIR, 'eval_artifacts'));
fs.mkdirSync(OUT, { recursive: true });

if (!fs.existsSync(path.join(DIST, 'index.html'))) {
  console.error(`Missing built dist at ${DIST}. Run 'npm run build' in 03_reference_solution first.`);
  process.exit(2);
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};

function startServer(dir) {
  const abs = path.resolve(dir);
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      let rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
      if (!rel || rel.endsWith('/')) rel += 'index.html';
      const target = path.resolve(abs, rel);
      if (!target.startsWith(abs) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(target)] || 'application/octet-stream' });
      fs.createReadStream(target).pipe(res);
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}/` }));
  });
}

function findBrowser() {
  const c = [
    process.env.PLAYWRIGHT_CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  ].filter(Boolean);
  return c.find((p) => fs.existsSync(p));
}

const r4 = (v) => Number(Number(v).toFixed(4));
const toRelPosix = (p) => path.relative(ROOT, p).replaceAll('\\', '/');
const loadPng = (f) => PNG.sync.read(fs.readFileSync(f));

/** Find the dominant (mode) RGB color inside an optional box using 4-level quantization. */
function dominantRgb(p, box = null, stride = 4) {
  const x0 = box ? Math.max(0, Math.floor(box.x)) : Math.min(6, Math.floor(p.width / 8));
  const y0 = box ? Math.max(0, Math.floor(box.y)) : Math.min(6, Math.floor(p.height / 8));
  const x1 = box ? Math.min(p.width, Math.ceil(box.x + box.w)) : Math.max(x0 + 1, p.width - 6);
  const y1 = box ? Math.min(p.height, Math.ceil(box.y + box.h)) : Math.max(y0 + 1, p.height - 6);
  const counts = new Map();
  let bestKey = 0;
  let bestCount = -1;
  for (let y = y0; y < y1; y += stride) {
    for (let x = x0; x < x1; x += stride) {
      const i = (y * p.width + x) * 4;
      const qr = p.data[i] >> 2;
      const qg = p.data[i + 1] >> 2;
      const qb = p.data[i + 2] >> 2;
      const key = (qr << 12) | (qg << 6) | qb;
      const c = (counts.get(key) || 0) + 1;
      counts.set(key, c);
      if (c > bestCount) { bestCount = c; bestKey = key; }
    }
  }
  return [((bestKey >> 12) & 63) * 4 + 2, ((bestKey >> 6) & 63) * 4 + 2, (bestKey & 63) * 4 + 2];
}

function pngCoverage(file) {
  const p = loadPng(file);
  const d = p.data;
  const bg = dominantRgb(p, null, 4);
  let nonBg = 0;
  let nonBlack = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i] + d[i + 1] + d[i + 2] > 18) nonBlack++;
    if (Math.abs(d[i] - bg[0]) + Math.abs(d[i + 1] - bg[1]) + Math.abs(d[i + 2] - bg[2]) > 18) nonBg++;
  }
  const n = p.width * p.height;
  return { width: p.width, height: p.height, sampledBg: bg, nonBgRatio: r4(nonBg / n), nonBlackRatio: r4(nonBlack / n) };
}

function pngDiffRatio(fileA, fileB, box = null) {
  const A = loadPng(fileA);
  const B = loadPng(fileB);
  if (A.width !== B.width || A.height !== B.height) {
    throw new Error(`PNG dimension mismatch: ${A.width}x${A.height} vs ${B.width}x${B.height}`);
  }
  const x0 = box ? Math.max(0, Math.floor(box.x)) : 0;
  const y0 = box ? Math.max(0, Math.floor(box.y)) : 0;
  const x1 = box ? Math.min(A.width, Math.ceil(box.x + box.w)) : A.width;
  const y1 = box ? Math.min(A.height, Math.ceil(box.y + box.h)) : A.height;
  let diff = 0;
  let n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * A.width + x) * 4;
      const delta = Math.abs(A.data[i] - B.data[i]) + Math.abs(A.data[i + 1] - B.data[i + 1]) + Math.abs(A.data[i + 2] - B.data[i + 2]);
      if (delta > 14) diff++;
      n++;
    }
  }
  return n ? r4(diff / n) : 0;
}

function countColorPixels(file, box, pred) {
  const p = loadPng(file);
  const x0 = Math.max(0, Math.floor(box.x));
  const y0 = Math.max(0, Math.floor(box.y));
  const x1 = Math.min(p.width, Math.ceil(box.x + box.w));
  const y1 = Math.min(p.height, Math.ceil(box.y + box.h));
  let hits = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * p.width + x) * 4;
      if (pred(p.data[i], p.data[i + 1], p.data[i + 2])) hits++;
    }
  }
  return hits;
}

function meanRgb(file, box) {
  const p = loadPng(file);
  const x0 = Math.max(0, Math.floor(box.x));
  const y0 = Math.max(0, Math.floor(box.y));
  const x1 = Math.min(p.width, Math.ceil(box.x + box.w));
  const y1 = Math.min(p.height, Math.ceil(box.y + box.h));
  let r = 0; let g = 0; let b = 0; let n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * p.width + x) * 4;
      r += p.data[i]; g += p.data[i + 1]; b += p.data[i + 2]; n++;
    }
  }
  return n ? { r: r4(r / n), g: r4(g / n), b: r4(b / n) } : { r: 0, g: 0, b: 0 };
}

function patchEdgeEnergy(file, box) {
  const p = loadPng(file);
  const x0 = Math.max(1, Math.floor(box.x));
  const y0 = Math.max(1, Math.floor(box.y));
  const x1 = Math.min(p.width - 1, Math.ceil(box.x + box.w));
  const y1 = Math.min(p.height - 1, Math.ceil(box.y + box.h));
  const lum = (x, y) => {
    const i = (y * p.width + x) * 4;
    return 0.299 * p.data[i] + 0.587 * p.data[i + 1] + 0.114 * p.data[i + 2];
  };
  let sum = 0;
  let n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const gx = Math.abs(lum(x + 1, y) - lum(x - 1, y));
      const gy = Math.abs(lum(x, y + 1) - lum(x, y - 1));
      sum += gx + gy;
      n++;
    }
  }
  return n ? r4(sum / n) : 0;
}

function regionDensity(file, box) {
  const p = loadPng(file);
  const x0 = Math.max(0, Math.floor(box.x));
  const y0 = Math.max(0, Math.floor(box.y));
  const x1 = Math.min(p.width, Math.ceil(box.x + box.w));
  const y1 = Math.min(p.height, Math.ceil(box.y + box.h));
  const bg = dominantRgb(p, { x: x0 + 2, y: y0 + 2, w: Math.max(1, x1 - x0 - 4), h: Math.max(1, y1 - y0 - 4) }, 1);
  let active = 0; let n = 0;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * p.width + x) * 4;
      if (Math.abs(p.data[i] - bg[0]) + Math.abs(p.data[i + 1] - bg[1]) + Math.abs(p.data[i + 2] - bg[2]) > 24) active++;
      n++;
    }
  }
  return n ? r4(active / n) : 0;
}

const results = new Map();
function record(id, passed, metrics) {
  const meta = rubric.criteria.find((c) => c.id === id);
  if (!meta) throw new Error(`Unknown rubric criterion: ${id}`);
  results.set(id, { id, category: meta.category, title: meta.title, passed: Boolean(passed), metrics });
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${id}  ${meta.title}`);
}

// -----------------------------------------------------------------------------------------------
// Part 1: Run headless sim assertions
// -----------------------------------------------------------------------------------------------
console.log('== Part 1: headless AegisDock simulation checks');
const simReport = runSimChecks();
fs.writeFileSync(path.join(OUT, 'sim_report.json'), JSON.stringify(simReport, null, 2) + '\n', 'utf8');
record('Q1', simReport.checks.Q1.passed, simReport.checks.Q1.metrics);
record('Q2', simReport.checks.Q2.passed, simReport.checks.Q2.metrics);
record('Q6', simReport.checks.Q6.passed, simReport.checks.Q6.metrics);

// -----------------------------------------------------------------------------------------------
// Part 2: Headless Browser Verification
// -----------------------------------------------------------------------------------------------
console.log('== Part 2: Playwright browser verification');
const { server, url } = await startServer(DIST);
const origin = new URL(url).origin;
const executablePath = findBrowser();
const browser = await chromium.launch({
  headless: true,
  executablePath,
  args: ['--autoplay-policy=no-user-gesture-required', '--force-device-scale-factor=1', '--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
});
const browserVersion = `chromium/${browser.version()}`;

const consoleErrors = [];
const pageErrors = [];
const httpErrors = [];
const allRequests = [];

try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('request', (r) => allRequests.push(r.url()));
  page.on('response', (r) => { if (r.status() >= 400) httpErrors.push({ url: r.url(), status: r.status() }); });
  page.on('requestfailed', (r) => httpErrors.push({ url: r.url(), status: 'failed', error: r.failure()?.errorText }));

  const shot = async (name) => { const f = path.join(OUT, name); await page.screenshot({ path: f, fullPage: false }); return f; };
  const api = (fn, arg) => page.evaluate(fn, arg);
  const stateOf = () => page.evaluate(() => window.__AEGIS_STATE__);
  const toScreen = async (wx, wy) => {
    const v = page.viewportSize();
    const sc = Math.min(v.width / catalog.arena.width, v.height / catalog.arena.height);
    const ox = (v.width - catalog.arena.width * sc) / 2;
    const oy = (v.height - catalog.arena.height * sc) / 2;
    return { x: ox + wx * sc, y: oy + wy * sc, sc };
  };

  await page.goto(url + '?seed=42', { waitUntil: 'networkidle' });
  await page.waitForTimeout(550);

  // ---- Probe deep-freeze recursive read-only check (part of F1)
  const probeCheck = await page.evaluate(() => {
    const s = window.__AEGIS_STATE__;
    const required = ['tick', 'seed', 'mode', 'score', 'hash', 'wave', 'ship', 'counts', 'boss', 'stats', 'ui', 'perf'];
    const missing = required.filter((k) => !(k in s));
    const desc = Object.getOwnPropertyDescriptor(window, '__AEGIS_STATE__');
    const seen = new Set();
    let unfrozenCount = 0;
    const checkAllFrozen = (node) => {
      if (!node || typeof node !== 'object' || seen.has(node)) return;
      seen.add(node);
      if (!Object.isFrozen(node)) unfrozenCount++;
      for (const v of Object.values(node)) checkAllFrozen(v);
    };
    checkAllFrozen(s);
    try { window.__AEGIS_STATE__ = { fake: 1 }; } catch { /* expected */ }
    try { s.score = 999999; } catch { /* expected */ }
    try { s.ship.mass = -1; } catch { /* expected */ }
    try { s.ship.modules[0].hp = -1; } catch { /* expected */ }
    const s2 = window.__AEGIS_STATE__;
    return {
      missing,
      getterOnly: Boolean(desc && desc.get && !desc.set && desc.configurable === false),
      deepFrozenAll: unfrozenCount === 0 && seen.size >= 10,
      nodesChecked: seen.size,
      tamperBlocked: !('fake' in s2) && s2.score !== 999999 && s2.ship.mass > 0 && s2.ship.modules[0].hp > 0,
      seed: s2.seed,
    };
  });

  // ---- Launch via real UI button, then F2: 4-way Newtonian thrust, paired coast-vs-Shift brake (anti-false-positive),
  //      diagonal norm & opposite cancel, monotonic zero-overshoot mouse torque aim, and chorded LMB+RMB / quick-tap input
  await page.click('#btn-launch');
  await page.waitForTimeout(160);
  await api(() => { const A = window.__AEGIS_API__; A.setInvulnerable(true); A.clearField(); A.setShip(640, 620, 0); });
  {
    await page.keyboard.down('KeyW');
    await page.waitForTimeout(520);
    await page.keyboard.up('KeyW');
    const afterThrust = await stateOf();
    const speedAfterThrust = Math.hypot(afterThrust.ship.vx, afterThrust.ship.vy);
    const yBeforeDrift = afterThrust.ship.y;
    await page.waitForTimeout(320);
    const afterDrift = await stateOf();
    const driftMoved = yBeforeDrift - afterDrift.ship.y;
    const speedAfterDrift = Math.hypot(afterDrift.ship.vx, afterDrift.ship.vy);

    // B3: Paired equal-initial-speed natural-coast vs Shift-brake control over exact 30 ticks (0.5 s) so deleting Shift brake MUST fail
    const pairedBrake = await (async () => {
      await api(() => {
        const A = window.__AEGIS_API__;
        A.setFrozen(true);
        A.clearField();
        A.setShip(640, 620, 0);
      });
      await page.keyboard.down('KeyW');
      const boosted = await api(() => window.__AEGIS_API__.step(30));
      await page.keyboard.up('KeyW');
      const startSpd = Math.hypot(boosted.ship.vx, boosted.ship.vy);
      const coasted = await api(() => window.__AEGIS_API__.step(30));
      const coastSpd = Math.hypot(coasted.ship.vx, coasted.ship.vy);

      await api(() => {
        const A = window.__AEGIS_API__;
        A.clearField();
        A.setShip(640, 620, 0);
      });
      await page.keyboard.down('KeyW');
      await api(() => window.__AEGIS_API__.step(30));
      await page.keyboard.up('KeyW');
      await page.keyboard.down('Shift');
      const braked = await api(() => window.__AEGIS_API__.step(30));
      await page.keyboard.up('Shift');
      const brakeSpd = Math.hypot(braked.ship.vx, braked.ship.vy);

      // Verify A/S/D directions, opposite-key cancellation (W+S), and diagonal normalization (W+D)
      await api(() => window.__AEGIS_API__.setShip(640, 500, 0));
      await page.keyboard.down('KeyA');
      const sA = await api(() => window.__AEGIS_API__.step(12));
      await page.keyboard.up('KeyA');

      await api(() => window.__AEGIS_API__.setShip(640, 500, 0));
      await page.keyboard.down('KeyS');
      const sS = await api(() => window.__AEGIS_API__.step(12));
      await page.keyboard.up('KeyS');

      await api(() => window.__AEGIS_API__.setShip(640, 500, 0));
      await page.keyboard.down('KeyW');
      await page.keyboard.down('KeyS');
      const sCancel = await api(() => window.__AEGIS_API__.step(6));
      await page.keyboard.up('KeyW');
      await page.keyboard.up('KeyS');

      await api(() => window.__AEGIS_API__.setShip(640, 500, 0));
      await page.keyboard.down('KeyW');
      const sSingle = await api(() => window.__AEGIS_API__.step(1));
      await page.keyboard.up('KeyW');
      const singleSpd = Math.hypot(sSingle.ship.vx, sSingle.ship.vy);

      await api(() => window.__AEGIS_API__.setShip(640, 500, 0));
      await page.keyboard.down('KeyW');
      await page.keyboard.down('KeyD');
      const sDiag = await api(() => window.__AEGIS_API__.step(1));
      await page.keyboard.up('KeyW');
      await page.keyboard.up('KeyD');
      const diagSpd = Math.hypot(sDiag.ship.vx, sDiag.ship.vy);

      // Start at rest with a fixed +90° target on integer screen coordinates.
      const resetControls = () => api(() => {
        const A = window.__AEGIS_API__;
        A.start(42, { invulnerable: true });
        A.setFrozen(true);
        A.clearField();
        return A.setShip(640, 504, 0);
      });
      const initialAim = await resetControls();
      const aimPt = await toScreen(896, 504);
      await page.mouse.move(aimPt.x, aimPt.y);
      const trace = await api(() => Array.from({ length: 90 }, () => {
        const { angle, angVel } = window.__AEGIS_API__.step(1).ship;
        return { angle, angVel };
      }));
      const dt = 1 / catalog.arena.tickHz;
      const damping = 1 - catalog.physics.angularDrag * dt;
      const alphaLimit = initialAim.ship.torquePower / Math.max(500, initialAim.ship.effectiveInertia);
      const firstAlpha = trace[0].angVel / damping / dt;
      const eps = 1e-9;
      // Check integration as well as torque, so a direct angle snap cannot fake a small angVel.
      const torqueBoundOk = firstAlpha > 0 && firstAlpha <= alphaLimit + eps && trace.every((cur, i) => {
        const prev = i ? trace[i - 1] : initialAim.ship;
        const alpha = (cur.angVel / damping - prev.angVel) / dt;
        return Math.abs(alpha) <= alphaLimit + eps &&
          Math.abs(cur.angle - prev.angle - cur.angVel * dt) <= eps;
      });
      const monotonicAimOk = trace.every(({ angle }, i) =>
        angle >= (i ? trace[i - 1].angle : 0) && angle <= Math.PI / 2);
      const peakAngle = Math.max(...trace.map(p => p.angle));
      const finalAim = trace.at(-1);

      // A chord must survive the slower turret's cooldown, then each remaining
      // button must work independently for another full cooldown.
      const holdTicks = Math.ceil(Math.max(catalog.modules.core.fireInterval, catalog.modules.laser.fireInterval) / dt) + 2;
      const sampleHold = () => api(n => Array.from({ length: n }, () => {
        const { ship, stats } = window.__AEGIS_API__.step(1);
        return { magnet: ship.magnetActive, shots: stats.shotsFired, volleys: stats.volleysFired };
      }), holdTicks);
      const testChord = async (first, second) => {
        const start = await resetControls();
        const pt = await toScreen(640, 320);
        await page.mouse.move(pt.x, pt.y);
        await page.mouse.down({ button: first });
        const single = await api(() => window.__AEGIS_API__.step(1));
        await page.mouse.down({ button: second });
        const both = await sampleHold();
        await page.mouse.up({ button: second });
        const remaining = await sampleHold();
        await page.mouse.up({ button: first });
        const released = await sampleHold();
        const leftFirst = first === 'left';
        const singleShots = single.stats.shotsFired - start.stats.shotsFired;
        const repeatVolley = both.some((p, i) => i > 0 && p.magnet &&
          p.volleys > both[i - 1].volleys && p.shots > both[i - 1].shots);
        const lastBoth = both.at(-1);
        const lastSolo = remaining.at(-1);
        return single.ship.magnetActive === !leftFirst && (leftFirst ? singleShots >= 2 : singleShots === 0) &&
          both.every(p => p.magnet) && repeatVolley &&
          lastBoth.shots - start.stats.shotsFired >= 4 &&
          remaining.every(p => p.magnet === !leftFirst) &&
          (leftFirst ? lastSolo.shots - lastBoth.shots >= 2 : lastSolo.shots === lastBoth.shots) &&
          released.every(p => !p.magnet && p.shots === lastSolo.shots);
      };
      const chordLmbThenRmbOk = await testChord('left', 'right');
      const chordRmbThenLmbOk = await testChord('right', 'left');

      // Move the ship out from under a stationary cursor without resetting the latch.
      await resetControls();
      const anchor = await toScreen(640, 504);
      await page.mouse.move(anchor.x, anchor.y);
      await api(() => window.__AEGIS_API__.step(1));
      await page.keyboard.down('KeyA');
      const away = await api(() => window.__AEGIS_API__.step(24));
      await page.keyboard.up('KeyA');
      const aimStep = () => api(() => {
        const { ship } = window.__AEGIS_API__.step(1);
        return { active: document.body.classList.contains('aim-active'), angle: ship.angle, angVel: ship.angVel };
      });
      const latched = p => !p.active && p.angle === 0 && p.angVel === 0;
      let stationaryClickOk = 640 - away.ship.x > 18 && latched(await aimStep());
      for (const button of ['left', 'right']) {
        await page.mouse.down({ button });
        const held = await aimStep();
        await page.mouse.up({ button });
        const up = await aimStep();
        stationaryClickOk = stationaryClickOk && latched(held) && latched(up);
      }
      const slowMoves = [];
      for (let px = 1; px <= 5; px++) {
        await page.mouse.move(anchor.x + px * anchor.sc, anchor.y);
        slowMoves.push(await aimStep());
      }
      const slowUnlockOk = slowMoves.slice(0, 2).every(latched) &&
        slowMoves.slice(2).every(p => p.active && p.angle > 0 && p.angVel > 0);

      // Quick sub-tick LMB tap (down + up before next tick)
      await api(() => window.__AEGIS_API__.step(20));
      const shotsBeforeTap = (await stateOf()).stats.shotsFired;
      await page.mouse.down({ button: 'left' });
      await page.mouse.up({ button: 'left' });
      const sAfterTap = await api(() => window.__AEGIS_API__.step(1));

      // Cancel/leave must release the mouse (including pending shots), preserving WASD.
      await resetControls();
      await page.keyboard.down('KeyW');
      const inputIsolationOk = await api(() => {
        const A = window.__AEGIS_API__;
        const canvas = document.querySelector('#aegis-canvas');
        const pointer = (type, pointerType, buttons) => canvas.dispatchEvent(new PointerEvent(type, {
          pointerType, buttons, clientX: 900, clientY: 500, bubbles: true,
        }));
        for (const type of ['pointerleave', 'pointercancel']) {
          A.setShip(640, 504);
          pointer('pointerdown', 'mouse', 3);
          pointer(type, 'mouse', 0);
          const { ship, stats } = A.step(1);
          if (ship.vy >= 0 || ship.magnetActive || ship.angle !== 0 || stats.shotsFired !== 0) return false;
        }
        pointer('pointerdown', 'touch', 1);
        pointer('pointerup', 'touch', 0);
        const compat = type => canvas.dispatchEvent(new MouseEvent(type, { button: 0, bubbles: true }));
        compat('mousedown');
        compat('mouseup');
        if (A.step(1).stats.shotsFired !== 0) return false;
        pointer('pointerdown', 'mouse', 1);
        A.step(1);
        compat('mouseup');
        const held = A.step(20);
        pointer('pointerup', 'mouse', 0);
        return held.stats.shotsFired >= 4;
      });
      await page.keyboard.up('KeyW');
      await api(() => window.__AEGIS_API__.setFrozen(false));
      return {
        startSpd,
        coastSpd,
        brakeSpd,
        aLeftOk: sA.ship.vx < -40 && Math.abs(sA.ship.angle) < 1e-6,
        sDownOk: sS.ship.vy > 40 && Math.abs(sS.ship.angle) < 1e-6,
        oppositeCancelOk: Math.hypot(sCancel.ship.vx, sCancel.ship.vy) < 1e-6,
        diagNormOk: Math.abs(diagSpd - singleSpd) < 1e-4 && sDiag.ship.vx > 0 && sDiag.ship.vy < 0,
        aimAngle: finalAim.angle,
        aimErr: Math.abs(finalAim.angle - Math.PI / 2),
        peakOvershootRad: Math.max(0, peakAngle - Math.PI / 2),
        settledAngVel: Math.abs(finalAim.angVel),
        firstAlpha, alphaLimit, torqueBoundOk, monotonicAimOk,
        chordLmbThenRmbOk, chordRmbThenLmbOk, holdTicks,
        stationaryClickOk, slowUnlockOk, inputIsolationOk,
        quickTapFireOk: sAfterTap.stats.shotsFired > shotsBeforeTap,
      };
    })();

    // Real-time D strafe check without spinning
    await api(() => { const A = window.__AEGIS_API__; A.clearField(); A.setShip(640, 620, 0); });
    const angle0 = (await stateOf()).ship.angle;
    const xBeforeStrafe = (await stateOf()).ship.x;
    await page.keyboard.down('KeyD');
    await page.waitForTimeout(420);
    await page.keyboard.up('KeyD');
    const afterStrafe = await stateOf();
    const strafeDx = afterStrafe.ship.x - xBeforeStrafe;
    const strafeVx = afterStrafe.ship.vx;
    const strafeAngleDelta = Math.abs(afterStrafe.ship.angle - angle0);

    record(
      'F2',
      speedAfterThrust > 60 &&
        driftMoved > 15 &&
        speedAfterDrift > 40 &&
        pairedBrake.brakeSpd < pairedBrake.coastSpd * 0.25 &&
        pairedBrake.aLeftOk &&
        pairedBrake.sDownOk &&
        pairedBrake.oppositeCancelOk &&
        pairedBrake.diagNormOk &&
        strafeDx > 15 &&
        strafeVx > 40 &&
        strafeAngleDelta < 0.05 &&
        pairedBrake.aimErr < 0.04 &&
        pairedBrake.torqueBoundOk &&
        pairedBrake.monotonicAimOk &&
        pairedBrake.stationaryClickOk &&
        pairedBrake.slowUnlockOk &&
        pairedBrake.inputIsolationOk &&
        pairedBrake.settledAngVel < 0.1 &&
        pairedBrake.chordLmbThenRmbOk &&
        pairedBrake.chordRmbThenLmbOk &&
        pairedBrake.quickTapFireOk,
      {
        speedAfterThrust: r4(speedAfterThrust),
        driftMovedPx: r4(driftMoved),
        speedAfterDrift: r4(speedAfterDrift),
        pairedStartSpeed: r4(pairedBrake.startSpd),
        pairedCoastSpeed30t: r4(pairedBrake.coastSpd),
        pairedBrakeSpeed30t: r4(pairedBrake.brakeSpd),
        brakeAdvantageRatio: r4(1 - pairedBrake.brakeSpd / Math.max(1, pairedBrake.coastSpd)),
        strafeDx: r4(strafeDx),
        strafeVx: r4(strafeVx),
        strafeAngleDelta: r4(strafeAngleDelta),
        aLeftOk: pairedBrake.aLeftOk,
        sDownOk: pairedBrake.sDownOk,
        oppositeCancelOk: pairedBrake.oppositeCancelOk,
        diagNormOk: pairedBrake.diagNormOk,
        rotatedRad: r4(pairedBrake.aimAngle),
        aimErrRad: r4(pairedBrake.aimErr),
        peakOvershootRad: r4(pairedBrake.peakOvershootRad),
        firstAlpha: pairedBrake.firstAlpha,
        alphaLimit: pairedBrake.alphaLimit,
        torqueBoundOk: pairedBrake.torqueBoundOk,
        monotonicAimOk: pairedBrake.monotonicAimOk,
        stationaryClickOk: pairedBrake.stationaryClickOk,
        slowUnlockOk: pairedBrake.slowUnlockOk,
        inputIsolationOk: pairedBrake.inputIsolationOk,
        chordHoldTicks: pairedBrake.holdTicks,
        settledAngVel: r4(pairedBrake.settledAngVel),
        chordLmbThenRmbOk: pairedBrake.chordLmbThenRmbOk,
        chordRmbThenLmbOk: pairedBrake.chordRmbThenLmbOk,
        quickTapFireOk: pairedBrake.quickTapFireOk,
      },
    );
  }

  // ---- F3: Synchronized multi-turret volley scaling + V2 EXACT-SAME-TICK idle vs thrust+laser VFX (0% bg drift + laser pixels)
  {
    await api(() => { const A = window.__AEGIS_API__; A.start(42, { invulnerable: true, autopilot: false }); A.setFrozen(true); A.clearField(); A.setShip(640, 640, 0); });
    const sBefore1 = await stateOf();
    await page.keyboard.down('Space');
    const sAfter1 = await api(() => window.__AEGIS_API__.step(1));
    await page.keyboard.up('Space');
    const shots1 = sAfter1.stats.shotsFired - sBefore1.stats.shotsFired;
    const volleys1 = sAfter1.stats.volleysFired - sBefore1.stats.volleysFired;
    const energyDrop1 = sBefore1.ship.energy - sAfter1.ship.energy;

    // Setup identical 3-laser rig twice to compare EXACT SAME TICK (tick 24) idle vs active thrust+fire (0 background scroll diff!)
    const prepThreeLaserRig = () => api(() => {
      const A = window.__AEGIS_API__;
      A.start(42, { invulnerable: true, autopilot: false });
      A.setFrozen(true);
      A.attach(1, -1, 'laser', false);
      A.attach(-1, 0, 'laser', false);
      A.step(20);
      A.clearField();
      A.setShip(640, 640, 0);
    });

    // Capture active thrust+fire first, then capture identical-rig, identical-tick, identical-pose idle control (0% background drift!)
    await prepThreeLaserRig();
    const sBefore3 = await stateOf();
    await page.keyboard.down('Space');
    await page.keyboard.down('KeyW');
    const sAfter3 = await api(() => window.__AEGIS_API__.step(1));
    const shots3 = sAfter3.stats.shotsFired - sBefore3.stats.shotsFired;
    const volleys3 = sAfter3.stats.volleysFired - sBefore3.stats.volleysFired;
    const energyDrop3 = sBefore3.ship.energy - sAfter3.ship.energy;
    const sAfterVfx = await api(() => window.__AEGIS_API__.step(12));
    await page.waitForTimeout(160);
    const vfxShot = await shot('check_v2_thrust_laser.png');
    await page.keyboard.up('Space');
    await page.keyboard.up('KeyW');

    await prepThreeLaserRig();
    await api(() => window.__AEGIS_API__.step(13));
    const idleState = await api((pose) => {
      const A = window.__AEGIS_API__;
      A.setShip(pose.x, pose.y, pose.angle);
      return window.__AEGIS_STATE__;
    }, { x: sAfterVfx.ship.x, y: sAfterVfx.ship.y, angle: sAfterVfx.ship.angle });
    await page.waitForTimeout(160);
    const idleShot = await shot('check_v2_idle.png');

    const roiTopLeft = await toScreen(480, 260);
    const roiBotRight = await toScreen(800, 740);
    const shipFireRoi = { x: roiTopLeft.x, y: roiTopLeft.y, w: roiBotRight.x - roiTopLeft.x, h: roiBotRight.y - roiTopLeft.y };
    const bgTL = await toScreen(40, 120);
    const bgBR = await toScreen(360, 700);
    const bgControlRoi = { x: bgTL.x, y: bgTL.y, w: bgBR.x - bgTL.x, h: bgBR.y - bgTL.y };
    const boltTL = await toScreen(560, 280);
    const boltBR = await toScreen(720, 600);
    const boltRoi = { x: boltTL.x, y: boltTL.y, w: boltBR.x - boltTL.x, h: boltBR.y - boltTL.y };
    const plumeTL = await toScreen(590, Math.round(sAfterVfx.ship.y + 10));
    const plumeBR = await toScreen(690, Math.round(sAfterVfx.ship.y + 100));
    const plumeRoi = { x: plumeTL.x, y: plumeTL.y, w: plumeBR.x - plumeTL.x, h: plumeBR.y - plumeTL.y };

    const vfxFullDiff = pngDiffRatio(idleShot, vfxShot);
    const vfxRoiDiff = pngDiffRatio(idleShot, vfxShot, shipFireRoi);
    const bgControlDiff = pngDiffRatio(idleShot, vfxShot, bgControlRoi);
    const boltBrightIdle = countColorPixels(idleShot, boltRoi, (r, g, b) => r > 180 || (g > 200 && b > 200));
    const boltBrightActive = countColorPixels(vfxShot, boltRoi, (r, g, b) => r > 180 || (g > 200 && b > 200));
    const boltBrightDelta = boltBrightActive - boltBrightIdle;
    const plumeDiff = pngDiffRatio(idleShot, vfxShot, plumeRoi);

    record('F3', volleys1 === 1 && shots1 === 2 && energyDrop1 > 0 && volleys3 === 1 && shots3 === 4 && energyDrop3 > energyDrop1, {
      volleysWith1Laser: volleys1,
      shotsWith1Laser: shots1,
      energyDrop1: r4(energyDrop1),
      volleysWith3Lasers: volleys3,
      shotsWith3Lasers: shots3,
      energyDrop3: r4(energyDrop3),
    });
    record('V2', idleState.tick === sAfterVfx.tick && bgControlDiff < 0.0005 && vfxRoiDiff > 0.004 && boltBrightDelta >= 80 && plumeDiff > 0.01 && sAfterVfx.counts.playerBullets >= 4, {
      sameTickVerified: idleState.tick === sAfterVfx.tick,
      tick: sAfterVfx.tick,
      bgControlDiff,
      vfxFullPixelDiff: vfxFullDiff,
      vfxShipCorridorRoiDiff: vfxRoiDiff,
      boltBrightDelta,
      plumeRoiDiff: plumeDiff,
      activePlayerBolts: sAfterVfx.counts.playerBullets,
    });
  }

  // ---- F4 + V4 + Q5: Magnetic pickup, true 1-tick adjacent docking weld proof, strict BFS & per-dock accounting
  {
    const initDockScene = () => api(() => {
      const A = window.__AEGIS_API__;
      A.start(42, { invulnerable: true, autopilot: false, bareCore: true });
      A.setFrozen(true);
      A.clearField();
      A.setShip(640, 520, 0);
      A.spawnSalvage('laser', 640, 415, 0, 0);
      A.spawnSalvage('shield', 745, 480, 0, 0);
      A.spawnSalvage('reactor', 535, 480, 0, 0);
      A.spawnSalvage('thruster', 640, 625, 0, 0);
      A.spawnSalvage('laser', 835, 385, 0, 0);
    });

    // Probe exact tick of first docking event deterministically
    await initDockScene();
    const firstDockTick = await api(() => {
      const A = window.__AEGIS_API__;
      for (let t = 1; t <= 120; t++) {
        const s = A.step(1, 64);
        if (s.ship.moduleCount > 1) return t;
      }
      return -1;
    });

    await initDockScene();
    await page.waitForTimeout(160);
    const preDock = await stateOf();
    const preDockShot = await shot('check_pre_dock_1440.png');

    await page.keyboard.down('KeyE');
    // Step tick-by-tick validating every dock event and capturing exact 1-tick adjacent frames (firstDockTick - 1 vs firstDockTick)
    const hexDirs = [[0, -1], [1, -1], [1, 0], [0, 1], [-1, 1], [-1, 0]];
    let prevSnap = preDock;
    let adjPreSnap = preDock;
    let adjPostSnap = preDock;
    let adjPreShot = preDockShot;
    let adjPostShot = preDockShot;
    let perDockStepsOk = true;
    const dockEvents = [];

    let postDock = preDock;
    for (let t = 1; t <= 120; t++) {
      if (t === firstDockTick) {
        adjPreSnap = prevSnap;
        await page.waitForTimeout(140);
        adjPreShot = await shot('check_adj_pre_dock_1440.png');
      }
      postDock = await api(() => window.__AEGIS_API__.step(1));
      if (postDock.ship.moduleCount > prevSnap.ship.moduleCount) {
        const prevKeys = new Set(prevSnap.ship.modules.map((m) => `${m.q},${m.r}`));
        const addedMods = postDock.ship.modules.filter((m) => !prevKeys.has(`${m.q},${m.r}`));
        const dMods = postDock.ship.moduleCount - prevSnap.ship.moduleCount;
        const dDocked = postDock.stats.modulesDocked - prevSnap.stats.modulesDocked;
        const dSalvage = prevSnap.counts.salvage - postDock.counts.salvage;
        const expectedDeltaMass = addedMods.reduce((acc, m) => acc + catalog.modules[m.kind].mass, 0);
        const actualDeltaMass = postDock.ship.mass - prevSnap.ship.mass;
        const allAddedAdjToPrev = addedMods.every((m) => hexDirs.some(([dq, dr]) => prevKeys.has(`${m.q + dq},${m.r + dr}`)));
        if (
          addedMods.length !== dMods ||
          dDocked !== dMods ||
          dSalvage !== dMods ||
          !allAddedAdjToPrev ||
          Math.abs(actualDeltaMass - expectedDeltaMass) > 1e-6
        ) {
          perDockStepsOk = false;
        }
        dockEvents.push({ tick: t, added: addedMods.map((m) => ({ q: m.q, r: m.r, kind: m.kind, worldX: m.worldX, worldY: m.worldY })), dSalvage, dDocked });
      }
      if (t === firstDockTick) {
        adjPostSnap = postDock;
        await page.waitForTimeout(140);
        adjPostShot = await shot('check_adj_post_dock_1440.png');
      }
      prevSnap = postDock;
      if (postDock.ship.moduleCount >= 5) break;
    }
    await page.waitForTimeout(180);
    const postDockShot = await shot('aegis_docking_1440.png');
    await page.keyboard.up('KeyE');

    const dockDiff = pngDiffRatio(preDockShot, postDockShot);
    const shipPt = await toScreen(adjPostSnap.ship.x, adjPostSnap.ship.y);
    const shipRoi = { x: shipPt.x - 190 * shipPt.sc, y: shipPt.y - 190 * shipPt.sc, w: 380 * shipPt.sc, h: 380 * shipPt.sc };
    const adjacentTickDockRoiDiff = pngDiffRatio(adjPreShot, adjPostShot, shipRoi);
    // Measure NEW gold weld pixels specifically on the newly attached module(s) from the 1-tick adjacent event
    let newModuleWeldGoldDelta = 0;
    const firstAdded = dockEvents[0]?.added || [];
    for (const m of firstAdded) {
      const mp = await toScreen(m.worldX, m.worldY);
      const mBox = { x: mp.x - 32 * mp.sc, y: mp.y - 32 * mp.sc, w: 64 * mp.sc, h: 64 * mp.sc };
      const goldBefore = countColorPixels(adjPreShot, mBox, (r, g, b) => r > 200 && g > 170 && b < 110);
      const goldAfter = countColorPixels(adjPostShot, mBox, (r, g, b) => r > 200 && g > 170 && b < 110);
      newModuleWeldGoldDelta += goldAfter - goldBefore;
    }
    const dockCov = pngCoverage(postDockShot);

    // Strict BFS connectivity from core (0,0) on final ship
    const modKeys = new Set(postDock.ship.modules.map((m) => `${m.q},${m.r}`));
    const visited = new Set(['0,0']);
    const qBfs = [[0, 0]];
    while (qBfs.length > 0) {
      const [cq, cr] = qBfs.shift();
      for (const [dq, dr] of hexDirs) {
        const nk = `${cq + dq},${cr + dr}`;
        if (modKeys.has(nk) && !visited.has(nk)) { visited.add(nk); qBfs.push([cq + dq, cr + dr]); }
      }
    }
    const bfsConnectedAll = visited.size === postDock.ship.modules.length;
    // B8 independent expected salvage multiset & mass check (never circularly computed from final ship.modules!)
    const expectedDockedKinds = ['laser', 'reactor', 'shield', 'thruster'];
    const actualDockedKinds = postDock.ship.modules.filter((m) => m.kind !== 'core').map((m) => m.kind).sort();
    const independentKindsMatch = JSON.stringify(actualDockedKinds) === JSON.stringify(expectedDockedKinds);
    const independentExpectedMass =
      catalog.modules.core.mass +
      expectedDockedKinds.reduce((acc, k) => acc + catalog.modules[k].mass, 0);
    const exactMassMatch = Math.abs(postDock.ship.mass - independentExpectedMass) < 1e-6;
    const adjacentFullDiff = pngDiffRatio(adjPreShot, adjPostShot);

    record('F4', postDock.ship.moduleCount === 5 && independentKindsMatch && exactMassMatch && bfsConnectedAll && perDockStepsOk && postDock.stats.modulesDocked === 4 && postDock.counts.salvage === preDock.counts.salvage - 4, {
      moduleCountBefore: preDock.ship.moduleCount,
      moduleCountAfter: postDock.ship.moduleCount,
      massBefore: preDock.ship.mass,
      massAfter: postDock.ship.mass,
      independentExpectedMass,
      expectedDockedKinds,
      actualDockedKinds,
      independentKindsMatch,
      exactMassMatch,
      bfsConnectedAll,
      perDockStepsOk,
      dockEventCount: dockEvents.length,
      modulesDocked: postDock.stats.modulesDocked,
      salvageRemaining: postDock.counts.salvage,
    });
    record('V4', dockCov.nonBgRatio > 0.15 && dockCov.nonBlackRatio > 0.15 && postDock.ship.magnetActive && adjPostSnap.tick - adjPreSnap.tick === 1 && adjacentTickDockRoiDiff >= 0.02 && newModuleWeldGoldDelta >= 40, {
      ...dockCov,
      magnetActive: postDock.ship.magnetActive,
      adjacentTickPair: [adjPreSnap.tick, adjPostSnap.tick],
      adjacentTickDockRoiDiff,
      newModuleWeldGoldDelta,
      shot: 'aegis_docking_1440.png',
    });
    const adjacentTickPair = [adjPreSnap.tick, adjPostSnap.tick];
    const fullSceneTickPair = [preDock.tick, postDock.tick];
    record('Q5', adjPreSnap.tick === 9 && adjPostSnap.tick === 10 && preDock.tick === 0 && postDock.tick === 12 &&
      dockDiff >= 0.06 && adjacentFullDiff >= 0.06 && adjacentTickDockRoiDiff >= 0.02, {
      adjacentTickPair,
      fullSceneTickPair,
      preVsPostDockPixelDiff: dockDiff,
      adjacentFullDiff,
      adjacentTickDockRoiDiff,
      threshold: 0.06,
    });

    // V1: Active Wave 1 combat shot — measure Core vs Laser RGB & foreground contrast DIRECTLY on combatShot!
    await api(() => {
      const A = window.__AEGIS_API__;
      A.start(42, { invulnerable: true, autopilot: true });
      A.setFrozen(true);
      A.step(260);
    });
    await page.waitForTimeout(160);
    const combatState = await stateOf();
    const combatShot = await shot('check_v1_combat_1440.png');
    const combatCov = pngCoverage(combatShot);
    const cModCombat = combatState.ship.modules.find((m) => m.kind === 'core');
    const lModCombat = combatState.ship.modules.find((m) => m.kind === 'laser');
    const cPt = await toScreen(cModCombat.worldX, cModCombat.worldY);
    const lPt = await toScreen(lModCombat.worldX, lModCombat.worldY);
    const cRgb = meanRgb(combatShot, { x: cPt.x - 10, y: cPt.y - 10, w: 20, h: 20 });
    const lRgb = meanRgb(combatShot, { x: lPt.x - 10, y: lPt.y - 10, w: 20, h: 20 });
    const modColorDist = r4(Math.abs(cRgb.r - lRgb.r) + Math.abs(cRgb.g - lRgb.g) + Math.abs(cRgb.b - lRgb.b));
    const shipCombatRoi = { x: cPt.x - 110 * cPt.sc, y: cPt.y - 110 * cPt.sc, w: 220 * cPt.sc, h: 220 * cPt.sc };
    const shipForegroundDensity = regionDensity(combatShot, shipCombatRoi);

    record('V1', combatCov.nonBgRatio > 0.15 && combatCov.nonBlackRatio > 0.15 && shipForegroundDensity > 0.08 && combatState.counts.enemies >= 2 && modColorDist > 40, {
      ...combatCov,
      shipForegroundDensity,
      activeEnemies: combatState.counts.enemies,
      activeProjectiles: combatState.counts.projectiles,
      coreRgb: cRgb,
      laserRgb: lRgb,
      coreVsLaserColorDist: modColorDist,
    });
  }

  // ---- F5: Real X key jettisons an outer module (plus A3 E+X anti-exploit check) + F6 + F7
  {
    await api(() => {
      const A = window.__AEGIS_API__;
      A.start(42, { invulnerable: true, autopilot: false });
      A.setFrozen(true);
      A.clearField();
      A.setShip(640, 520, 0);
    });
    const beforeJett = await stateOf();
    await page.keyboard.down('KeyE');
    await page.keyboard.press('KeyX');
    const afterJett = await api(() => window.__AEGIS_API__.step(2));
    await page.keyboard.up('KeyE');
    record('F5', simReport.checks.integrity_guards.passed && afterJett.ship.moduleCount === beforeJett.ship.moduleCount - 1 && afterJett.ship.mass < beforeJett.ship.mass && afterJett.counts.salvage === beforeJett.counts.salvage + 1 && afterJett.stats.modulesJettisoned === beforeJett.stats.modulesJettisoned + 1 && afterJett.score === beforeJett.score, {
      modulesBefore: beforeJett.ship.moduleCount,
      modulesAfter: afterJett.ship.moduleCount,
      massBefore: beforeJett.ship.mass,
      massAfter: afterJett.ship.mass,
      jettisoned: afterJett.stats.modulesJettisoned,
      sameTickExScoreUnchanged: afterJett.score === beforeJett.score,
      simIntegrityGuards: simReport.checks.integrity_guards.metrics,
    });

    const f6Browser = await api(() => {
      const A = window.__AEGIS_API__;
      A.start(42, { invulnerable: true, autopilot: false, bareCore: true });
      A.setFrozen(true);
      const s0 = window.__AEGIS_STATE__.ship;
      A.attach(1, 0, 'reactor', false);
      const s1 = window.__AEGIS_STATE__.ship;
      A.attach(-1, 0, 'thruster', false);
      const s2 = window.__AEGIS_STATE__.ship;
      return {
        energyDelta: s1.energyMax - s0.energyMax,
        energyRegenDelta: s1.energyRegen - s0.energyRegen,
        thrustDelta: s2.thrustPower - s1.thrustPower,
        torqueDelta: s2.torquePower - s1.torquePower,
      };
    });
    record('F6', simReport.checks.F6_sim.passed && f6Browser.energyDelta === 55 && f6Browser.energyRegenDelta === 16 && f6Browser.thrustDelta === 1350 && f6Browser.torqueDelta === 16500, { headless: simReport.checks.F6_sim.metrics, browser: f6Browser });

    const f7Browser = await api(() => {
      const A = window.__AEGIS_API__;
      A.start(42, { invulnerable: true, autopilot: false, bareCore: true });
      A.setFrozen(true);
      A.attach(1, 0, 'reactor', false);
      A.attach(2, 0, 'laser', false);
      A.attach(3, 0, 'shield', false);
      A.attach(0, -1, 'laser', false);
      const res = A.destroyAt(1, 0);
      return {
        detachedCoords: res.detachedCoords.map(([q, r]) => `${q},${r}`).sort(),
        keptCoords: res.snap.ship.modules.map((m) => `${m.q},${m.r}`).sort(),
        bfsCount: res.snap.stats.detachedByBfs,
        salvageCount: res.snap.counts.salvage,
      };
    });
    const f7Exact =
      JSON.stringify(f7Browser.detachedCoords) === JSON.stringify(['2,0', '3,0']) &&
      JSON.stringify(f7Browser.keptCoords) === JSON.stringify(['0,-1', '0,0']) &&
      f7Browser.bfsCount === 2 &&
      f7Browser.salvageCount === 2;
    record('F7', simReport.checks.Q2.passed && f7Exact, { browserBranchCut: f7Browser, simTopologiesPassed: simReport.checks.Q2.passed });
  }

  // ---- F9: Pause freezes tick >= 500ms, blocks tap/held/repeat X under MANUAL control, and real R key resets non-zero score
  {
    await api(() => {
      const A = window.__AEGIS_API__;
      A.start(42, { invulnerable: true, autopilot: false });
      A.attach(1, -1, 'laser', false);
      A.spawnSalvage('thruster', 640, 624, 0, 0);
      A.step(20, 64); // dock salvage -> score = 120, moduleCount = 6, tick = 20
      A.setAutopilot(false);
      A.setFrozen(false);
    });
    await page.waitForTimeout(260);
    await page.keyboard.press('KeyP');
    await page.waitForTimeout(80);
    const p1 = await stateOf();
    const pauseVis = await page.isVisible('#layer-pause');
    // Under MANUAL control: tap X, dispatch repeat X, AND hold X across resume -> must NOT jettison!
    await page.keyboard.press('KeyX');
    await page.evaluate(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyX', repeat: true, bubbles: true }));
    });
    await page.keyboard.down('KeyX');
    await page.waitForTimeout(540);
    const p2 = await stateOf();
    await page.keyboard.press('KeyP');
    await page.waitForTimeout(240);
    await page.keyboard.up('KeyX');
    await page.waitForTimeout(100);
    const p3 = await stateOf();
    const noPauseXLeak = p3.stats.modulesJettisoned === p1.stats.modulesJettisoned && p3.ship.moduleCount === p1.ship.moduleCount;

    // B3/B4/B7: verify FIRST-TICK KeyX right after pause->resume, adjacent-tick KeyX, AND adjacent-tick real touch pointerdown BOTH jettison!
    const immediateEdgeOk = await (async () => {
      await api(() => {
        const A = window.__AEGIS_API__;
        A.start(42, { invulnerable: true, autopilot: false });
        A.setFrozen(true);
        A.clearField();
        A.attach(1, -1, 'laser', false);
        A.attach(-1, 0, 'shield', false);
        A.attach(0, 1, 'reactor', false);
        A.step(1, 128); // leave prevMask with JETTISON bit set right before pause
      });
      const beforeEdge = await stateOf();
      await page.keyboard.press('KeyP');
      await page.keyboard.press('KeyP');
      await page.keyboard.press('KeyX');
      const afterFirstTickX = await api(() => window.__AEGIS_API__.step(1));
      await page.keyboard.press('KeyX');
      const afterAdjacentTickX = await api(() => window.__AEGIS_API__.step(1));
      // B4: Real touch-jettison pointerdown on TWO adjacent ticks while prevMask still holds JETTISON bit
      await page.evaluate(() => {
        const btn = document.getElementById('touch-jettison');
        if (btn) btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
      });
      const afterTouch1 = await api(() => window.__AEGIS_API__.step(1));
      await page.evaluate(() => {
        const btn = document.getElementById('touch-jettison');
        if (btn) btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
      });
      const afterTouch2 = await api(() => window.__AEGIS_API__.step(1));
      return (
        afterFirstTickX.stats.modulesJettisoned === beforeEdge.stats.modulesJettisoned + 1 &&
        afterAdjacentTickX.stats.modulesJettisoned === beforeEdge.stats.modulesJettisoned + 2 &&
        afterTouch1.stats.modulesJettisoned === beforeEdge.stats.modulesJettisoned + 3 &&
        afterTouch2.stats.modulesJettisoned === beforeEdge.stats.modulesJettisoned + 4
      );
    })();

    // Restore non-zero score state for real KeyR test
    await api(() => {
      const A = window.__AEGIS_API__;
      A.start(42, { invulnerable: true, autopilot: false });
      A.attach(1, -1, 'laser', false);
      A.spawnSalvage('thruster', 640, 624, 0, 0);
      A.step(20, 64);
      A.setFrozen(false);
    });
    await page.waitForTimeout(80);
    const beforeR = await stateOf();
    await page.keyboard.press('KeyR');
    await page.waitForTimeout(80);
    const afterR = await stateOf();
    const realRResetOk =
      beforeR.score > 0 &&
      beforeR.ship.moduleCount > 4 &&
      afterR.score === 0 &&
      afterR.ship.moduleCount === 4 &&
      afterR.tick < beforeR.tick;

    const cleanReset = await api(() => {
      const A = window.__AEGIS_API__;
      A.setFrozen(true);
      A.restart();
      A.setFrozen(true);
      const s = window.__AEGIS_STATE__;
      return { hash: s.hash, initHash: A.initialHash(42), tick: s.tick, score: s.score, moduleCount: s.ship.moduleCount };
    });
    const manualModeVerified = !p1.ui.autopilot;
    record('F9', p1.ui.screen === 'paused' && pauseVis && manualModeVerified && p1.tick === p2.tick && p3.tick - p2.tick >= 10 && noPauseXLeak && immediateEdgeOk && realRResetOk && cleanReset.hash === cleanReset.initHash && cleanReset.tick === 0 && cleanReset.moduleCount === 4, {
      tickFrozen: p1.tick === p2.tick,
      pauseVis,
      manualModeVerified,
      noPauseXLeak,
      immediateEdgeOk,
      resumedTicks: p3.tick - p2.tick,
      beforeRealR: { score: beforeR.score, tick: beforeR.tick, moduleCount: beforeR.ship.moduleCount },
      afterRealR: { score: afterR.score, tick: afterR.tick, moduleCount: afterR.ship.moduleCount },
      cleanReset,
    });
  }

  // ---- Boss 3 stages: V5 background-subtracted Boss part diffs + ROI, V3 HUD clearance, F8 per-stage drone wipe, V6 overlays
  {
    await api(() => {
      const A = window.__AEGIS_API__;
      A.start(42, { invulnerable: true, autopilot: true });
      A.attach(-1, 0, 'laser', false);
      A.attach(1, -1, 'laser', false);
      A.attach(0, 1, 'shield', false);
      A.jumpToBoss(1);
      A.setFrozen(true);
      A.step(260);
    });
    await page.waitForTimeout(180);
    const bossS1 = await shot('check_boss_stage1.png');
    const st1 = await stateOf();

    // Advance tick-by-tick to exact Stage 1 -> 2 transition to capture live pre-transition drone count & immediate wipe!
    const s1ToS2 = await api(() => {
      const A = window.__AEGIS_API__;
      let maxEnemiesBefore = 0;
      for (let i = 0; i < 6000; i++) {
        const prev = window.__AEGIS_STATE__;
        if (prev.counts.enemies > maxEnemiesBefore) maxEnemiesBefore = prev.counts.enemies;
        const next = A.step(1);
        if (next.boss && next.boss.stage >= 2) {
          return { enemiesBefore: prev.counts.enemies, maxEnemiesBefore, enemiesAtTransition: next.counts.enemies };
        }
      }
      return { enemiesBefore: 0, maxEnemiesBefore, enemiesAtTransition: -1 };
    });
    await api(() => { const A = window.__AEGIS_API__; A.stepUntil('stage>=2'); A.step(240); });
    await page.waitForTimeout(180);
    const bossS2 = await shot('aegis_carrier_boss_1440.png');
    const st2 = await stateOf();

    const s2ToS3 = await api(() => {
      const A = window.__AEGIS_API__;
      for (let i = 0; i < 6000; i++) {
        const next = A.step(1);
        if (next.boss && next.boss.stage >= 3) {
          return { enemiesAtTransition: next.counts.enemies };
        }
      }
      return { enemiesAtTransition: -1 };
    });
    await api(() => { const A = window.__AEGIS_API__; A.stepUntil('stage>=3'); A.step(200); });
    await page.waitForTimeout(180);
    const bossS3 = await shot('check_boss_stage3.png');
    const st3 = await stateOf();

    const d12 = pngDiffRatio(bossS1, bossS2);
    const d23 = pngDiffRatio(bossS2, bossS3);
    const d13 = pngDiffRatio(bossS1, bossS3);
    const bossTL = await toScreen(220, 90);
    const bossBR = await toScreen(1060, 460);
    const bossRoi = { x: bossTL.x, y: bossTL.y, w: bossBR.x - bossTL.x, h: bossBR.y - bossTL.y };
    const roi12 = pngDiffRatio(bossS1, bossS2, bossRoi);
    const roi23 = pngDiffRatio(bossS2, bossS3, bossRoi);
    const roi13 = pngDiffRatio(bossS1, bossS3, bossRoi);

    // B7: Background-color-invariant spatial gradient (edge energy) across the 7 Boss parts!
    // Uniform RGB background shifts contribute EXACTLY 0 to spatial gradients; only real structural geometry/crater/core changes move this profile.
    const bossEdgeProfile = async (file, snap) => {
      const prof = {};
      for (const p of snap.boss.parts) {
        const pt = await toScreen(p.x, p.y);
        prof[p.id] = patchEdgeEnergy(file, { x: pt.x - 28 * pt.sc, y: pt.y - 28 * pt.sc, w: 56 * pt.sc, h: 56 * pt.sc });
      }
      return prof;
    };
    const edgeL1 = (a, b) => {
      const keys = Object.keys(a);
      return r4(keys.reduce((acc, k) => acc + Math.abs(a[k] - b[k]), 0) / Math.max(1, keys.length));
    };
    const eProf1 = await bossEdgeProfile(bossS1, st1);
    const eProf2 = await bossEdgeProfile(bossS2, st2);
    const eProf3 = await bossEdgeProfile(bossS3, st3);
    const partEdgeProfileL1 = { s1s2: edgeL1(eProf1, eProf2), s2s3: edgeL1(eProf2, eProf3), s1s3: edgeL1(eProf1, eProf3) };
    const bayEdgeDrop = r4((eProf1.bayL + eProf1.bayR) / 2 - (eProf2.bayL + eProf2.bayR) / 2);
    const turretEdgeDrop = r4(
      (eProf2.turretNW + eProf2.turretNE + eProf2.turretSW + eProf2.turretSE) / 4 -
        (eProf3.turretNW + eProf3.turretNE + eProf3.turretSW + eProf3.turretSE) / 4,
    );

    const lt = await toScreen(10, 1);
    const rt = await toScreen(1270, 1);
    const strip = { x: lt.x, y: lt.y, w: rt.x - lt.x, h: 3 };
    const c1 = meanRgb(bossS1, strip);
    const c2 = meanRgb(bossS2, strip);
    const c3 = meanRgb(bossS3, strip);
    const rgbL1 = (a, b) => r4(Math.abs(a.r - b.r) + Math.abs(a.g - b.g) + Math.abs(a.b - b.b));
    const themeDist = { s1s2: rgbL1(c1, c2), s2s3: rgbL1(c2, c3), s1s3: rgbL1(c1, c3) };

    record('V5', Math.min(d12, d23, d13) > 0.05 && Math.min(roi12, roi23, roi13) > 0.06 && Math.min(partEdgeProfileL1.s1s2, partEdgeProfileL1.s2s3, partEdgeProfileL1.s1s3) > 2.5 && bayEdgeDrop > 2.0 && turretEdgeDrop > 2.0 && Math.min(themeDist.s1s2, themeDist.s2s3, themeDist.s1s3) > 35 && st1.boss.stage === 1 && st2.boss.stage === 2 && st3.boss.stage === 3, {
      fullDiffs: { d12, d23, d13 },
      bossRoiDiffs: { roi12, roi23, roi13 },
      partEdgeProfileL1,
      bayEdgeDrop,
      turretEdgeDrop,
      themeStripL1: themeDist,
      bossShot: 'aegis_carrier_boss_1440.png',
    });

    // V3: HUD telemetry densities + exact visual barrel & hull bounding box clearance across Stages 1-3 + headless natural entry
    const hudTL = await toScreen(16, 14);
    const hudTC = await toScreen(416, 14);
    const hudTR = await toScreen(970, 14);
    const hudBL = await toScreen(16, 744);
    const sc = hudTL.sc;
    const hudDensities = {
      topLeftMassInertia: regionDensity(bossS2, { x: hudTL.x, y: hudTL.y, w: 318 * sc, h: 74 * sc }),
      topCenterBossBar: regionDensity(bossS2, { x: hudTC.x, y: hudTC.y, w: 448 * sc, h: 48 * sc }),
      topRightEnergyHull: regionDensity(bossS2, { x: hudTR.x, y: hudTR.y, w: 294 * sc, h: 74 * sc }),
      bottomLeftActions: regionDensity(bossS2, { x: hudBL.x, y: hudBL.y, w: 356 * sc, h: 40 * sc }),
    };
    const bossClearance = {
      stage1: evaluateBossVisualClearance(st1.boss, st1.ship, waves.carrierBoss),
      stage2: evaluateBossVisualClearance(st2.boss, st2.ship, waves.carrierBoss),
      stage3: evaluateBossVisualClearance(st3.boss, st3.ship, waves.carrierBoss),
    };
    const allBossClear = Object.values(bossClearance).every((c) => c.ok);
    record('V3', Object.values(hudDensities).every((d) => d > 0.08) && allBossClear && simReport.checks.F8_sim.passed, {
      ...hudDensities,
      bossClearance,
    });

    // Finish boss -> Victory overlay + strict part kind order + 0 leftover drones at every transition & victory
    const fin = await api(() => window.__AEGIS_API__.stepUntil('victory', 12000));
    await api(() => window.__AEGIS_API__.setFrozen(false));
    await page.waitForTimeout(950);
    const vicVis = await page.isVisible('#layer-summary');
    const vicOut = await page.getAttribute('#layer-summary', 'data-outcome');
    const vicScore = await page.textContent('#summary-stats dd[data-metric="Score"]');
    await shot('check_summary_victory.png');

    const browserPartKinds = fin.stats.bossPartOrder.map((id) => waves.carrierBoss.parts.find((p) => p.id === id)?.kind).join(',');
    record('F8', simReport.checks.F8_sim.passed && fin.mode === 'victory' && fin.stats.bossStageHistory.join(',') === '1,2,3' && browserPartKinds === 'bay,bay,turret,turret,turret,turret,core' && s1ToS2.enemiesAtTransition === 0 && s2ToS3.enemiesAtTransition === 0 && fin.counts.enemies === 0, {
      headless: simReport.checks.F8_sim.metrics,
      browser: { mode: fin.mode, stages: fin.stats.bossStageHistory, partOrder: fin.stats.bossPartOrder, s1ToS2, s2ToS3, leftoverEnemies: fin.counts.enemies, score: fin.score },
    });

    // Defeat overlay with non-zero score consistency check + B1/B4 post-defeat frontend input freeze (WITH JETTISON bit set in prevMask so removing touch guard is immediately caught!)
    const defSnap = await api(() => {
      const A = window.__AEGIS_API__;
      A.start(42, { invulnerable: false, autopilot: false, bareCore: true });
      A.setShip(640, 520, 0);
      A.attach(1, 0, 'shield', false);
      A.spawnSalvage('laser', 640, 520, 0, 0);
      A.step(2, 64); // dock -> score = 120
      A.step(1, 128); // set JETTISON bit in prevMask right before defeat so touch-jettison guard regression mutates hash!
      A.destroyAt(0, 0);
      return window.__AEGIS_STATE__;
    });
    // During the 0.65s post-defeat delay, fire P, P, X, and touch-jettison: hash/tick/score MUST NOT mutate!
    await page.keyboard.press('KeyP');
    await page.keyboard.press('KeyP');
    await page.keyboard.press('KeyX');
    await page.evaluate(() => {
      const btn = document.getElementById('touch-jettison');
      if (btn) btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
    });
    const defDuringDelay = await stateOf();
    const postDefeatUiFrozen =
      defDuringDelay.hash === defSnap.hash &&
      defDuringDelay.tick === defSnap.tick &&
      defDuringDelay.score === defSnap.score &&
      defDuringDelay.ui.screen !== 'paused';
    await page.waitForTimeout(950);
    const defVis = await page.isVisible('#layer-summary');
    const defOut = await page.getAttribute('#layer-summary', 'data-outcome');
    const defScore = await page.textContent('#summary-stats dd[data-metric="Score"]');
    const defAfterSummary = await stateOf();
    await shot('check_summary_defeat.png');

    record('V6', vicVis && vicOut === 'victory' && Number(vicScore) === fin.score && defVis && defOut === 'defeat' && defSnap.score > 0 && Number(defScore) === defSnap.score && postDefeatUiFrozen && defAfterSummary.hash === defSnap.hash, {
      victory: { visible: vicVis, outcome: vicOut, uiScore: vicScore, engineScore: fin.score },
      defeat: { visible: defVis, outcome: defOut, uiScore: defScore, engineScore: defSnap.score, postDefeatUiFrozen, hashBefore: defSnap.hash, hashAfterDelay: defDuringDelay.hash, hashAfterSummary: defAfterSummary.hash },
    });
  }

  // ---- Q4: inject 130+ at Boss Stage 2, require minEntities >= 100 and zero frame/step drops.
  {
    const injectedEntities = await api(() => {
      const A = window.__AEGIS_API__;
      A.start(42, { invulnerable: true, autopilot: true });
      const { counts } = A.jumpToBoss(2);
      const injected = A.stress(135) - counts.projectiles - counts.salvage;
      A.resetPerf();
      return injected;
    });
    await page.waitForTimeout(2500);
    const perf = await api(() => window.__AEGIS_API__.perf());
    const minExpectedSimTicks = Math.max(100, Math.floor((perf.elapsedMs / 1000) * 60 * 0.85));
    record('Q4', injectedEntities >= 130 && perf.minEntities >= 100 && perf.samples >= 80 &&
      perf.droppedSamples === 0 && perf.missedRafFrames === 0 && perf.droppedSimSteps === 0 && perf.bufferEvictedSamples === 0 &&
      perf.maxRafMs <= 35.0 && perf.tailGapMs <= 35.0 && perf.elapsedMs >= 2000 &&
      perf.simTicksAdvanced >= minExpectedSimTicks && perf.p95RafMs <= 20.0 && perf.p95WorkMs <= 16.7, {
      ...perf,
      injectedEntities,
      minExpectedSimTicks,
      budgetRafP95Ms: 20.0,
      budgetMaxRafMs: 35.0,
      budgetWorkP95Ms: 16.7,
    });
  }

  // ---- Q3: Seed=42 replay zero-delta across Node + Browser (fixed spec: seed=42, ticks=2400, mode=playing) + golden
  {
    const REQUIRED_REPLAY_SEED = 42;
    const REQUIRED_REPLAY_TICKS = 2400;
    const br1 = await api(([s, t]) => window.__AEGIS_API__.replay(s, t), [REQUIRED_REPLAY_SEED, REQUIRED_REPLAY_TICKS]);
    const br2 = await api(([s, t]) => window.__AEGIS_API__.replay(s, t), [REQUIRED_REPLAY_SEED, REQUIRED_REPLAY_TICKS]);
    const g = waves.replay.expected;
    const browserOk =
      waves.replay.seed === REQUIRED_REPLAY_SEED &&
      waves.replay.ticks === REQUIRED_REPLAY_TICKS &&
      br1.tick === REQUIRED_REPLAY_TICKS &&
      br2.tick === REQUIRED_REPLAY_TICKS &&
      br1.mode === 'playing' &&
      br2.mode === 'playing' &&
      br1.score === g.score &&
      br1.moduleCount === g.moduleCount &&
      br1.hash === g.hash &&
      br2.score === br1.score &&
      br2.moduleCount === br1.moduleCount &&
      br2.hash === br1.hash;
    record('Q3', simReport.checks.Q3_sim.passed && browserOk, {
      headless: simReport.checks.Q3_sim.metrics,
      browser: { first: br1, second: br2, matchesGolden: browserOk },
    });
  }

  // ---- V7: Responsive desktop 1440x900 and tablet 768x1024 zero overflow
  {
    const desk = await page.evaluate(() => ({
      sw: document.documentElement.scrollWidth,
      cw: document.documentElement.clientWidth,
      sh: document.documentElement.scrollHeight,
      ch: document.documentElement.clientHeight,
    }));
    await page.setViewportSize({ width: 768, height: 1024 });
    await api(() => { const A = window.__AEGIS_API__; A.start(42, { invulnerable: true, autopilot: true }); A.jumpToBoss(2); A.step(200); });
    await page.waitForTimeout(450);
    const tab = await page.evaluate(() => {
      const r = document.getElementById('aegis-canvas').getBoundingClientRect();
      return {
        sw: document.documentElement.scrollWidth,
        cw: document.documentElement.clientWidth,
        sh: document.documentElement.scrollHeight,
        ch: document.documentElement.clientHeight,
        canvas: { w: r.width, h: r.height },
      };
    });
    const tabShot = await shot('check_tablet_768x1024.png');
    const tabCov = pngCoverage(tabShot);
    await page.setViewportSize({ width: 1440, height: 900 });
    record('V7', desk.sw <= desk.cw && desk.sh <= desk.ch && tab.sw <= tab.cw && tab.sh <= tab.ch && tab.canvas.w === 768 && tab.canvas.h === 1024 && tabCov.nonBgRatio > 0.15, {
      desktop1440x900: desk,
      tablet768x1024: tab,
      tabletCoverage: tabCov,
    });
  }

  // ---- F1: Zero errors, offline purity, inline SVG favicon, recursive deep-frozen __AEGIS_STATE__
  {
    const externalReqs = allRequests.filter((u) => !u.startsWith(origin) && !u.startsWith('data:'));
    const distFiles = [];
    const walk = (d) => {
      for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
        const f = path.join(d, ent.name);
        if (ent.isDirectory()) walk(f);
        else distFiles.push(f);
      }
    };
    walk(DIST);
    const media = distFiles
      .filter((f) => /\.(png|jpe?g|gif|webp|ico|mp3|ogg|wav|mp4|webm|woff2?|ttf|otf)$/i.test(f))
      .map((f) => toRelPosix(f));
    const urlHits = [];
    for (const f of distFiles) {
      const txt = fs.readFileSync(f, 'utf8');
      for (const m of txt.match(/https?:\/\/[^\s"'`)]+/g) || []) {
        if (!/^http:\/\/www\.w3\.org\//.test(m)) urlHits.push({ file: path.relative(DIST, f).replaceAll('\\', '/'), url: m });
      }
    }
    const html = fs.readFileSync(path.join(DIST, 'index.html'), 'utf8');
    const inlineSvgFavicon = /<link[^>]+rel="icon"[^>]+href="data:image\/svg\+xml/.test(html);
    const probeOk = probeCheck.missing.length === 0 && probeCheck.getterOnly && probeCheck.deepFrozenAll && probeCheck.tamperBlocked && probeCheck.seed === 42;
    record('F1', consoleErrors.length === 0 && pageErrors.length === 0 && httpErrors.length === 0 && externalReqs.length === 0 && media.length === 0 && urlHits.length === 0 && inlineSvgFavicon && probeOk, {
      consoleErrors,
      pageErrors,
      httpErrors,
      externalReqs,
      mediaFiles: media,
      externalUrls: urlHits,
      inlineSvgFavicon,
      probe: probeCheck,
    });
  }
} finally {
  await browser.close();
  server.close();
}

// Assemble final report
for (const c of rubric.criteria) {
  if (!results.has(c.id)) record(c.id, false, { reason: 'criterion not evaluated' });
}
const criteria = rubric.criteria.map((c) => results.get(c.id));
const passedCount = criteria.filter((c) => c.passed).length;
const failedCount = criteria.length - passedCount;
const byCategory = {};
for (const r of criteria) {
  byCategory[r.category] ??= { passed: 0, total: 0 };
  byCategory[r.category].total++;
  if (r.passed) byCategory[r.category].passed++;
}

const distAssetHashes = {};
const collectDistHashes = (d) => {
  for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
    const f = path.join(d, ent.name);
    if (ent.isDirectory()) collectDistHashes(f);
    else {
      const rel = path.relative(DIST, f).replaceAll('\\', '/');
      distAssetHashes[rel] = crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
    }
  }
};
collectDistHashes(DIST);
let sourceBundleSha256 = null;
const manifestPath = path.join(EVAL_DIR, 'manifest_fingerprint.json');
if (fs.existsSync(manifestPath)) {
  try {
    sourceBundleSha256 = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).bundle_sha256 || null;
  } catch {
    sourceBundleSha256 = null;
  }
}

const evalReport = {
  order_id: '10180',
  title: 'AegisDock 轨道模块拼装太空射击',
  generatedAt: new Date().toISOString(),
  node: process.version,
  browser: browserVersion,
  sourceBundleSha256,
  distAssetHashes,
  passed: passedCount,
  failed: failedCount,
  total: criteria.length,
  status: failedCount === 0 ? 'PASS' : 'FAIL',
  byCategory,
  screenshots: {
    docking: toRelPosix(path.join(OUT, 'aegis_docking_1440.png')),
    carrierBoss: toRelPosix(path.join(OUT, 'aegis_carrier_boss_1440.png')),
  },
  criteria,
};

const reportFile = path.join(OUT, 'eval_report.json');
fs.writeFileSync(reportFile, JSON.stringify(evalReport, null, 2) + '\n', 'utf8');
console.log(`\nEVAL RESULT: ${passedCount}/${criteria.length} PASS (failed=${failedCount}) ${JSON.stringify(byCategory)}`);
console.log(`Report: ${reportFile}`);
process.exit(failedCount === 0 ? 0 : 1);
