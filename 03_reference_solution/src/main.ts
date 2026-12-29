/**
 * main.ts — Browser shell for AegisDock (ClawHunt Order #10180).
 * Wires 60 Hz fixed-timestep simulation, SpaceCanvasRenderer, SynthSfx, overlays,
 * read-only deep-frozen window.__AEGIS_STATE__, and verification harness window.__AEGIS_API__.
 */
import './style.css';
import catalogJson from '../../02_inputs/module_catalog.json';
import wavesJson from '../../02_inputs/carrier_waves.json';
import {
  type ModuleCatalog,
  type CarrierWavesConfig,
  type AegisState,
  type AegisEvent,
  type ModuleKind,
  AEGIS_INPUT,
  createAegisGame,
  stepAegis,
  aegisAutopilot,
  aegisSnapshot,
  aegisStateHash,
  attachModule,
  destroyModuleAt,
  jettisonModule,
  spawnSalvage,
  jumpToCarrierBoss,
  runAegisReplay,
  spawnStressField,
  syncModuleWorldPositions,
} from './sim/aegisEngine.ts';
import { SpaceCanvasRenderer } from './render/spaceCanvas.ts';
import { SynthSfx, type AegisSfxKind } from './audio/synthSfx.ts';

const catalog = catalogJson as unknown as ModuleCatalog;
const waves = wavesJson as unknown as CarrierWavesConfig;

type ScreenMode = 'title' | 'playing' | 'paused' | 'summary';

const urlParams = new URLSearchParams(window.location.search);
const seedStr = urlParams.get('seed');
let currentSeed = seedStr !== null && /^\d+$/.test(seedStr) ? Number(seedStr) >>> 0 : 42;
const autoLaunch = urlParams.get('autoplay') === '1';

const canvas = document.getElementById('aegis-canvas') as HTMLCanvasElement;
const renderer = new SpaceCanvasRenderer(canvas, catalog.arena.width, catalog.arena.height);
const sfx = new SynthSfx();

const byId = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const titleLayer = byId('layer-title');
const pauseLayer = byId('layer-pause');
const summaryLayer = byId('layer-summary');

let state: AegisState = createAegisGame(catalog, waves, currentSeed, { invulnerable: true });
let screen: ScreenMode = 'title';
let autopilot = true;
let frozen = false;
let showGrid = true;
let acc = 0;
let summaryTimer = 0;

// -----------------------------------------------------------------------------------------------
// Performance telemetry (CPU frame work + RAF interval)
// -----------------------------------------------------------------------------------------------
const PERF_BUFFER_MAX = 1200;
const RAF_DROP_THRESHOLD_MS = 30;
const workSamples: number[] = [];
const rafSamples: number[] = [];
const entitySamples: number[] = [];
let bufferEvictedSamples = 0;
let missedRafFrames = 0;
let droppedSimSteps = 0;
let maxRafMs = 0;
let telemetryStartNow = performance.now();
let telemetryLastRafNow = telemetryStartNow;
let telemetryStartTick = 0;
let skipNextRafGap = true;
let lastNow = performance.now();
let fpsSmooth = 60;

function resetTelemetry(): void {
  workSamples.length = 0;
  rafSamples.length = 0;
  entitySamples.length = 0;
  bufferEvictedSamples = 0;
  missedRafFrames = 0;
  droppedSimSteps = 0;
  maxRafMs = 0;
  telemetryStartNow = performance.now();
  telemetryLastRafNow = telemetryStartNow;
  telemetryStartTick = state.tick;
  lastNow = telemetryStartNow;
  skipNextRafGap = true;
}

