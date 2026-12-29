#!/usr/bin/env node
/**
 * verify_aegis_sim.mjs — Headless deterministic physics, rigid-body CoM/inertia & world continuity,
 * BFS structural detachment, E+X exploit guard, Boss visual HUD clearance & stage wipe,
 * and Seed=42 replay verifier for AegisDock (ClawHunt Order #10180).
 *
 * Usage:
 *   node 04_rubric_and_eval/verify_aegis_sim.mjs [--out <dir>] [--write-golden]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const EVAL_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(EVAL_DIR, '..');
const SOL = path.join(ROOT, '03_reference_solution');
const INPUTS = path.join(ROOT, '02_inputs');

const E = await import(pathToFileURL(path.join(SOL, 'src', 'sim', 'aegisEngine.ts')).href);
const catalog = JSON.parse(fs.readFileSync(path.join(INPUTS, 'module_catalog.json'), 'utf8'));
const wavesPath = path.join(INPUTS, 'carrier_waves.json');
const waves = JSON.parse(fs.readFileSync(wavesPath, 'utf8'));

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

/** Independent analytical reference for M, CoM, and I = sum(m_i * |p_i - com|^2). */
function analyticRigidBody(modules, hexRadius) {
  const pts = modules.map((m) => {
    const x = hexRadius * 1.5 * m.q;
    const y = hexRadius * Math.sqrt(3) * (m.r + m.q * 0.5);
    const mass = catalog.modules[m.kind].mass;
    return { x, y, mass };
  });
  const M = pts.reduce((a, p) => a + p.mass, 0);
  const cx = pts.reduce((a, p) => a + p.mass * p.x, 0) / M;
  const cy = pts.reduce((a, p) => a + p.mass * p.y, 0) / M;
  const I = pts.reduce((a, p) => a + p.mass * ((p.x - cx) ** 2 + (p.y - cy) ** 2), 0);
  return { M, cx, cy, I };
}

/** Independent reference BFS on axial 6-neighbor graph rooted at (0,0). */
function refBfs(coords, removed) {
  const rm = new Set(removed.map(([q, r]) => `${q},${r}`));
  const alive = new Set(coords.map(([q, r]) => `${q},${r}`).filter((k) => !rm.has(k)));
  const dirs = [[0, -1], [1, -1], [1, 0], [0, 1], [-1, 1], [-1, 0]];
  const vis = new Set(['0,0']);
  const q = [[0, 0]];
  while (q.length) {
    const [cq, cr] = q.shift();
    for (const [dq, dr] of dirs) {
      const nk = `${cq + dq},${cr + dr}`;
      if (alive.has(nk) && !vis.has(nk)) { vis.add(nk); q.push([cq + dq, cr + dr]); }
    }
  }
  const kept = [...alive].filter((k) => vis.has(k)).sort();
  const detached = [...alive].filter((k) => !vis.has(k)).sort();
  return { kept, detached };
}

/**
 * Compute exact visual bounding checks for Carrier Boss hull, orbit ring (with stroke),
 * parts, mini HP bars (width=54), and rotated turret barrels (length = radius + 14, width = 12)
 * against all 3 top HUD panels and all 4 canvas edges (0..1280 x 0..800).
 */
export function evaluateBossVisualClearance(boss, ship, carrierCfg) {
  if (!boss) return { ok: false, minVisualTopY: -1, hudOverlapCount: 1 };
  const hudBoxes = [
    { name: 'topLeft', x0: 16, y0: 14, x1: 334, y1: 88 },
    { name: 'topCenter', x0: 416, y0: 14, x1: 864, y1: 62 },
    { name: 'topRight', x0: 970, y0: 14, x1: 1264, y1: 88 },
  ];
  const rectOverlaps = (ax0, ay0, ax1, ay1, b) => ax0 <= b.x1 && ax1 >= b.x0 && ay0 <= b.y1 && ay1 >= b.y0;
  let minVisualTopY = Infinity;
  let hudOverlapCount = 0;

  const checkBox = (x0, y0, x1, y1) => {
    minVisualTopY = Math.min(minVisualTopY, y0);
    if (x0 < 0 || x1 > 1280 || y0 <= 0 || y1 > 800) hudOverlapCount++;
    for (const hb of hudBoxes) {
      if (rectOverlaps(x0, y0, x1, y1, hb)) hudOverlapCount++;
    }
  };

  // Main armored hull (-222..222, -76..76 + stroke) and orbit ring (r=132 + half lineWidth 2)
  const scale = boss.entering
    ? 0.65 + 0.35 * (1 - Math.pow(1 - Math.min(1, (boss.entryT || 0) / Math.max(0.01, carrierCfg.entrySeconds)), 3))
    : 1;
  checkBox(boss.x - 223.5 * scale, boss.y - 77.5 * scale, boss.x + 223.5 * scale, boss.y + 77.5 * scale);
  checkBox(boss.x - 134 * scale, boss.y - 134 * scale, boss.x + 134 * scale, boss.y + 134 * scale);

  const partRadii = new Map(carrierCfg.parts.map((p) => [p.id, p.radius]));
  for (const p of boss.parts) {
    const rad = p.radius ?? partRadii.get(p.id) ?? 24;
    const px = boss.x + (p.x - boss.x) * scale;
    const py = boss.y + (p.y - boss.y) * scale;
    const halfW = Math.max(rad, 27) * scale;
    checkBox(px - halfW, py - rad * scale, px + halfW, py + (rad + 12.5) * scale);
    if (p.kind === 'turret' && p.alive) {
      const aim = Math.atan2(ship.y - p.y, ship.x - p.x);
      const len = (rad + 14) * scale;
      const hw = 6 * scale;
      const ca = Math.cos(aim);
      const sa = Math.sin(aim);
      const corners = [
        [0, -hw],
        [len, -hw],
        [len, hw],
        [0, hw],
      ].map(([lx, ly]) => [px + lx * ca - ly * sa, py + lx * sa + ly * ca]);
      const xs = corners.map((c) => c[0]);
      const ys = corners.map((c) => c[1]);
      checkBox(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys));
    }
  }
  return { ok: hudOverlapCount === 0 && minVisualTopY > 62, minVisualTopY: Number(minVisualTopY.toFixed(2)), hudOverlapCount };
}