function getTelemetry(): {
  samples: number;
  droppedSamples: number;
  bufferEvictedSamples: number;
  missedRafFrames: number;
  droppedSimSteps: number;
  maxRafMs: number;
  tailGapMs: number;
  nominalRafMs: number;
  elapsedMs: number;
  simTicksAdvanced: number;
  avgWorkMs: number;
  p95WorkMs: number;
  avgRafMs: number;
  p95RafMs: number;
  fps: number;
  minEntities: number;
  avgEntities: number;
} {
  const now = performance.now();
  const n = workSamples.length;
  const elapsedMs = Number(Math.max(0, now - telemetryStartNow).toFixed(1));
  const simTicksAdvanced = Math.max(0, state.tick - telemetryStartTick);
  const tailGapMs = Number(Math.max(0, now - telemetryLastRafNow).toFixed(3));
  if (n === 0) {
    const tailMissed = tailGapMs > RAF_DROP_THRESHOLD_MS ? Math.max(1, Math.round(tailGapMs / (state.dt * 1000)) - 1) : 0;
    const totalMissed = missedRafFrames + tailMissed;
    const effectiveMax = Math.max(maxRafMs, tailGapMs);
    return {
      samples: 0,
      droppedSamples: bufferEvictedSamples + totalMissed + droppedSimSteps,
      bufferEvictedSamples,
      missedRafFrames: totalMissed,
      droppedSimSteps,
      maxRafMs: Number(effectiveMax.toFixed(3)),
      tailGapMs,
      nominalRafMs: Number((state.dt * 1000).toFixed(3)),
      elapsedMs,
      simTicksAdvanced,
      avgWorkMs: 0,
      p95WorkMs: 0,
      avgRafMs: 0,
      p95RafMs: 0,
      fps: fpsSmooth,
      minEntities: 0,
      avgEntities: 0,
    };
  }
  const sWork = [...workSamples].sort((a, b) => a - b);
  const sRaf = [...rafSamples].sort((a, b) => a - b);
  const idx95 = Math.min(n - 1, Math.floor(n * 0.95));
  // B3: Adaptive refresh-rate drop detection (catches both 60Hz AND 144Hz+ single-frame drops + tail stalls)
  const medianRaf = sRaf[Math.floor(n * 0.5)];
  const nominalRafMs = Math.min(17, Math.max(4, medianRaf));
  const adaptiveDropThreshold = Math.min(RAF_DROP_THRESHOLD_MS, Math.max(11.0, nominalRafMs * 1.75));
  let adaptiveMissed = 0;
  for (const r of rafSamples) {
    if (r > adaptiveDropThreshold) {
      adaptiveMissed += Math.max(1, Math.round(r / nominalRafMs) - 1);
    }
  }
  if (tailGapMs > adaptiveDropThreshold) {
    adaptiveMissed += Math.max(1, Math.round(tailGapMs / nominalRafMs) - 1);
  }
  const totalMissed = Math.max(missedRafFrames, adaptiveMissed);
  const effectiveMax = Math.max(maxRafMs, tailGapMs);
  const droppedSamples = bufferEvictedSamples + totalMissed + droppedSimSteps;
  return {
    samples: n,
    droppedSamples,
    bufferEvictedSamples,
    missedRafFrames: totalMissed,
    droppedSimSteps,
    maxRafMs: Number(effectiveMax.toFixed(3)),
    tailGapMs,
    nominalRafMs: Number(nominalRafMs.toFixed(3)),
    elapsedMs,
    simTicksAdvanced,
    avgWorkMs: Number((workSamples.reduce((a, b) => a + b, 0) / n).toFixed(3)),
    p95WorkMs: Number(sWork[idx95].toFixed(3)),
    avgRafMs: Number((rafSamples.reduce((a, b) => a + b, 0) / n).toFixed(3)),
    p95RafMs: Number(sRaf[idx95].toFixed(3)),
    fps: Number(fpsSmooth.toFixed(1)),
    minEntities: Math.min(...entitySamples),
    avgEntities: Number((entitySamples.reduce((a, b) => a + b, 0) / entitySamples.length).toFixed(1)),
  };
}

// -----------------------------------------------------------------------------------------------
// Input handling
// -----------------------------------------------------------------------------------------------
const heldKeys = new Set<string>();
let jettisonLatch = false;
let touchMagnet = false;
let touchFire = false;
let touchBrake = false;
let mouseFire = false;
let mouseMagnet = false;
let fireLatch = false;
let mouseAimActive = false;
let mouseAimLatchedOff = false;
let aimLatchX = 0;
let aimLatchY = 0;
let mouseInArena = false;
let mouseWorldX = catalog.arena.width * 0.5;
let mouseWorldY = catalog.arena.height * 0.25;

function clearAimLatch(): void {
  mouseAimLatchedOff = false;
  aimLatchX = 0;
  aimLatchY = 0;
}

function clearMouseInputs(clearAim = true): void {
  fireLatch = false;
  mouseFire = false;
  mouseMagnet = false;
  if (clearAim) {
    mouseAimActive = false;
    clearAimLatch();
    mouseInArena = false;
    syncAimCursorClass();
  }
}

function clearAllInputs(clearAim = true): void {
  heldKeys.clear();
  jettisonLatch = false;
  touchMagnet = false;
  touchFire = false;
  touchBrake = false;
  clearMouseInputs(clearAim);
}

function syncAimCursorClass(): void {
  const manualTurnHeld = heldKeys.has('KeyZ') || heldKeys.has('KeyC');
  const active =
    screen === 'playing' &&
    state.mode === 'playing' &&
    !autopilot &&
    mouseAimActive &&
    !mouseAimLatchedOff &&
    mouseInArena &&
    !manualTurnHeld;
  document.body.classList.toggle('aim-active', active);
}

function readPlayerInput(): number {
  if (autopilot) return aegisAutopilot(state);
  let m = 0;
  if (heldKeys.has('KeyW') || heldKeys.has('ArrowUp')) m |= AEGIS_INPUT.THRUST_UP;
  if (heldKeys.has('KeyS') || heldKeys.has('ArrowDown')) m |= AEGIS_INPUT.THRUST_DOWN;
  if (heldKeys.has('KeyA') || heldKeys.has('ArrowLeft')) m |= AEGIS_INPUT.THRUST_LEFT;
  if (heldKeys.has('KeyD') || heldKeys.has('ArrowRight')) m |= AEGIS_INPUT.THRUST_RIGHT;
  if (heldKeys.has('KeyZ')) m |= AEGIS_INPUT.TURN_LEFT;
  if (heldKeys.has('KeyC')) m |= AEGIS_INPUT.TURN_RIGHT;
  if (touchBrake || heldKeys.has('ShiftLeft') || heldKeys.has('ShiftRight') || heldKeys.has('KeyB')) m |= AEGIS_INPUT.BRAKE;
  if (mouseFire || fireLatch || touchFire || heldKeys.has('Space') || heldKeys.has('KeyJ')) m |= AEGIS_INPUT.FIRE;
  fireLatch = false;
  if (mouseMagnet || touchMagnet || heldKeys.has('KeyE') || heldKeys.has('KeyQ')) m |= AEGIS_INPUT.MAGNET;
  if (jettisonLatch) {
    m |= AEGIS_INPUT.JETTISON;
    jettisonLatch = false;
  }
  return m;
}

function readPlayerAimAngle(mask: number): number | null {
  if (autopilot || !mouseAimActive || mouseAimLatchedOff || !mouseInArena) return null;
  if ((mask & (AEGIS_INPUT.TURN_LEFT | AEGIS_INPUT.TURN_RIGHT)) !== 0) return null;
  const dx = mouseWorldX - state.ship.x;
  const dy = mouseWorldY - state.ship.y;
  // B1: Latch off aiming upon entering core deadzone (~18 px) until pointer actually moves again, preventing 180-deg flip when flying past stationary cursor
  if (dx * dx + dy * dy < 324) {
    mouseAimLatchedOff = true;
    aimLatchX = mouseWorldX;
    aimLatchY = mouseWorldY;
    syncAimCursorClass();
    return null;
  }
  return Math.atan2(dx, -dy);
}