export function runSimChecks() {
  const checks = {};

  // ---- Q1: Rigid-body Mass, Center of Mass, Moment of Inertia I = sum(m_i r_i^2) < 1e-4, AND A2 world-anchor continuity
  {
    const configs = [
      [{ q: 0, r: -1, kind: 'laser' }],
      [{ q: 1, r: 0, kind: 'reactor' }, { q: 2, r: 0, kind: 'laser' }],
      [{ q: -1, r: 1, kind: 'thruster' }, { q: 1, r: 0, kind: 'reactor' }, { q: 0, r: -1, kind: 'laser' }, { q: 0, r: -2, kind: 'shield' }],
      [{ q: 1, r: -1, kind: 'laser' }, { q: 2, r: -2, kind: 'reactor' }, { q: 2, r: -1, kind: 'shield' }, { q: -1, r: 0, kind: 'thruster' }],
      [{ q: 0, r: -1, kind: 'laser' }, { q: 0, r: 1, kind: 'thruster' }, { q: 1, r: -1, kind: 'shield' }, { q: -1, r: 1, kind: 'shield' }, { q: 1, r: 0, kind: 'reactor' }, { q: -1, r: 0, kind: 'reactor' }],
      [{ q: -1, r: 0, kind: 'reactor' }, { q: -2, r: 0, kind: 'reactor' }, { q: -3, r: 0, kind: 'shield' }],
    ];
    let maxRelErr = 0;
    const detail = [];
    for (const cfgMods of configs) {
      const st = E.createAegisGame(catalog, waves, 42, { bareCore: true });
      for (const m of cfgMods) E.attachModule(st, m.q, m.r, m.kind, false);
      const ref = analyticRigidBody([{ q: 0, r: 0, kind: 'core' }, ...cfgMods], catalog.arena.hexRadius);
      const errM = Math.abs(st.ship.mass - ref.M) / Math.max(1, ref.M);
      const errCx = Math.abs(st.ship.comX - ref.cx) / Math.max(1, Math.hypot(ref.cx, ref.cy));
      const errCy = Math.abs(st.ship.comY - ref.cy) / Math.max(1, Math.hypot(ref.cx, ref.cy));
      const errI = Math.abs(st.ship.inertia - ref.I) / Math.max(1, ref.I);
      const err = Math.max(errM, errCx, errCy, errI);
      maxRelErr = Math.max(maxRelErr, err);
      detail.push({ mods: st.ship.modules.length, mass: st.ship.mass, com: [Number(st.ship.comX.toFixed(4)), Number(st.ship.comY.toFixed(4))], inertia: Number(st.ship.inertia.toFixed(4)), refInertia: Number(ref.I.toFixed(4)), maxErr: err });
    }

    // Dynamic inertia check: adding outer reactor mass lowers angular velocity
    const light = E.createAegisGame(catalog, waves, 42, { bareCore: true });
    const heavy = E.createAegisGame(catalog, waves, 42, { bareCore: true });
    E.attachModule(heavy, 1, 0, 'reactor', false);
    E.attachModule(heavy, 2, 0, 'reactor', false);
    E.attachModule(heavy, 3, 0, 'shield', false);
    for (let i = 0; i < 12; i++) {
      E.stepAegis(light, E.AEGIS_INPUT.TURN_RIGHT);
      E.stepAegis(heavy, E.AEGIS_INPUT.TURN_RIGHT);
    }
    const inertiaSlowsTurn = heavy.ship.angVel < light.ship.angVel * 0.6;

    // A2 continuity check: destroying bridge (1,0) on rotated asymmetric ship must NOT teleport core (0,0)
    const cont = E.createAegisGame(catalog, waves, 42, { bareCore: true });
    cont.ship.angle = 0.63;
    E.syncModuleWorldPositions(cont.ship);
    E.attachModule(cont, 1, 0, 'reactor', false);
    E.attachModule(cont, 2, 0, 'reactor', false);
    E.attachModule(cont, 3, 0, 'reactor', false);
    const coreBefore = { x: cont.ship.modules[0].worldX, y: cont.ship.modules[0].worldY };
    E.destroyModuleAt(cont, 1, 0);
    const coreAfter = { x: cont.ship.modules[0].worldX, y: cont.ship.modules[0].worldY };
    const maxWorldJumpPx = Math.hypot(coreAfter.x - coreBefore.x, coreAfter.y - coreBefore.y);

    // A2 bullet order-invariance check: second non-hitting bullet must never hit core after bridge destruction
    const runOrder = (bridgeFirst) => {
      const s = E.createAegisGame(catalog, waves, 42, { bareCore: true });
      E.attachModule(s, 1, 0, 'reactor', false, { preserveWorldAnchor: false });
      E.attachModule(s, 2, 0, 'reactor', false, { preserveWorldAnchor: false });
      E.attachModule(s, 3, 0, 'reactor', false, { preserveWorldAnchor: false });
      s.ship.shield = 0;
      s.ship.shieldRegen = 0;
      const bridge = s.ship.modules.find((m) => m.q === 1 && m.r === 0);
      bridge.hp = 8;
      const b1 = { id: 9101, owner: 'enemy', x: bridge.worldX, y: bridge.worldY - 2, px: bridge.worldX, py: bridge.worldY - 2, vx: 0, vy: 120, radius: 5, damage: 8, life: 1, color: '#ff5d8f' };
      const b2 = { id: 9102, owner: 'enemy', x: 633, y: 650, px: 633, py: 650, vx: 0, vy: -240, radius: 5, damage: 8, life: 1, color: '#ff5d8f' };
      s.projectiles.push(...(bridgeFirst ? [b1, b2] : [b2, b1]));
      E.stepAegis(s, 0);
      return s.ship.modules.find((m) => m.kind === 'core').hp;
    };
    const hpOrderA = runOrder(true);
    const hpOrderB = runOrder(false);
    const worldContinuityOk = maxWorldJumpPx < 1e-9 && hpOrderA === 140 && hpOrderB === 140;

    checks.Q1 = {
      passed: maxRelErr < 1e-4 && inertiaSlowsTurn && worldContinuityOk,
      metrics: { configsTested: configs.length, maxRelErr, threshold: 1e-4, lightAngVel: Number(light.ship.angVel.toFixed(4)), heavyAngVel: Number(heavy.ship.angVel.toFixed(4)), inertiaSlowsTurn, maxWorldJumpPx, bulletOrderCoreHp: [hpOrderA, hpOrderB], samples: detail.slice(0, 3) },
    };
  }

  // ---- Q2 & F7 (headless): BFS structural connectivity detachment across 4 topologies (incl. outer-ring loop) + salvage count
  {
    const cases = [
      {
        name: 'linear-chain-cut',
        build: [[1, 0, 'reactor'], [2, 0, 'laser'], [3, 0, 'shield']],
        destroy: [[1, 0]],
      },
      {
        name: 'y-branch-bridge-cut',
        build: [[0, -1, 'laser'], [0, -2, 'reactor'], [1, -2, 'laser'], [-1, -1, 'thruster'], [0, 1, 'thruster']],
        destroy: [[0, -1]],
      },
      {
        name: 'outer-ring-redundant-loop-survives',
        build: [[1, 0, 'reactor'], [2, 0, 'laser'], [2, -1, 'shield'], [1, -1, 'reactor'], [0, -1, 'laser'], [3, -1, 'thruster']],
        destroy: [[1, 0]],
      },
      {
        name: 'double-cut-isolates-two-branches',
        build: [[1, 0, 'reactor'], [2, 0, 'laser'], [-1, 0, 'reactor'], [-2, 0, 'shield'], [0, 1, 'thruster']],
        destroy: [[1, 0], [-1, 0]],
      },
    ];
    const results = [];
    let allExact = true;
    for (const tc of cases) {
      const st = E.createAegisGame(catalog, waves, 42, { bareCore: true });
      for (const [q, r, kind] of tc.build) E.attachModule(st, q, r, kind, false);
      const detachedCoords = [];
      for (const [dq, dr] of tc.destroy) {
        const res = E.destroyModuleAt(st, dq, dr);
        for (const m of res.detached) detachedCoords.push(`${m.q},${m.r}`);
      }
      detachedCoords.sort();
      const keptCoords = st.ship.modules.map((m) => `${m.q},${m.r}`).sort();
      const ref = refBfs([[0, 0], ...tc.build.map(([q, r]) => [q, r])], tc.destroy);
      const match =
        JSON.stringify(keptCoords) === JSON.stringify(ref.kept) &&
        JSON.stringify(detachedCoords) === JSON.stringify(ref.detached) &&
        st.salvage.length === ref.detached.length;
      if (!match) allExact = false;
      results.push({ name: tc.name, match, kept: keptCoords, detached: detachedCoords, salvageSpawned: st.salvage.length });
    }
    checks.Q2 = { passed: allExact, metrics: { casesTested: cases.length, results } };
  }

  // ---- F6 (headless): Reactor energy ceiling/regen (incl. 13-shield extreme config) & Thruster thrust/torque boost
  {
    const st = E.createAegisGame(catalog, waves, 42, { bareCore: true });
    const e0 = st.ship.energyMax;
    const er0 = st.ship.energyRegen;
    const t0 = st.ship.thrustPower;
    const q0 = st.ship.torquePower;
    E.attachModule(st, 1, 0, 'reactor', true);
    const e1 = st.ship.energyMax;
    const er1 = st.ship.energyRegen;
    E.attachModule(st, -1, 0, 'thruster', true);
    const t1 = st.ship.thrustPower;
    const q1 = st.ship.torquePower;

    // B2 extreme config: mount 13 shields then attach reactor -> delta must still be exact +16
    const sh = E.createAegisGame(catalog, waves, 42, { bareCore: true });
    const ringCoords = [
      [0, -1], [1, -1], [1, 0], [0, 1], [-1, 1], [-1, 0],
      [0, -2], [1, -2], [2, -2], [2, -1], [2, 0], [1, 1], [0, 2],
    ];
    for (const [q, r] of ringCoords) E.attachModule(sh, q, r, 'shield', false);
    const erBefore13 = sh.ship.energyRegen;
    E.attachModule(sh, -1, 2, 'reactor', false);
    const erDelta13 = sh.ship.energyRegen - erBefore13;

    checks.F6_sim = {
      passed:
        e1 - e0 === catalog.modules.reactor.energyBonus &&
        er1 - er0 === catalog.modules.reactor.energyRegen &&
        erDelta13 === catalog.modules.reactor.energyRegen &&
        t1 - t0 === catalog.modules.thruster.thrustBonus &&
        q1 - q0 === catalog.modules.thruster.torqueBonus,
      metrics: { energyDelta: e1 - e0, energyRegenDelta: er1 - er0, energyRegenDeltaWith13Shields: erDelta13, thrustDelta: t1 - t0, torqueDelta: q1 - q0 },
    };
  }

  // ---- A1 (edge docking) / A3 / B1 / B3 / C1 integrity guardrails
  {
    // A1 edge docking: bare core at top/bottom/left/right edges, corners & rotated must NEVER dock out-of-bounds or teleport into an enemy bullet
    const stEdge = E.createAegisGame(catalog, waves, 42, { bareCore: true });
    stEdge.ship.x = 640;
    stEdge.ship.y = 33.3;
    stEdge.ship.vx = 0;
    stEdge.ship.vy = 0;
    stEdge.ship.angle = 0;
    stEdge.ship.shield = 0;
    stEdge.ship.shieldRegen = 0;
    E.syncModuleWorldPositions(stEdge.ship);
    E.spawnSalvage(stEdge, 'laser', 640, 18, 0, 0);
    stEdge.projectiles.push({ id: 9201, owner: 'enemy', x: 640, y: 80, px: 640, py: 80, vx: 0, vy: -240, radius: 5, damage: 8, life: 1, color: '#ff5d8f' });
    const coreY0 = stEdge.ship.modules[0].worldY;
    E.stepAegis(stEdge, E.AEGIS_INPUT.MAGNET);
    const coreY1 = stEdge.ship.modules[0].worldY;
    E.stepAegis(stEdge, E.AEGIS_INPUT.MAGNET);
    const coreY2 = stEdge.ship.modules[0].worldY;
    const edgePad = catalog.arena.hexRadius * 1.15 + 8 - 1e-3;
    const edgeBulletCoreHp = stEdge.ship.modules.find((m) => m.kind === 'core').hp;
    let edgeAllBoundsOk =
      edgeBulletCoreHp === 140 &&
      Math.abs(coreY1 - coreY0) < 1e-9 &&
      Math.abs(coreY2 - coreY0) < 1e-9 &&
      stEdge.ship.modules.every((m) => m.worldX >= edgePad && m.worldX <= 1280 - edgePad && m.worldY >= edgePad && m.worldY <= 800 - edgePad);

    const edgeCases = [
      [640, 33.3, 0, 640, 18],
      [640, 766.7, 0, 640, 782],
      [33.3, 400, 0, 18, 400],
      [1246.7, 400, 0, 1262, 400],
      [33.3, 33.3, 0.7, 18, 18],
      [1246.7, 33.3, -0.5, 1262, 18],
      [33.3, 766.7, 1.1, 18, 782],
      [1246.7, 766.7, -1.2, 1262, 782],
    ];
    let edgeMaxJumpPx = Math.max(Math.abs(coreY1 - coreY0), Math.abs(coreY2 - coreY0));
    for (const [sx, sy, ang, svx, svy] of edgeCases) {
      const se = E.createAegisGame(catalog, waves, 42, { bareCore: true, invulnerable: true });
      se.ship.x = sx;
      se.ship.y = sy;
      se.ship.angle = ang;
      E.syncModuleWorldPositions(se.ship);
      E.spawnSalvage(se, 'laser', svx, svy, 0, 0);
      for (let t = 0; t < 4; t++) {
        const prevCore = { x: se.ship.modules[0].worldX, y: se.ship.modules[0].worldY };
        E.stepAegis(se, E.AEGIS_INPUT.MAGNET);
        const nowCore = { x: se.ship.modules[0].worldX, y: se.ship.modules[0].worldY };
        edgeMaxJumpPx = Math.max(edgeMaxJumpPx, Math.hypot(nowCore.x - prevCore.x, nowCore.y - prevCore.y));
        if (!se.ship.modules.every((m) => m.worldX >= edgePad && m.worldX <= 1280 - edgePad && m.worldY >= edgePad && m.worldY <= 800 - edgePad)) {
          edgeAllBoundsOk = false;
        }
      }
    }
    // B5 direct attachModule() boundary guard & C3 positive valid-slot edge docking
    const stDirEdge = E.createAegisGame(catalog, waves, 42, { bareCore: true });
    stDirEdge.ship.x = 640;
    stDirEdge.ship.y = 33.3;
    stDirEdge.ship.angle = 0;
    E.syncModuleWorldPositions(stDirEdge.ship);
    const directOobAttach = E.attachModule(stDirEdge, 0, -1, 'laser', false);
    const directOobBlocked = directOobAttach === null && stDirEdge.ship.modules.length === 1;

    // B3: non-default preserveWorldAnchor:false at arena boundary must NOT shift core outside bounds
    const stNoAnchor = E.createAegisGame(catalog, waves, 42, { bareCore: true, invulnerable: true });
    stNoAnchor.ship.x = 640;
    stNoAnchor.ship.y = 33.3;
    stNoAnchor.ship.angle = 0;
    E.syncModuleWorldPositions(stNoAnchor.ship);
    const noAnchorAttach = E.attachModule(stNoAnchor, 0, 1, 'reactor', false, { preserveWorldAnchor: false });
    const noAnchorOobBlocked =
      noAnchorAttach === null &&
      stNoAnchor.ship.modules.length === 1 &&
      Math.abs(stNoAnchor.ship.modules[0].worldY - 33.3) < 1e-9;

    const stValidEdge = E.createAegisGame(catalog, waves, 42, { bareCore: true, invulnerable: true });
    stValidEdge.ship.x = 640;
    stValidEdge.ship.y = 33.3;
    stValidEdge.ship.angle = 0;
    E.syncModuleWorldPositions(stValidEdge.ship);
    E.spawnSalvage(stValidEdge, 'laser', 640, 72, 0, 0);
    for (let t = 0; t < 30; t++) E.stepAegis(stValidEdge, E.AEGIS_INPUT.MAGNET);
    const edgeValidSlotDocked = stValidEdge.ship.modules.length === 2 && Math.abs(stValidEdge.ship.modules[0].worldY - 33.3) < 1e-6;

    const edgeDockOk = edgeAllBoundsOk && edgeMaxJumpPx < 1e-6 && directOobBlocked && noAnchorOobBlocked && edgeValidSlotDocked;

    // C3: BFS-detached fractional-HP (<1) module must preserve exact 0.4 HP and re-dock cleanly with 0 score gain
    const stBfsFloat = E.createAegisGame(catalog, waves, 42, { bareCore: true, invulnerable: true });
    stBfsFloat.enemies.length = 0;
    E.attachModule(stBfsFloat, 1, 0, 'reactor', false);
    const outerBfsMod = E.attachModule(stBfsFloat, 2, 0, 'shield', false);
    outerBfsMod.hp = 0.4;
    E.destroyModuleAt(stBfsFloat, 1, 0);
    const bfsSalvageHp = stBfsFloat.salvage[0] ? stBfsFloat.salvage[0].hp : null;
    for (let i = 0; i < 180; i++) E.stepAegis(stBfsFloat, E.AEGIS_INPUT.MAGNET);
    const redockedBfs = stBfsFloat.ship.modules.find((m) => m.kind === 'shield');
    const bfsFloatHpOk =
      bfsSalvageHp !== null &&
      Math.abs(bfsSalvageHp - 0.4) < 1e-6 &&
      stBfsFloat.score === 0 &&
      stBfsFloat.salvage.length === 0 &&
      Boolean(redockedBfs) &&
      Math.abs(redockedBfs.hp - 0.4) < 1e-6;

    // A3 & B5/B8: E + X on same tick must NOT instantly re-dock or inflate fractional (<1) HP; continuous low-energy/low-shield reference proves 0 bonus on jettison tick, cooldown ticks, AND re-dock tick!
    const stA3 = E.createAegisGame(catalog, waves, 42, { invulnerable: true });
    stA3.enemies.length = 0;
    const rMod = stA3.ship.modules.find((m) => m.kind === 'reactor');
    rMod.hp = 0.4;
    stA3.ship.energy = 15;
    // Continuous energy reference across jettison tick + cooldown + re-dock (stepAegis regenerates with pre-tick rate, then handles jettison/dock)
    let maxEnergyExcess = 0;
    const energyBeforeJettison = stA3.ship.energy;
    const energyRegenBeforeJettison = stA3.ship.energyRegen;
    E.stepAegis(stA3, E.AEGIS_INPUT.MAGNET | E.AEGIS_INPUT.JETTISON);
    const expectedAfterJettison = Math.min(stA3.ship.energyMax, energyBeforeJettison + energyRegenBeforeJettison * stA3.dt);
    maxEnergyExcess = Math.max(maxEnergyExcess, stA3.ship.energy - expectedAfterJettison);
    const afterSameTick = {
      mods: stA3.ship.modules.length,
      salvage: stA3.salvage.length,
      salvageHp: stA3.salvage[0] ? stA3.salvage[0].hp : null,
      score: stA3.score,
    };
    let reactorEnergyBonusOnRedock = null;
    for (let i = 0; i < 180; i++) {
      const modsBefore = stA3.ship.modules.length;
      stA3.ship.energy = 15;
      const regenBefore = stA3.ship.energyRegen;
      E.stepAegis(stA3, E.AEGIS_INPUT.MAGNET);
      const expectedAfter = Math.min(stA3.ship.energyMax, 15 + regenBefore * stA3.dt);
      const delta = stA3.ship.energy - expectedAfter;
      maxEnergyExcess = Math.max(maxEnergyExcess, delta);
      if (stA3.ship.modules.length > modsBefore) {
        reactorEnergyBonusOnRedock = delta;
        break;
      }
    }
    const redockedReactor = stA3.ship.modules.find((m) => m.kind === 'reactor');
    // Also verify player-owned shield module jettison tick + cooldown + re-dock grants 0 shield bonus
    const stA3Shield = E.createAegisGame(catalog, waves, 42, { bareCore: true, invulnerable: true });
    stA3Shield.enemies.length = 0;
    E.attachModule(stA3Shield, 1, 0, 'shield', false);
    stA3Shield.ship.shield = 0;
    let maxShieldExcess = 0;
    const shieldRegenBeforeJettison = stA3Shield.ship.shieldRegen;
    E.stepAegis(stA3Shield, E.AEGIS_INPUT.MAGNET | E.AEGIS_INPUT.JETTISON);
    const expectedShieldAfterJettison = Math.min(stA3Shield.ship.shieldMax, shieldRegenBeforeJettison * stA3Shield.dt);
    maxShieldExcess = Math.max(maxShieldExcess, stA3Shield.ship.shield - expectedShieldAfterJettison);
    let shieldBonusOnRedock = null;
    for (let i = 0; i < 180; i++) {
      const modsBefore = stA3Shield.ship.modules.length;
      stA3Shield.ship.shield = 0;
      const regenBefore = stA3Shield.ship.shieldRegen;
      E.stepAegis(stA3Shield, E.AEGIS_INPUT.MAGNET);
      const expectedAfter = Math.min(stA3Shield.ship.shieldMax, regenBefore * stA3Shield.dt);
      const delta = stA3Shield.ship.shield - expectedAfter;
      maxShieldExcess = Math.max(maxShieldExcess, delta);
      if (stA3Shield.ship.modules.length > modsBefore) {
        shieldBonusOnRedock = delta;
        break;
      }
    }
    const a3Ok =
      afterSameTick.mods === 3 &&
      afterSameTick.salvage === 1 &&
      afterSameTick.salvageHp !== null &&
      Math.abs(afterSameTick.salvageHp - 0.4) < 1e-6 &&
      afterSameTick.score === 0 &&
      stA3.score === 0 &&
      stA3.salvage.length === 0 &&
      Boolean(redockedReactor) &&
      Math.abs(redockedReactor.hp - 0.4) < 1e-6 &&
      reactorEnergyBonusOnRedock !== null &&
      maxEnergyExcess <= 1e-9 &&
      shieldBonusOnRedock !== null &&
      maxShieldExcess <= 1e-9;

    // B1: transitive jettison selector on 3 damaged reactors (8/32, 11/32, 17/32) strictly picks ring 1 (8/32)
    const stB1 = E.createAegisGame(catalog, waves, 42, { bareCore: true });
    E.attachModule(stB1, 1, 0, 'reactor', false).hp = 8;
    E.attachModule(stB1, 2, 0, 'reactor', false).hp = 11;
    E.attachModule(stB1, 3, 0, 'reactor', false).hp = 17;
    const jChosen = E.jettisonModule(stB1);
    const b1Ok = Boolean(jChosen && jChosen.q === 1 && jChosen.r === 0);

    // B3: large 3-laser forward stack thrusting up 300 ticks stays inside arena and all 4 volley shots survive
    const stB3 = E.createAegisGame(catalog, waves, 42, { bareCore: true, invulnerable: true });
    E.attachModule(stB3, 0, -1, 'laser', false);
    E.attachModule(stB3, 0, -2, 'laser', false);
    E.attachModule(stB3, 0, -3, 'laser', false);
    stB3.enemies.length = 0;
    for (let i = 0; i < 300; i++) E.stepAegis(stB3, E.AEGIS_INPUT.THRUST_UP);
    const minModY = Math.min(...stB3.ship.modules.map((m) => m.worldY));
    stB3.projectiles.length = 0;
    stB3.ship.energy = stB3.ship.energyMax;
    for (const m of stB3.ship.modules) m.fireCd = 0;
    E.stepAegis(stB3, E.AEGIS_INPUT.FIRE);
    const playerBolts = stB3.projectiles.filter((p) => p.owner === 'player').length;
    const b3Ok = minModY > 0 && playerBolts === 4;

    // C1: cannot attach duplicate core or non-integer axial coords
    const stC1 = E.createAegisGame(catalog, waves, 42, { bareCore: true });
    const dupCore = E.attachModule(stC1, 1, 0, 'core', false);
    const badFrac = E.attachModule(stC1, 0.5, -1, 'laser', false);
    const c1Ok = dupCore === null && badFrac === null;

    checks.integrity_guards = {
      passed: edgeDockOk && bfsFloatHpOk && a3Ok && b1Ok && b3Ok && c1Ok,
      metrics: {
        edgeDockOk,
        directOobBlocked,
        noAnchorOobBlocked,
        edgeValidSlotDocked,
        edgeBulletCoreHp,
        edgeMaxJumpPx,
        bfsFloatHpOk,
        bfsRedockedHp: redockedBfs ? Number(redockedBfs.hp.toFixed(4)) : null,
        a3Ok,
        reactorEnergyBonusOnRedock,
        shieldBonusOnRedock,
        afterSameTick,
        redockedHp: redockedReactor ? Number(redockedReactor.hp.toFixed(4)) : null,
        b1Ok,
        b3Ok,
        minModY: Number(minModY.toFixed(2)),
        playerBolts,
        c1Ok,
      },
    };
  }

  // ---- Q6: Localized module hitbox targeting (nose, rotated flank, direct core, full & partial shield, swept high-speed)
  {
    const st = E.createAegisGame(catalog, waves, 42, { bareCore: true });
    E.attachModule(st, 0, -1, 'laser', false);
    E.attachModule(st, 1, 0, 'reactor', false);
    st.ship.shield = 0;
    st.ship.shieldRegen = 0;
    const coreBefore = st.ship.modules.find((m) => m.kind === 'core').hp;
    const laser = st.ship.modules.find((m) => m.q === 0 && m.r === -1);
    const laserBefore = laser.hp;
    st.projectiles.push({ id: 9001, owner: 'enemy', x: laser.worldX, y: laser.worldY - 26, px: laser.worldX, py: laser.worldY - 26, vx: 0, vy: 360, radius: 5, damage: 15, life: 2, color: '#ff5d8f' });
    for (let i = 0; i < 12; i++) E.stepAegis(st, 0);
    const coreAfterOuterHit = st.ship.modules.find((m) => m.kind === 'core').hp;
    const laserAfter = st.ship.modules.find((m) => m.q === 0 && m.r === -1).hp;

    // Full shield absorption: exact shield drop of 15 and 0 module HP loss
    st.ship.shield = 40;
    const shieldBeforeFull = st.ship.shield;
    const laserBeforeShield = laserAfter;
    st.projectiles.push({ id: 9002, owner: 'enemy', x: laser.worldX, y: laser.worldY - 26, px: laser.worldX, py: laser.worldY - 26, vx: 0, vy: 360, radius: 5, damage: 15, life: 2, color: '#ff5d8f' });
    for (let i = 0; i < 12; i++) E.stepAegis(st, 0);
    const shieldDropFull = shieldBeforeFull - st.ship.shield;
    const laserAfterShield = st.ship.modules.find((m) => m.q === 0 && m.r === -1).hp;

    // Partial shield absorption: shield=6, damage=15 -> shield=0, module loses 9, emits BOTH shieldHit & moduleHit
    st.ship.shield = 6;
    const laserBeforePartial = laserAfterShield;
    let sawShieldHit = false;
    let sawModuleHit = false;
    st.projectiles.push({ id: 9003, owner: 'enemy', x: laser.worldX, y: laser.worldY - 26, px: laser.worldX, py: laser.worldY - 26, vx: 0, vy: 360, radius: 5, damage: 15, life: 2, color: '#ff5d8f' });
    for (let i = 0; i < 12; i++) {
      E.stepAegis(st, 0);
      for (const ev of st.events) {
        if (ev.type === 'shieldHit') sawShieldHit = true;
        if (ev.type === 'moduleHit') sawModuleHit = true;
      }
    }
    const partialOk = st.ship.shield === 0 && laserBeforePartial - st.ship.modules.find((m) => m.q === 0 && m.r === -1).hp === 9 && sawShieldHit && sawModuleHit;

    // Rotated flank hit + direct core hit + TRUE swept tunneling bullet (both endpoints outside 23.36px hit circle!) + near-miss anti-FP
    const stRot = E.createAegisGame(catalog, waves, 42, { bareCore: true });
    stRot.ship.angle = Math.PI / 3;
    E.syncModuleWorldPositions(stRot.ship);
    E.attachModule(stRot, 1, 0, 'reactor', false);
    stRot.ship.shield = 0;
    stRot.ship.shieldRegen = 0;
    const flank = stRot.ship.modules.find((m) => m.q === 1 && m.r === 0);
    const flankHp0 = flank.hp;
    const coreRot = stRot.ship.modules.find((m) => m.kind === 'core');
    const coreHp0 = coreRot.hp;
    // Both start (flank.worldX - 45) and end (flank.worldX + 45) are strictly outside R_eff = 23.36px; only segment-circle sweep hits
    stRot.projectiles.push({ id: 9004, owner: 'enemy', x: flank.worldX - 45, y: flank.worldY, px: flank.worldX - 45, py: flank.worldY, vx: 5400, vy: 0, radius: 4, damage: 12, life: 1, color: '#ff5d8f' });
    E.stepAegis(stRot, 0);
    const sweptFlankOk = flankHp0 - flank.hp === 12 && coreRot.hp === coreHp0;
    // Near-miss parallel trajectory at offset +30px (> 23.36px) must NOT hit flank or core
    const flankHpBeforeMiss = flank.hp;
    stRot.projectiles.push({ id: 9006, owner: 'enemy', x: flank.worldX - 45, y: flank.worldY + 30, px: flank.worldX - 45, py: flank.worldY + 30, vx: 5400, vy: 0, radius: 4, damage: 12, life: 1, color: '#ff5d8f' });
    E.stepAegis(stRot, 0);
    const sweptNearMissOk = flank.hp === flankHpBeforeMiss && coreRot.hp === coreHp0;
    // Direct core hit on opposite exposed side
    stRot.projectiles.push({ id: 9005, owner: 'enemy', x: coreRot.worldX, y: coreRot.worldY - 12, px: coreRot.worldX, py: coreRot.worldY - 12, vx: 0, vy: 600, radius: 4, damage: 10, life: 1, color: '#ff5d8f' });
    E.stepAegis(stRot, 0);
    const directCoreOk = coreHp0 - coreRot.hp === 10;

    // B4 + B9 cross-boundary high-speed swept hit where BOTH endpoints (x=65 and x=-65) lie strictly outside core hit circle (R_eff=23.36px around x=33.3) AND endpoint < -40 cull margin
    const stSweptEdge = E.createAegisGame(catalog, waves, 42, { bareCore: true });
    stSweptEdge.ship.x = 33.3;
    stSweptEdge.ship.y = 400;
    stSweptEdge.ship.angle = 0;
    stSweptEdge.ship.shield = 0;
    stSweptEdge.ship.shieldRegen = 0;
    E.syncModuleWorldPositions(stSweptEdge.ship);
    const edgeCore = stSweptEdge.ship.modules[0];
    const edgeCoreHp0 = edgeCore.hp;
    stSweptEdge.projectiles.push({ id: 9007, owner: 'enemy', x: 65, y: 400, px: 65, py: 400, vx: -7800, vy: 0, radius: 4, damage: 12, life: 1, color: '#ff5d8f' });
    E.stepAegis(stSweptEdge, 0);
    const sweptEdgeCullOk = edgeCoreHp0 - edgeCore.hp === 12;

    // B2 & B6: final valid life segment swept hit (positive: 16.667ms & 8.333ms hit; negative: 2ms, 0ms, -10ms expire BEFORE hitting!)
    const runFinalLifeCheck = (remLife, expectHit) => {
      const s = E.createAegisGame(catalog, waves, 42, { bareCore: true });
      s.ship.x = 33.3;
      s.ship.y = 400;
      s.ship.angle = 0;
      s.ship.shield = 0;
      s.ship.shieldRegen = 0;
      E.syncModuleWorldPositions(s.ship);
      const hp0 = s.ship.modules[0].hp;
      s.projectiles.push({ id: 9008, owner: 'enemy', x: 80, y: 400, px: 80, py: 400, vx: -7800, vy: 0, radius: 4, damage: 12, life: remLife, color: '#ff5d8f' });
      E.stepAegis(s, 0);
      const dmg = hp0 - s.ship.modules[0].hp;
      return (expectHit ? dmg === 12 : dmg === 0) && s.projectiles.length === 0;
    };
    const finalLifeHitOk =
      runFinalLifeCheck(1 / 60, true) &&
      runFinalLifeCheck(0.5 / 60, true) &&
      runFinalLifeCheck(0.002, false) &&
      runFinalLifeCheck(0, false) &&
      runFinalLifeCheck(-0.01, false);

    // B2/B4 cross-category player projectile earliest-contact-time: test BOTH directions (Boss in front of enemy AND enemy in front of Boss) with valid archetype & finite-coordinate check
    const crossCategoryFirstHitOk = (() => {
      const runCase = (enemyInFront) => {
        const s = E.createAegisGame(catalog, waves, 42, { invulnerable: true });
        E.jumpToCarrierBoss(s, 1);
        s.enemies.length = 0;
        s.projectiles.length = 0;
        const bay = s.boss.parts.find((p) => p.id === 'bayR' && p.alive);
        if (!bay) return false;
        const bayHp0 = bay.hp;
        const enemyY = enemyInFront ? bay.y + bay.radius + 26 : bay.y - bay.radius - 26;
        s.enemies.push({
          id: 9901,
          kind: 'interceptor',
          x: bay.x,
          y: enemyY,
          vx: 0,
          vy: 0,
          hp: 30,
          maxHp: 30,
          radius: 12,
          score: 80,
          fireCd: 10,
          age: 0,
          dropKind: 'laser',
          hitFlash: 0,
          color: '#ff5d8f',
        });
        const enemyHp0 = s.enemies[0].hp;
        const startY = Math.max(bay.y + bay.radius, enemyY + 12) + 24;
        s.projectiles.push({
          id: 9902,
          owner: 'player',
          x: bay.x,
          y: startY,
          px: bay.x,
          py: startY,
          vx: 0,
          vy: -9000,
          radius: 4,
          damage: 11,
          life: 1,
          color: '#22d3ee',
        });
        E.stepAegis(s, 0);
        const enemy = s.enemies[0];
        const finiteOk = Boolean(enemy && Number.isFinite(enemy.x) && Number.isFinite(enemy.y) && Number.isFinite(enemy.vx) && Number.isFinite(enemy.vy));
        if (!finiteOk) return false;
        return enemyInFront
          ? enemyHp0 - enemy.hp === 11 && bay.hp === bayHp0
          : bayHp0 - bay.hp === 11 && enemy.hp === enemyHp0;
      };
      return runCase(false) && runCase(true);
    })();

    // B9 outer-ring priority over core on a single bullet intersecting BOTH outer module and core in the same tick
    const stOuterPrio = E.createAegisGame(catalog, waves, 42, { bareCore: true });
    E.attachModule(stOuterPrio, 0, -1, 'laser', false);
    stOuterPrio.ship.shield = 0;
    stOuterPrio.ship.shieldRegen = 0;
    const prioCore = stOuterPrio.ship.modules.find((m) => m.kind === 'core');
    const prioOuter = stOuterPrio.ship.modules.find((m) => m.q === 0 && m.r === -1);
    const pCore0 = prioCore.hp;
    const pOuter0 = prioOuter.hp;
    // High-speed segment starting below core and sweeping straight up through BOTH core and outer module in one tick
    stOuterPrio.projectiles.push({ id: 9009, owner: 'enemy', x: prioCore.worldX, y: prioCore.worldY + 35, px: prioCore.worldX, py: prioCore.worldY + 35, vx: 0, vy: -9000, radius: 4, damage: 14, life: 1, color: '#ff5d8f' });
    E.stepAegis(stOuterPrio, 0);
    const outerPrioritySameTickOk = pOuter0 - prioOuter.hp === 14 && prioCore.hp === pCore0;

    // C1 same-ring earliest-contact-time invariance (independent of module mount order)
    const runSameRingOrder = (mountAFirst) => {
      const s = E.createAegisGame(catalog, waves, 42, { bareCore: true });
      if (mountAFirst) {
        E.attachModule(s, 0, -1, 'laser', false);
        E.attachModule(s, 1, -1, 'laser', false);
      } else {
        E.attachModule(s, 1, -1, 'laser', false);
        E.attachModule(s, 0, -1, 'laser', false);
      }
      s.ship.shield = 0;
      s.ship.shieldRegen = 0;
      const m0 = s.ship.modules.find((m) => m.q === 0 && m.r === -1);
      const m1 = s.ship.modules.find((m) => m.q === 1 && m.r === -1);
      // Bullet coming from left toward (0,-1) first, reaching (0,-1) before (1,-1) in the same tick
      s.projectiles.push({ id: 9010, owner: 'enemy', x: m0.worldX - 30, y: m0.worldY + 8, px: m0.worldX - 30, py: m0.worldY + 8, vx: 6000, vy: 0, radius: 4, damage: 11, life: 1, color: '#ff5d8f' });
      E.stepAegis(s, 0);
      return m0.hp < m0.maxHp && m1.hp === m1.maxHp;
    };
    const sameRingEarliestContactOk = runSameRingOrder(true) && runSameRingOrder(false);

    checks.Q6 = {
      passed:
        laserBefore - laserAfter === 15 &&
        coreAfterOuterHit === coreBefore &&
        laserAfterShield === laserBeforeShield &&
        shieldDropFull === 15 &&
        partialOk &&
        sweptFlankOk &&
        sweptNearMissOk &&
        sweptEdgeCullOk &&
        finalLifeHitOk &&
        crossCategoryFirstHitOk &&
        outerPrioritySameTickOk &&
        sameRingEarliestContactOk &&
        directCoreOk,
      metrics: {
        crossCategoryFirstHitOk,
        laserDamageDealt: laserBefore - laserAfter,
        coreUntouched: coreAfterOuterHit === coreBefore,
        shieldDropFull,
        partialOk,
        sweptFlankOk,
        sweptNearMissOk,
        sweptEdgeCullOk,
        finalLifeHitOk,
        outerPrioritySameTickOk,
        sameRingEarliestContactOk,
        directCoreOk,
      },
    };
  }

  // ---- F8 (headless): Full 3-stage Carrier Boss + natural Wave 4 entry HUD clearance + player-at-top barrel check + stage wipe
  {
    // A1 & B7 & B9 natural Wave 4 entry check: MUST be invulnerable while entering, finish entering, AND become vulnerable afterward
    const nat = E.createAegisGame(catalog, waves, 42, { invulnerable: true });
    let naturalEntryTicks = 0;
    let naturalEntryFinished = false;
    let naturalEntryOverlap = 0;
    let naturalEntryMinTopY = Infinity;
    let entryInvulnTested = false;
    let entryInvulnBlockedDamage = false;
    for (let i = 0; i < 6500; i++) {
      E.stepAegis(nat, 0);
      if (nat.boss) {
        const cl = evaluateBossVisualClearance(nat.boss, nat.ship, waves.carrierBoss);
        naturalEntryMinTopY = Math.min(naturalEntryMinTopY, cl.minVisualTopY);
        naturalEntryOverlap += cl.hudOverlapCount;
        if (nat.boss.entering) {
          naturalEntryTicks++;
          if (naturalEntryTicks === 30 && !entryInvulnTested) {
            entryInvulnTested = true;
            const bay = nat.boss.parts.find((p) => p.kind === 'bay' && p.alive);
            if (bay) {
              const hp0 = bay.hp;
              nat.projectiles.push({ id: 9300, owner: 'player', x: bay.x, y: bay.y + 30, px: bay.x, py: bay.y + 30, vx: 0, vy: -1800, radius: 4, damage: 25, life: 1, color: '#4df5ff' });
              E.stepAegis(nat, 0);
              entryInvulnBlockedDamage = bay.hp === hp0;
            }
          }
        } else if (naturalEntryTicks > 0) {
          naturalEntryFinished = true;
          break;
        }
      }
    }
    let entryPostVulnerable = false;
    if (naturalEntryFinished && nat.boss) {
      const bay = nat.boss.parts.find((p) => p.kind === 'bay' && p.alive);
      if (bay) {
        const hp0 = bay.hp;
        nat.projectiles.push({ id: 9301, owner: 'player', x: bay.x, y: bay.y + 30, px: bay.x, py: bay.y + 30, vx: 0, vy: -1800, radius: 4, damage: 25, life: 1, color: '#4df5ff' });
        E.stepAegis(nat, 0);
        entryPostVulnerable = bay.hp < hp0;
      }
    }

    // B7 dedicated drone-wipe precondition test across ALL 3 boss exits (1->2, 2->3, victory) + entire transition window
    const wipeTest = E.createAegisGame(catalog, waves, 42, { invulnerable: true });
    E.jumpToCarrierBoss(wipeTest, 1);
    const injectLiveDrones = (s) => {
      const arch = waves.enemyArchetypes.interceptor;
      for (let k = 0; k < 2; k++) {
        s.enemies.push({
          id: s.nextId++,
          kind: 'interceptor',
          x: 420 + k * 440,
          y: 360,
          vx: 0,
          vy: 0,
          hp: arch.hp,
          maxHp: arch.hp,
          radius: arch.radius,
          score: arch.score,
          color: arch.color,
          fireCd: 0.05,
          dropKind: 'laser',
          age: 0,
          hitFlash: 0,
        });
      }
    };
    const killStageWithDrones = (s, targetStage) => {
      const stageParts = s.boss.parts.filter((p) => p.stage === targetStage && p.alive);
      for (const p of stageParts) p.hp = 5;
      injectLiveDrones(s);
      // B9: also inject 3 long-lived pre-existing enemy projectiles to prove stage transitions & victory wipe live bullets
      for (let k = 0; k < 3; k++) {
        s.projectiles.push({
          id: s.nextId++,
          owner: 'enemy',
          x: 200 + k * 200,
          y: 320,
          px: 200 + k * 200,
          py: 320,
          vx: 0,
          vy: 20,
          radius: 5,
          damage: 7,
          life: 5.0,
          color: '#ff5d8f',
        });
      }
      const beforeEnemies = s.enemies.length;
      const beforeEnemyBullets = s.projectiles.filter((pr) => pr.owner === 'enemy').length;
      for (const p of stageParts) {
        s.projectiles.push({ id: s.nextId++, owner: 'player', x: p.x, y: p.y + 12, px: p.x, py: p.y + 12, vx: 0, vy: -1200, radius: 5, damage: 20, life: 1, color: '#4df5ff' });
      }
      E.stepAegis(s, 0);
      const afterImmediate = s.enemies.length;
      const afterImmediateBullets = s.projectiles.filter((pr) => pr.owner === 'enemy').length;
      let leftoverDuringTransition = afterImmediate;
      let enemyShotsDuringTransition = afterImmediateBullets;
      let transitionSteps = 0;
      let transitionInvulnOk = targetStage === 3;
      while (s.boss && s.boss.transitionT > 0 && s.mode === 'playing' && transitionSteps < 600) {
        if (transitionSteps === 5) {
          const nextPart = s.boss.parts.find((p) => p.stage === s.boss.stage && p.alive);
          if (nextPart) {
            const hpBefore = nextPart.hp;
            s.projectiles.push({ id: s.nextId++, owner: 'player', x: nextPart.x, y: nextPart.y + 18, px: nextPart.x, py: nextPart.y + 18, vx: 0, vy: -1800, radius: 5, damage: 30, life: 1, color: '#4df5ff' });
            E.stepAegis(s, 0);
            transitionSteps++;
            transitionInvulnOk = nextPart.hp === hpBefore;
            leftoverDuringTransition += s.enemies.length;
            enemyShotsDuringTransition += s.projectiles.filter((pr) => pr.owner === 'enemy').length;
            continue;
          }
        }
        E.stepAegis(s, 0);
        transitionSteps++;
        leftoverDuringTransition += s.enemies.length;
        enemyShotsDuringTransition += s.projectiles.filter((pr) => pr.owner === 'enemy').length;
      }
      const transitionEndedCleanly = s.mode === 'victory' || !s.boss || s.boss.transitionT <= 0;
      return { beforeEnemies, beforeEnemyBullets, afterImmediate, afterImmediateBullets, leftoverDuringTransition, enemyShotsDuringTransition, transitionEndedCleanly, transitionInvulnOk };
    };
    const wipeS1 = killStageWithDrones(wipeTest, 1);
    const wipeS2 = killStageWithDrones(wipeTest, 2);
    const wipeS3 = killStageWithDrones(wipeTest, 3);
    const strictStageWipeOk =
      wipeS1.beforeEnemies >= 2 && wipeS1.beforeEnemyBullets >= 3 && wipeS1.leftoverDuringTransition === 0 && wipeS1.enemyShotsDuringTransition === 0 && wipeS1.transitionEndedCleanly && wipeS1.transitionInvulnOk &&
      wipeS2.beforeEnemies >= 2 && wipeS2.beforeEnemyBullets >= 3 && wipeS2.leftoverDuringTransition === 0 && wipeS2.enemyShotsDuringTransition === 0 && wipeS2.transitionEndedCleanly && wipeS2.transitionInvulnOk &&
      wipeS3.beforeEnemies >= 2 && wipeS3.beforeEnemyBullets >= 3 && wipeS3.afterImmediate === 0 && wipeS3.afterImmediateBullets === 0 && wipeTest.mode === 'victory';

    // A1 Stage 2 player-at-top worst-case rotating barrel check
    const topTest = E.createAegisGame(catalog, waves, 42, { invulnerable: true });
    E.jumpToCarrierBoss(topTest, 2);
    let topWorstMinY = Infinity;
    let topWorstOverlap = 0;
    for (let i = 0; i < 600; i++) {
      E.stepAegis(topTest, E.AEGIS_INPUT.THRUST_UP);
      const cl = evaluateBossVisualClearance(topTest.boss, topTest.ship, waves.carrierBoss);
      topWorstMinY = Math.min(topWorstMinY, cl.minVisualTopY);
      topWorstOverlap += cl.hudOverlapCount;
    }

    // Full 3-stage Carrier Boss fight with A4 stage-clear drone wipe check
    const st = E.createAegisGame(catalog, waves, 42, { invulnerable: true });
    E.attachModule(st, -1, 0, 'laser', false);
    E.attachModule(st, 1, -1, 'laser', false);
    E.attachModule(st, 0, 1, 'reactor', false);
    E.jumpToCarrierBoss(st, 1);
    let coreTouchedEarly = false;
    let turretsTouchedStage1 = false;
    let minVisualTopY = Infinity;
    let fightOverlap = 0;
    let prevStage = 1;
    let stageTransitionLeftoverEnemies = 0;
    let ticks = 0;
    while (st.mode === 'playing' && ticks < 14000) {
      E.stepAegis(st, E.aegisAutopilot(st));
      ticks++;
      const b = st.boss;
      if (b) {
        const corePart = b.parts.find((p) => p.kind === 'core');
        if (b.stage < 3 && corePart.hp < corePart.maxHp) coreTouchedEarly = true;
        if (b.stage === 1 && b.parts.some((p) => p.kind === 'turret' && p.hp < p.maxHp)) turretsTouchedStage1 = true;
        if (b.stage > prevStage) {
          stageTransitionLeftoverEnemies += st.enemies.length;
          prevStage = b.stage;
        }
        const cl = evaluateBossVisualClearance(b, st.ship, waves.carrierBoss);
        minVisualTopY = Math.min(minVisualTopY, cl.minVisualTopY);
        fightOverlap += cl.hudOverlapCount;
      }
    }
    const victoryLeftoverEnemies = st.enemies.length;
    const order = st.stats.bossPartOrder;
    const kinds = order.map((id) => waves.carrierBoss.parts.find((p) => p.id === id).kind);
    const stageOk = st.stats.bossStageHistory.join(',') === '1,2,3';
    const orderOk = kinds.join(',') === 'bay,bay,turret,turret,turret,turret,core';
    const visualClearOk =
      naturalEntryTicks > 60 &&
      entryInvulnTested &&
      entryInvulnBlockedDamage &&
      naturalEntryFinished &&
      entryPostVulnerable &&
      naturalEntryOverlap === 0 &&
      naturalEntryMinTopY > 62 &&
      topWorstOverlap === 0 &&
      topWorstMinY > 62 &&
      fightOverlap === 0 &&
      minVisualTopY > 62;
    const stageWipeOk = stageTransitionLeftoverEnemies === 0 && victoryLeftoverEnemies === 0 && strictStageWipeOk;

    checks.F8_sim = {
      passed: st.mode === 'victory' && stageOk && orderOk && !coreTouchedEarly && !turretsTouchedStage1 && visualClearOk && stageWipeOk,
      metrics: {
        mode: st.mode,
        seconds: Number((ticks / catalog.arena.tickHz).toFixed(2)),
        stageHistory: st.stats.bossStageHistory,
        partOrder: order,
        coreTouchedEarly,
        turretsTouchedStage1,
        naturalEntryTicks,
        naturalEntryFinished,
        entryPostVulnerable,
        naturalEntryMinTopY: Number(naturalEntryMinTopY.toFixed(2)),
        topWorstMinY: Number(topWorstMinY.toFixed(2)),
        fightMinVisualTopY: Number(minVisualTopY.toFixed(2)),
        stageTransitionLeftoverEnemies,
        victoryLeftoverEnemies,
        strictStageWipe: { wipeS1, wipeS2, wipeS3 },
        score: st.score,
      },
    };
  }

  // ---- Q3 (headless): Deterministic Seed=42 replay twice -> 0 delta, matches golden, seed=43 diverges, full lossless combat hash sensitivity
  {
    const REQUIRED_REPLAY_SEED = 42;
    const REQUIRED_REPLAY_TICKS = 2400;
    const replaySpecOk = waves.replay.seed === REQUIRED_REPLAY_SEED && waves.replay.ticks === REQUIRED_REPLAY_TICKS;
    const ticks = REQUIRED_REPLAY_TICKS;
    const a = E.runAegisReplay(catalog, waves, REQUIRED_REPLAY_SEED, ticks);
    const b = E.runAegisReplay(catalog, waves, REQUIRED_REPLAY_SEED, ticks);
    const c = E.runAegisReplay(catalog, waves, 43, ticks);
    const hA = E.aegisStateHash(a);
    const hB = E.aegisStateHash(b);
    const hC = E.aegisStateHash(c);
    const g = waves.replay.expected;
    const goldenOk = g.score === a.score && g.moduleCount === a.ship.modules.length && g.hash === hA;

    // A1 paired state-differential hash sensitivity checks across all combat-relevant fields & critical float thresholds
    const diffPair = (setupFn, mutateFn) => {
      const s1 = setupFn();
      const s2 = setupFn();
      mutateFn(s2);
      return E.aegisStateHash(s1) !== E.aegisStateHash(s2);
    };
    const hashDiffs = {
      angVel: diffPair(() => E.createAegisGame(catalog, waves, 42), (s) => { s.ship.angVel = 0.25; }),
      prevMask: diffPair(() => E.createAegisGame(catalog, waves, 42), (s) => { s.ship.prevMask = E.AEGIS_INPUT.JETTISON; }),
      shieldRegen: diffPair(() => E.createAegisGame(catalog, waves, 42), (s) => { s.ship.shieldRegen = 0; }),
      torquePower: diffPair(() => E.createAegisGame(catalog, waves, 42), (s) => { s.ship.torquePower = 0; }),
      moduleId: diffPair(() => E.createAegisGame(catalog, waves, 42), (s) => { s.ship.modules[1].id += 100; }),
      criticalEnergy: diffPair(() => E.createAegisGame(catalog, waves, 42), (s) => { s.ship.energy = s.ship.energy - 0.001; }),
      criticalCoreHp: diffPair(
        () => { const s = E.createAegisGame(catalog, waves, 42); s.ship.modules[0].hp = 11.999; return s; },
        (s) => { s.ship.modules[0].hp = 12.001; },
      ),
      pendingScheduleKind: diffPair(
        () => E.runAegisReplay(catalog, waves, 42, 40),
        (s) => { if (s.schedule[s.scheduleCursor]) s.schedule[s.scheduleCursor].kind = s.schedule[s.scheduleCursor].kind === 'skiff' ? 'frigate' : 'skiff'; },
      ),
      projectileRadius: diffPair(
        () => {
          const s = E.createAegisGame(catalog, waves, 42);
          s.projectiles.push({ id: 99, owner: 'player', x: 100, y: 100, px: 100, py: 100, vx: 0, vy: -500, radius: 4, damage: 10, life: 1, color: '#fff' });
          return s;
        },
        (s) => { s.projectiles[0].radius = 6; },
      ),
      salvageVy: diffPair(
        () => { const s = E.createAegisGame(catalog, waves, 42); E.spawnSalvage(s, 'laser', 640, 560, 0, -90); return s; },
        (s) => { s.salvage[0].vy = 90; },
      ),
      enemyDropKind: diffPair(
        () => E.runAegisReplay(catalog, waves, 42, 2400),
        (s) => { if (s.enemies[0]) s.enemies[0].dropKind = s.enemies[0].dropKind === 'laser' ? 'shield' : 'laser'; },
      ),
      enemyScore: diffPair(
        () => E.runAegisReplay(catalog, waves, 42, 2400),
        (s) => { if (s.enemies[0]) s.enemies[0].score = 0; },
      ),
      bossRingRot: diffPair(
        () => { const s = E.createAegisGame(catalog, waves, 42); E.jumpToCarrierBoss(s, 2); return s; },
        (s) => { s.boss.ringRot += 0.5; },
      ),
      bossPartRadius: diffPair(
        () => { const s = E.createAegisGame(catalog, waves, 42); E.jumpToCarrierBoss(s, 1); return s; },
        (s) => { s.boss.parts[0].radius += 1; },
      ),
      bossPartStage: diffPair(
        () => { const s = E.createAegisGame(catalog, waves, 42); E.jumpToCarrierBoss(s, 1); return s; },
        (s) => { s.boss.parts[0].stage = 2; },
      ),
    };
    // B1 post-gameover hash stability: stepping 60 ticks after defeat must NOT change tick, score, or hash
    const postDef = E.createAegisGame(catalog, waves, 42, { bareCore: true });
    E.stepAegis(postDef, E.AEGIS_INPUT.THRUST_UP | E.AEGIS_INPUT.FIRE);
    E.destroyModuleAt(postDef, 0, 0);
    const defTick0 = postDef.tick;
    const defScore0 = postDef.score;
    const defHash0 = E.aegisStateHash(postDef);
    for (let k = 0; k < 60; k++) E.stepAegis(postDef, k % 2 === 0 ? 0 : E.AEGIS_INPUT.FIRE);
    const postGameStable = postDef.tick === defTick0 && postDef.score === defScore0 && E.aegisStateHash(postDef) === defHash0;

    const hashSensitive = Object.values(hashDiffs).every(Boolean) && postGameStable;

    checks.Q3_sim = {
      passed:
        replaySpecOk &&
        a.mode === 'playing' &&
        b.mode === 'playing' &&
        a.tick === REQUIRED_REPLAY_TICKS &&
        b.tick === REQUIRED_REPLAY_TICKS &&
        a.score === b.score &&
        a.ship.modules.length === b.ship.modules.length &&
        hA === hB &&
        hA !== hC &&
        goldenOk &&
        a.score > 0 &&
        hashSensitive,
      metrics: {
        requiredSeed: REQUIRED_REPLAY_SEED,
        requiredTicks: REQUIRED_REPLAY_TICKS,
        replaySpecOk,
        run1: { score: a.score, moduleCount: a.ship.modules.length, tick: a.tick, hash: hA, mode: a.mode },
        run2: { score: b.score, moduleCount: b.ship.modules.length, tick: b.tick, hash: hB, mode: b.mode },
        seed43: { score: c.score, moduleCount: c.ship.modules.length, tick: c.tick, hash: hC, mode: c.mode },
        golden: g,
        goldenOk,
        hashSensitive,
        hashDiffs,
        postGameStable,
        scoreDelta: Math.abs(a.score - b.score),
        moduleDelta: Math.abs(a.ship.modules.length - b.ship.modules.length),
      },
    };
  }

  const allPassed = Object.values(checks).every((c) => c.passed);
  return {
    order_id: '10180',
    title: 'AegisDock 轨道模块拼装太空射击',
    generatedAt: new Date().toISOString(),
    node: process.version,
    passed: allPassed,
    checks,
  };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isCli) {
  const args = parseArgs(process.argv.slice(2));
  if (args['write-golden']) {
    const g = E.runAegisReplay(catalog, waves, waves.replay.seed, waves.replay.ticks);
    waves.replay.expected = {
      score: g.score,
      moduleCount: g.ship.modules.length,
      hash: E.aegisStateHash(g),
    };
    fs.writeFileSync(wavesPath, JSON.stringify(waves, null, 2) + '\n', 'utf8');
    console.log(JSON.stringify({ wroteGolden: waves.replay.expected, tick: g.tick, mode: g.mode, wave: g.waveIndex }, null, 2));
    process.exit(0);
  }

  const outDir = path.resolve(args.out || path.join(EVAL_DIR, 'eval_artifacts'));
  fs.mkdirSync(outDir, { recursive: true });
  const report = runSimChecks();
  const reportPath = path.join(outDir, 'sim_report.json');
  fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n', 'utf8');
  for (const [k, v] of Object.entries(report.checks)) {
    console.log(`${v.passed ? 'PASS' : 'FAIL'}  ${k}`);
  }
  console.log(`\nSIM RESULT: ${report.passed ? 'ALL PASS' : 'FAILED'} -> ${reportPath}`);
  process.exit(report.passed ? 0 : 1);
}