const PREVENT_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space']);
window.addEventListener('keydown', (e) => {
  sfx.unlock();
  if (PREVENT_KEYS.has(e.code)) e.preventDefault();
  const activeCombat = screen === 'playing' && state.mode === 'playing';
  if (e.repeat) {
    if (activeCombat && e.code !== 'KeyX') heldKeys.add(e.code);
    return;
  }
  if (activeCombat) {
    if (e.code === 'KeyX') {
      jettisonLatch = true;
      state.ship.prevMask &= ~AEGIS_INPUT.JETTISON;
    } else {
      if (e.code === 'KeyZ' || e.code === 'KeyC') {
        mouseAimActive = false;
        syncAimCursorClass();
      }
      heldKeys.add(e.code);
    }
  }
  switch (e.code) {
    case 'Enter':
      if (screen === 'title' || screen === 'summary') launchGame(currentSeed, { autopilot: autoLaunch });
      break;
    case 'KeyP':
    case 'Escape':
      togglePause();
      break;
    case 'KeyR':
      if (screen !== 'title') restartGame();
      break;
    case 'KeyM':
      sfx.muted = !sfx.muted;
      break;
    case 'KeyG':
      showGrid = !showGrid;
      break;
    default:
      break;
  }
});
window.addEventListener('keyup', (e) => {
  heldKeys.delete(e.code);
  if (e.code === 'KeyZ' || e.code === 'KeyC') syncAimCursorClass();
});
window.addEventListener('blur', () => clearAllInputs());
window.addEventListener('pointercancel', (e) => {
  if (e.pointerType !== 'touch') clearMouseInputs();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearAllInputs();
});

// Capture touch events even when an on-screen control stops propagation.
let lastTouchTime = -Infinity;
for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'pointerleave'] as const) {
  window.addEventListener(type, (e) => {
    if (e.pointerType === 'touch') lastTouchTime = e.timeStamp;
  }, true);
}

// A1/B1: Mouse twin-stick torque aim + chorded LMB fire / RMB magnet + sub-tick click latch (touch isolated via pointerType)
function syncMouseButtons(buttons: number, activeCombat: boolean): void {
  if (!activeCombat) {
    mouseFire = false;
    mouseMagnet = false;
    return;
  }
  const nextFire = (buttons & 1) !== 0;
  const nextMagnet = (buttons & 2) !== 0;
  if (nextFire && !mouseFire) fireLatch = true;
  mouseFire = nextFire;
  mouseMagnet = nextMagnet;
}

canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('pointerleave', (e) => {
  if (e.pointerType !== 'touch') clearMouseInputs();
});

function updateMouseAim(e: PointerEvent): void {
  const pt = renderer.clientToWorld(e.clientX, e.clientY);
  mouseInArena = pt.inArena;
  mouseAimActive = pt.inArena && !heldKeys.has('KeyZ') && !heldKeys.has('KeyC');
  if (mouseAimActive) {
    mouseWorldX = pt.x;
    mouseWorldY = pt.y;
    // Measure net cursor displacement from dead-zone entry, independent of ship motion.
    if (mouseAimLatchedOff && Math.hypot(pt.x - aimLatchX, pt.y - aimLatchY) >= 3) clearAimLatch();
  }
  syncAimCursorClass();
}

canvas.addEventListener('pointermove', (e) => {
  if (e.pointerType === 'touch') return;
  const activeCombat = screen === 'playing' && state.mode === 'playing' && !autopilot;
  syncMouseButtons(e.buttons, activeCombat);
  if (activeCombat) updateMouseAim(e);
});
canvas.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'touch') return;
  if (screen !== 'playing' || state.mode !== 'playing' || autopilot) return;
  sfx.unlock();
  updateMouseAim(e);
  if (e.button === 0 || (e.buttons & 1) !== 0) {
    mouseFire = true;
    fireLatch = true;
  }
  if (e.button === 2 || (e.buttons & 2) !== 0) {
    mouseMagnet = true;
  }
});
canvas.addEventListener('mousedown', (e) => {
  if (e.timeStamp - lastTouchTime < 500) return;
  if (screen !== 'playing' || state.mode !== 'playing' || autopilot) return;
  if (e.button === 0) {
    mouseFire = true;
    fireLatch = true;
  } else if (e.button === 2) {
    mouseMagnet = true;
  }
});
window.addEventListener('pointerup', (e) => {
  if (e.pointerType === 'touch') return;
  if (e.button === 0 || (e.buttons & 1) === 0) mouseFire = false;
  if (e.button === 2 || (e.buttons & 2) === 0) mouseMagnet = false;
});
window.addEventListener('mouseup', (e) => {
  if (e.timeStamp - lastTouchTime < 500) return;
  if (e.button === 0) mouseFire = false;
  else if (e.button === 2) mouseMagnet = false;
});

// UI buttons
byId('btn-launch').addEventListener('click', () => { sfx.unlock(); launchGame(currentSeed, { autopilot: autoLaunch }); });
byId('btn-resume').addEventListener('click', () => togglePause());
byId('btn-pause-restart').addEventListener('click', () => restartGame());
byId('btn-summary-restart').addEventListener('click', () => restartGame());
byId('btn-summary-title').addEventListener('click', () => returnTitle());

const bindHold = (id: string, setFn: (v: boolean) => void): void => {
  const el = byId(id);
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    e.stopPropagation();
    sfx.unlock();
    if (screen === 'playing' && state.mode === 'playing') setFn(true);
  });
  el.addEventListener('pointerup', (e) => { e.stopPropagation(); setFn(false); });
  el.addEventListener('pointercancel', (e) => { e.stopPropagation(); setFn(false); });
  el.addEventListener('pointerleave', () => setFn(false));
};
bindHold('touch-magnet', (v) => { touchMagnet = v; });
bindHold('touch-fire', (v) => { touchFire = v; });
bindHold('touch-brake', (v) => { touchBrake = v; });
byId('touch-jettison').addEventListener('pointerdown', (e) => {
  e.preventDefault();
  e.stopPropagation();
  sfx.unlock();
  if (screen === 'playing' && state.mode === 'playing') {
    jettisonLatch = true;
    state.ship.prevMask &= ~AEGIS_INPUT.JETTISON;
  }
});
byId('seed-badge').textContent = String(currentSeed);

// -----------------------------------------------------------------------------------------------
// Screen state machine
// -----------------------------------------------------------------------------------------------
function setVisible(el: HTMLElement, on: boolean): void {
  el.classList.toggle('open', on);
  el.setAttribute('aria-hidden', on ? 'false' : 'true');
}

function syncScreens(): void {
  setVisible(titleLayer, screen === 'title');
  setVisible(pauseLayer, screen === 'paused');
  setVisible(summaryLayer, screen === 'summary');
  document.body.dataset.screen = screen;
  syncAimCursorClass();
}

function launchGame(seed: number, opts: { invulnerable?: boolean; autopilot?: boolean; bareCore?: boolean } = {}): void {
  currentSeed = seed >>> 0;
  state = createAegisGame(catalog, waves, currentSeed, {
    invulnerable: Boolean(opts.invulnerable),
    bareCore: Boolean(opts.bareCore),
  });
  autopilot = Boolean(opts.autopilot);
  frozen = false;
  renderer.setDeterministic(false);
  screen = 'playing';
  acc = 0;
  summaryTimer = 0;
  clearAllInputs(true);
  queuedEvents.length = 0;
  renderer.clearFx();
  byId('seed-badge').textContent = String(currentSeed);
  syncScreens();
  sfx.play('ui');
}

function restartGame(): void {
  launchGame(currentSeed, { invulnerable: false, autopilot: autoLaunch });
}

function returnTitle(): void {
  state = createAegisGame(catalog, waves, currentSeed, { invulnerable: true });
  autopilot = true;
  frozen = false;
  renderer.setDeterministic(false);
  screen = 'title';
  acc = 0;
  clearAllInputs(true);
  queuedEvents.length = 0;
  renderer.clearFx();
  syncScreens();
}

function togglePause(): void {
  if (screen === 'playing' && state.mode === 'playing') {
    screen = 'paused';
    acc = 0;
    clearAllInputs(false);
    renderer.snapPose();
  } else if (screen === 'paused') {
    screen = 'playing';
    acc = 0;
    clearAllInputs(false);
    renderer.snapPose();
    if (state.mode === 'playing') {
      state.ship.prevMask = 0;
    }
    lastNow = performance.now();
  }
  syncScreens();
}

function populateSummary(): void {
  const victory = state.mode === 'victory';
  byId('summary-heading').textContent = victory ? 'VICTORY · 航母瓦解' : 'DEFEAT · 核心解体';
  summaryLayer.dataset.outcome = victory ? 'victory' : 'defeat';
  const rows: Array<[string, string]> = [
    ['Score', String(state.score)],
    ['Duration', `${(state.tick * state.dt).toFixed(1)} s`],
    ['Modules Mounted', String(state.ship.modules.length)],
    ['Ship Mass', `${state.ship.mass.toFixed(1)} t`],
    ['Moment of Inertia', String(Math.round(state.ship.inertia))],
    ['Modules Docked', String(state.stats.modulesDocked)],
    ['BFS Detachments', String(state.stats.detachedByBfs)],
    ['Boss Stage', state.boss ? `${state.boss.stage}/3` : '—'],
    ['Boss Parts Destroyed', `${state.stats.bossPartsDestroyed}/${waves.carrierBoss.parts.length}`],
    ['Seed', String(state.seed)],
  ];
  const list = byId('summary-stats');
  list.textContent = '';
  for (const [label, val] of rows) {
    const dtEl = document.createElement('dt');
    dtEl.textContent = label;
    const ddEl = document.createElement('dd');
    ddEl.textContent = val;
    ddEl.dataset.metric = label;
    list.append(dtEl, ddEl);
  }
}

// -----------------------------------------------------------------------------------------------
// Event relay & fixed-timestep loop
// -----------------------------------------------------------------------------------------------
const EVENT_TO_SFX: Partial<Record<AegisEvent['type'], AegisSfxKind>> = {
  shoot: 'shoot',
  dock: 'dock',
  jettison: 'jettison',
  detach: 'detach',
  moduleHit: 'moduleHit',
  shieldHit: 'shieldHit',
  enemyExplode: 'enemyExplode',
  partDestroy: 'partDestroy',
  bossStage: 'bossStage',
  victory: 'victory',
  defeat: 'defeat',
};
const queuedEvents: AegisEvent[] = [];

function flushStateEvents(): void {
  for (const ev of state.events) {
    if (queuedEvents.length < 512) queuedEvents.push(ev);
    const s = EVENT_TO_SFX[ev.type];
    if (s && screen !== 'title') sfx.play(s);
  }
  state.events.length = 0;
}

function tickSimulation(overrideMask?: number): void {
  const mask = overrideMask !== undefined ? overrideMask : readPlayerInput();
  const aim = overrideMask !== undefined ? null : readPlayerAimAngle(mask);
  stepAegis(state, mask, aim);
  flushStateEvents();
}

function tickManual(n: number, mask?: number): void {
  for (let i = 0; i < n; i++) {
    tickSimulation(mask);
    if (frozen) {
      renderer.consume(queuedEvents);
      queuedEvents.length = 0;
      renderer.advanceFx(state.dt);
    }
  }
  acc = 0;
  renderer.snapPose();
}

function loop(now: number): void {
  const rawRafMs = Math.max(0, now - lastNow);
  const rafMs = skipNextRafGap ? Math.min(rawRafMs, state.dt * 1000) : rawRafMs;
  const realDt = Math.min(0.25, Math.max(0, rafMs / 1000));
  lastNow = now;
  if (rafMs > 0) fpsSmooth = fpsSmooth * 0.9 + (1000 / rafMs) * 0.1;

  const tStart = performance.now();
  if (!frozen && (screen === 'playing' || screen === 'title')) {
    acc += realDt;
    let steps = 0;
    while (acc >= state.dt && steps < 6) {
      renderer.capturePrevPose(state);
      tickSimulation();
      acc -= state.dt;
      steps++;
    }
    if (steps >= 6) {
      if (acc >= state.dt) {
        droppedSimSteps += Math.floor(acc / state.dt);
      }
      acc = 0;
    }
    if (screen === 'title' && state.mode !== 'playing') {
      state = createAegisGame(catalog, waves, (state.seed + 1) >>> 0, { invulnerable: true });
      renderer.snapPose();
    }
  }

  if (screen === 'playing' && state.mode !== 'playing') {
    acc = 0;
    clearAllInputs(true);
    renderer.snapPose();
    syncAimCursorClass();
    summaryTimer += realDt;
    if (summaryTimer >= 0.65) {
      populateSummary();
      screen = 'summary';
      syncScreens();
    }
  }

  renderer.consume(queuedEvents);
  queuedEvents.length = 0;
  const interpAlpha =
    !frozen && state.mode === 'playing' && (screen === 'playing' || screen === 'title')
      ? Math.max(0, Math.min(1, acc / state.dt))
      : 1;
  const manualTurnHeld = heldKeys.has('KeyZ') || heldKeys.has('KeyC');
  renderer.render(
    state,
    {
      fps: fpsSmooth,
      autopilot,
      muted: sfx.muted,
      showGrid,
      aimCursor:
        screen === 'playing' &&
        state.mode === 'playing' &&
        !autopilot &&
        mouseAimActive &&
        !mouseAimLatchedOff &&
        mouseInArena &&
        !manualTurnHeld
          ? { x: mouseWorldX, y: mouseWorldY }
          : null,
    },
    screen === 'paused' || frozen ? 0 : realDt,
    interpAlpha,
  );

  const workMs = performance.now() - tStart;
  telemetryLastRafNow = now;
  if (!skipNextRafGap) {
    if (rafMs > maxRafMs) maxRafMs = rafMs;
    if (rafMs > RAF_DROP_THRESHOLD_MS) {
      missedRafFrames += Math.max(1, Math.round(rafMs / (state.dt * 1000)) - 1);
    }
    workSamples.push(workMs);
    rafSamples.push(rafMs);
    entitySamples.push(state.projectiles.length + state.salvage.length);
    if (workSamples.length > PERF_BUFFER_MAX) {
      workSamples.shift();
      rafSamples.shift();
      entitySamples.shift();
      bufferEvictedSamples++;
    }
  } else {
    // B3: Anchor window on first valid RAF callback, while still recording an initial stall if reset->first-RAF exceeded threshold
    if (rawRafMs > RAF_DROP_THRESHOLD_MS) {
      if (rawRafMs > maxRafMs) maxRafMs = rawRafMs;
      missedRafFrames += Math.max(1, Math.round(rawRafMs / (state.dt * 1000)) - 1);
    }
    telemetryStartNow = now;
    telemetryStartTick = state.tick;
    skipNextRafGap = false;
  }
  requestAnimationFrame(loop);
}

function handleResize(): void {
  renderer.resize(window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
}
window.addEventListener('resize', handleResize);
handleResize();
syncScreens();
if (autoLaunch) launchGame(currentSeed, { autopilot: true });
requestAnimationFrame(loop);

// -----------------------------------------------------------------------------------------------
// Deep-frozen read-only probe window.__AEGIS_STATE__ + harness API window.__AEGIS_API__
// -----------------------------------------------------------------------------------------------
function freezeDeep<T>(obj: T): T {
  if (obj && typeof obj === 'object') {
    Object.freeze(obj);
    for (const v of Object.values(obj as Record<string, unknown>)) {
      if (v && typeof v === 'object' && !Object.isFrozen(v)) freezeDeep(v);
    }
  }
  return obj;
}

Object.defineProperty(window, '__AEGIS_STATE__', {
  configurable: false,
  enumerable: true,
  get() {
    return freezeDeep({
      ...aegisSnapshot(state),
      ui: { screen, autopilot, frozen, muted: sfx.muted, showGrid },
      perf: getTelemetry(),
      arena: { ...catalog.arena },
    });
  },
});

const api = {
  start(seed = 42, opts: { invulnerable?: boolean; autopilot?: boolean; bareCore?: boolean } = {}) {
    launchGame(seed, opts);
    return aegisSnapshot(state);
  },
  pause() { if (screen === 'playing' && state.mode === 'playing') togglePause(); return screen; },
  resume() { if (screen === 'paused') togglePause(); return screen; },
  restart() { restartGame(); return aegisSnapshot(state); },
  setFrozen(on: boolean) {
    frozen = on;
    acc = 0;
    renderer.snapPose();
    renderer.setDeterministic(on, state.seed, state.tick);
    if (!on) lastNow = performance.now();
    return frozen;
  },
  setAutopilot(on: boolean) { autopilot = on; return autopilot; },
  setInvulnerable(on: boolean) { state.invulnerable = on; return on; },
  step(n = 1, mask?: number) { tickManual(n, mask); return aegisSnapshot(state); },
  stepUntil(predicate: 'stage>=2' | 'stage>=3' | 'victory' | 'defeat', maxTicks = 15000) {
    for (let i = 0; i < maxTicks; i++) {
      if (predicate === 'victory' && state.mode === 'victory') break;
      if (predicate === 'defeat' && state.mode === 'defeat') break;
      if (predicate === 'stage>=2' && state.boss && state.boss.stage >= 2 && state.boss.transitionT <= 0) break;
      if (predicate === 'stage>=3' && state.boss && state.boss.stage >= 3 && state.boss.transitionT <= 0) break;
      if (state.mode !== 'playing') break;
      tickManual(1);
    }
    return aegisSnapshot(state);
  },
  attach(q: number, r: number, kind: Exclude<ModuleKind, 'core'>, weld = true) {
    const m = attachModule(state, q, r, kind, weld);
    flushStateEvents();
    if (frozen) { renderer.consume(queuedEvents); queuedEvents.length = 0; }
    return { attached: Boolean(m), snap: aegisSnapshot(state) };
  },
  destroyAt(q: number, r: number) {
    const res = destroyModuleAt(state, q, r);
    flushStateEvents();
    if (frozen) { renderer.consume(queuedEvents); queuedEvents.length = 0; }
    return { destroyed: res.destroyed, detachedCoords: res.detached.map((m) => [m.q, m.r]), snap: aegisSnapshot(state) };
  },
  jettison(q?: number, r?: number) {
    const m = jettisonModule(state, q !== undefined && r !== undefined ? { q, r } : undefined);
    flushStateEvents();
    if (frozen) { renderer.consume(queuedEvents); queuedEvents.length = 0; }
    return { jettisoned: m ? { q: m.q, r: m.r, kind: m.kind } : null, snap: aegisSnapshot(state) };
  },
  spawnSalvage(kind: Exclude<ModuleKind, 'core'>, x: number, y: number, vx = 0, vy = 0) {
    const sv = spawnSalvage(state, kind, x, y, vx, vy);
    return sv.id;
  },
  jumpToBoss(stage: 1 | 2 | 3 = 1) {
    jumpToCarrierBoss(state, stage);
    renderer.snapPose();
    return aegisSnapshot(state);
  },
  stress(count = 130) {
    spawnStressField(state, count);
    return state.projectiles.length + state.salvage.length;
  },
  clearField() {
    state.projectiles.length = 0;
    state.enemies.length = 0;
    state.salvage.length = 0;
    return true;
  },
  setShip(x: number, y: number, angle = 0) {
    state.ship.x = x;
    state.ship.y = y;
    state.ship.vx = 0;
    state.ship.vy = 0;
    state.ship.angle = angle;
    state.ship.angVel = 0;
    clearMouseInputs();
    syncModuleWorldPositions(state.ship);
    renderer.snapPose();
    return aegisSnapshot(state);
  },
  initialHash(seed = currentSeed) {
    return aegisStateHash(createAegisGame(catalog, waves, seed));
  },
  replay(seed = 42, ticks = waves.replay.ticks) {
    const g = runAegisReplay(catalog, waves, seed, ticks);
    return { score: g.score, moduleCount: g.ship.modules.length, tick: g.tick, mode: g.mode, hash: aegisStateHash(g) };
  },
  perf() { return getTelemetry(); },
  resetPerf() { resetTelemetry(); return true; },
};

Object.defineProperty(window, '__AEGIS_API__', { value: Object.freeze(api), configurable: false, enumerable: true, writable: false });
