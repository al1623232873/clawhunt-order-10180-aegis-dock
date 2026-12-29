/**
 * aegisEngine.ts — Decoupled deterministic 60 Hz simulation core for AegisDock (ClawHunt Order #10180).
 *
 * Pure TypeScript (zero DOM / browser APIs): directly runnable in Node (native TS type stripping)
 * for analytical CoM/inertia verification, BFS detachment proofs, and deterministic Seed=42 replay.
 */

export type ModuleKind = 'core' | 'laser' | 'thruster' | 'shield' | 'reactor';
export type EnemyKind = 'skiff' | 'corvette' | 'frigate' | 'interceptor';

export interface ModuleSpec {
  label: string;
  mass: number;
  maxHp: number;
  energyBonus: number;
  energyRegen: number;
  shieldBonus: number;
  shieldRegen: number;
  thrustBonus: number;
  torqueBonus: number;
  fireInterval: number;
  bulletDamage: number;
  bulletSpeed: number;
  energyPerShot: number;
  color: string;
  accent: string;
  dropWeight: number;
}

export interface ModuleCatalog {
  arena: { width: number; height: number; tickHz: number; hexRadius: number; maxAttachRing: number };
  physics: {
    coreSelfInertia: number;
    baseThrust: number;
    baseTorque: number;
    linearDrag: number;
    angularDrag: number;
    brakeLinearDamp: number;
    brakeAngularDamp: number;
    maxSpeed: number;
    maxAngularSpeed: number;
    magnetRange: number;
    magnetPull: number;
    dockSnapDistance: number;
    detachImpulse: number;
    salvageLifetime: number;
    salvageDrag: number;
  };
  modules: Record<ModuleKind, ModuleSpec>;
  startingAttachments: Array<{ q: number; r: number; kind: Exclude<ModuleKind, 'core'> }>;
}

export interface EnemyArchetype {
  hp: number;
  radius: number;
  speed: number;
  fireInterval: number;
  bulletSpeed: number;
  bulletDamage: number;
  score: number;
  dropChance: number;
  color: string;
}

export interface WaveSpawn {
  at: number;
  kind: EnemyKind;
  x: number;
  y: number;
  count: number;
  dx: number;
  every: number;
  drop?: Exclude<ModuleKind, 'core'>;
}

export interface WaveDef {
  id: number;
  title: string;
  boss?: boolean;
  maxSeconds: number;
  spawns: WaveSpawn[];
}

export interface CarrierPartSpec {
  id: string;
  kind: 'bay' | 'turret' | 'core';
  stage: 1 | 2 | 3;
  ox?: number;
  oy?: number;
  orbitRadius?: number;
  orbitAngle?: number;
  radius: number;
  hp: number;
  score: number;
}

export interface CarrierConfig {
  name: string;
  anchorX: number;
  anchorY: number;
  entryY: number;
  entrySeconds: number;
  transitionSeconds: number;
  swayAmp: [number, number, number];
  swayFreq: [number, number, number];
  themes: [string, string, string];
  parts: CarrierPartSpec[];
  stage1: { droneSpawnInterval: number; maxActiveDrones: number; bayVolleyInterval: number; bayVolleyCount: number; bayBulletSpeed: number };
  stage2: { turretOrbitSpeed: number; turretFireInterval: number; turretBulletSpeed: number; corePulseInterval: number; corePulseCount: number; corePulseSpeed: number };
  stage3: { ringInterval: number; ringCount: number; ringSpeed: number; beamBurstInterval: number; beamBurstCount: number; beamBurstSpeed: number };
}

export interface CarrierWavesConfig {
  seed: number;
  tickHz: number;
  interludeSeconds: number;
  enemyArchetypes: Record<EnemyKind, EnemyArchetype>;
  waves: WaveDef[];
  carrierBoss: CarrierConfig;
  replay: {
    seed: number;
    ticks: number;
    expected: { score: number; moduleCount: number; hash: string };
  };
}

// -----------------------------------------------------------------------------------------------
// Bitmask inputs & hex axial helpers
// -----------------------------------------------------------------------------------------------
export const AEGIS_INPUT = {
  THRUST_UP: 1,
  THRUST_DOWN: 2,
  THRUST_LEFT: 4,
  THRUST_RIGHT: 8,
  BRAKE: 16,
  FIRE: 32,
  MAGNET: 64,
  JETTISON: 128,
  TURN_LEFT: 256,
  TURN_RIGHT: 512,
} as const;

export const HEX_DIRS: ReadonlyArray<readonly [number, number]> = [
  [0, -1],  // N  (nose)
  [1, -1],  // NE
  [1, 0],   // SE
  [0, 1],   // S  (tail)
  [-1, 1],  // SW
  [-1, 0],  // NW
];

export function hexKey(q: number, r: number): string {
  return `${q},${r}`;
}

export function hexDistance(q: number, r: number): number {
  return (Math.abs(q) + Math.abs(q + r) + Math.abs(r)) / 2;
}

/** Flat-top axial (q, r) -> ship-local Cartesian (x, y) where -Y is nose-forward. */
export function hexToLocal(q: number, r: number, hexRadius: number): { x: number; y: number } {
  return {
    x: hexRadius * 1.5 * q,
    y: hexRadius * Math.sqrt(3) * (r + q * 0.5),
  };
}

// -----------------------------------------------------------------------------------------------
// Deterministic PRNG (XorShift32) + FNV-1a state digest
// -----------------------------------------------------------------------------------------------
function nextRand(state: AegisState): number {
  let x = state.rng | 0;
  if (x === 0) x = 0x9e3779b9 | 0;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  state.rng = x >>> 0;
  return (state.rng >>> 0) / 4294967296;
}

export function digestText(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

// -----------------------------------------------------------------------------------------------
// Simulation Entities
// -----------------------------------------------------------------------------------------------
export interface ShipModule {
  id: number;
  q: number;
  r: number;
  kind: ModuleKind;
  hp: number;
  maxHp: number;
  mass: number;
  localX: number;
  localY: number;
  worldX: number;
  worldY: number;
  fireCd: number;
  weldTimer: number;
  hitFlash: number;
}

export interface SalvageModule {
  id: number;
  kind: Exclude<ModuleKind, 'core'>;
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  angVel: number;
  life: number;
  fromDetachment: boolean;
  pickupCooldown: number;
  hp: number;
  playerOwned: boolean;
}

export interface Projectile {
  id: number;
  owner: 'player' | 'enemy';
  x: number;
  y: number;
  px: number;
  py: number;
  vx: number;
  vy: number;
  radius: number;
  damage: number;
  life: number;
  color: string;
}

export interface EnemyShip {
  id: number;
  kind: EnemyKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  hp: number;
  maxHp: number;
  radius: number;
  fireCd: number;
  age: number;
  hitFlash: number;
  score: number;
  dropKind?: Exclude<ModuleKind, 'core'>;
  color: string;
}

export interface CarrierPart {
  id: string;
  kind: 'bay' | 'turret' | 'core';
  stage: 1 | 2 | 3;
  ox: number;
  oy: number;
  orbitRadius: number;
  orbitAngle: number;
  x: number;
  y: number;
  radius: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  score: number;
  hitFlash: number;
}

export interface CarrierBoss {
  name: string;
  x: number;
  y: number;
  age: number;
  stage: 1 | 2 | 3;
  entering: boolean;
  entryT: number;
  transitionT: number;
  swayPhase: number;
  swayAmpCurrent: number;
  orbitTheta: number;
  cdA: number;
  cdB: number;
  ringRot: number;
  parts: CarrierPart[];
}

export interface ShipState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  angle: number;
  angVel: number;
  mass: number;
  comX: number;
  comY: number;
  /** Exact analytical point-mass moment of inertia about CoM: I = sum(m_i * |p_i - com|^2). */
  inertia: number;
  /** Effective rotational inertia used for torque dynamics: coreSelfInertia + inertia. */
  effectiveInertia: number;
  thrustPower: number;
  torquePower: number;
  energy: number;
  energyMax: number;
  energyRegen: number;
  shield: number;
  shieldMax: number;
  shieldRegen: number;
  magnetActive: boolean;
  braking: boolean;
  thrustX: number;
  thrustY: number;
  turning: number;
  dockFlash: number;
  prevMask: number;
  modules: ShipModule[];
}

export interface AegisEvent {
  type:
    | 'shoot'
    | 'dock'
    | 'jettison'
    | 'detach'
    | 'moduleDestroy'
    | 'moduleHit'
    | 'shieldHit'
    | 'enemyExplode'
    | 'partDestroy'
    | 'bossStage'
    | 'victory'
    | 'defeat'
    | 'wave';
  x: number;
  y: number;
  kind?: string;
  value?: number;
}

export interface AegisStats {
  shotsFired: number;
  volleysFired: number;
  modulesDocked: number;
  modulesJettisoned: number;
  modulesDestroyed: number;
  detachedByBfs: number;
  enemiesDestroyed: number;
  bossPartsDestroyed: number;
  bossStageHistory: number[];
  bossPartOrder: string[];
  peakProjectiles: number;
  moduleHitsTaken: number;
  shieldAbsorbed: number;
}

export interface ScheduledEnemy {
  tick: number;
  kind: EnemyKind;
  x: number;
  y: number;
  drop?: Exclude<ModuleKind, 'core'>;
}

export interface AegisState {
  catalog: ModuleCatalog;
  waves: CarrierWavesConfig;
  dt: number;
  seed: number;
  rng: number;
  tick: number;
  mode: 'playing' | 'victory' | 'defeat';
  invulnerable: boolean;
  waveIndex: number;
  waveTick: number;
  interludeTicks: number;
  schedule: ScheduledEnemy[];
  scheduleCursor: number;
  score: number;
  ship: ShipState;
  projectiles: Projectile[];
  salvage: SalvageModule[];
  enemies: EnemyShip[];
  boss: CarrierBoss | null;
  events: AegisEvent[];
  stats: AegisStats;
  nextId: number;
}

// -----------------------------------------------------------------------------------------------
// Core rigid-body recalculation & world transforms
// -----------------------------------------------------------------------------------------------
export function recomputeShipMetrics(state: AegisState, preserveWorldAnchor = true): void {
  const ship = state.ship;
  const cat = state.catalog;
  const oldComX = ship.comX;
  const oldComY = ship.comY;
  let totalMass = 0;
  let mx = 0;
  let my = 0;
  let energyMax = 0;
  let energyRegen = 0;
  let shieldMax = 0;
  let shieldRegen = 0;
  let thrustBonus = 0;
  let torqueBonus = 0;

  for (const mod of ship.modules) {
    const spec = cat.modules[mod.kind];
    mod.mass = spec.mass;
    const loc = hexToLocal(mod.q, mod.r, cat.arena.hexRadius);
    mod.localX = loc.x;
    mod.localY = loc.y;
    totalMass += mod.mass;
    mx += mod.mass * loc.x;
    my += mod.mass * loc.y;
    energyMax += spec.energyBonus;
    energyRegen += spec.energyRegen;
    shieldMax += spec.shieldBonus;
    shieldRegen += spec.shieldRegen;
    thrustBonus += spec.thrustBonus;
    torqueBonus += spec.torqueBonus;
  }

  const comX = totalMass > 0 ? mx / totalMass : 0;
  const comY = totalMass > 0 ? my / totalMass : 0;
  if (preserveWorldAnchor && ship.modules.length > 0) {
    const dComX = comX - oldComX;
    const dComY = comY - oldComY;
    if (dComX !== 0 || dComY !== 0) {
      const c = Math.cos(ship.angle);
      const s = Math.sin(ship.angle);
      ship.x += dComX * c - dComY * s;
      ship.y += dComX * s + dComY * c;
    }
  }
  let inertia = 0;
  for (const mod of ship.modules) {
    const dx = mod.localX - comX;
    const dy = mod.localY - comY;
    inertia += mod.mass * (dx * dx + dy * dy);
  }

  ship.mass = totalMass;
  ship.comX = comX;
  ship.comY = comY;
  ship.inertia = inertia;
  ship.effectiveInertia = cat.physics.coreSelfInertia + inertia;
  ship.thrustPower = cat.physics.baseThrust + thrustBonus;
  ship.torquePower = cat.physics.baseTorque + torqueBonus;
  ship.energyMax = Math.max(40, energyMax);
  ship.energyRegen = energyRegen;
  ship.energy = Math.max(0, Math.min(ship.energy, ship.energyMax));
  ship.shieldMax = Math.max(0, shieldMax);
  ship.shieldRegen = Math.max(0, shieldRegen);
  ship.shield = Math.max(0, Math.min(ship.shield, ship.shieldMax));

  syncModuleWorldPositions(ship);
}

export function clampShipToArena(state: AegisState): void {
  const ship = state.ship;
  const W = state.catalog.arena.width;
  const H = state.catalog.arena.height;
  syncModuleWorldPositions(ship);
  if (ship.modules.length === 0) return;

  const modPad = state.catalog.arena.hexRadius * 1.15;
  const margin = 8;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const mod of ship.modules) {
    if (mod.worldX - modPad < minX) minX = mod.worldX - modPad;
    if (mod.worldX + modPad > maxX) maxX = mod.worldX + modPad;
    if (mod.worldY - modPad < minY) minY = mod.worldY - modPad;
    if (mod.worldY + modPad > maxY) maxY = mod.worldY + modPad;
  }

  let shifted = false;
  if (minX < margin) {
    ship.x += margin - minX;
    ship.vx = Math.abs(ship.vx) * 0.35;
    shifted = true;
  } else if (maxX > W - margin) {
    ship.x -= maxX - (W - margin);
    ship.vx = -Math.abs(ship.vx) * 0.35;
    shifted = true;
  }
  if (minY < margin) {
    ship.y += margin - minY;
    ship.vy = Math.abs(ship.vy) * 0.35;
    shifted = true;
  } else if (maxY > H - margin) {
    ship.y -= maxY - (H - margin);
    ship.vy = -Math.abs(ship.vy) * 0.35;
    shifted = true;
  }
  if (shifted) syncModuleWorldPositions(ship);
}

export function syncModuleWorldPositions(ship: ShipState): void {
  const c = Math.cos(ship.angle);
  const s = Math.sin(ship.angle);
  for (const mod of ship.modules) {
    const rx = mod.localX - ship.comX;
    const ry = mod.localY - ship.comY;
    mod.worldX = ship.x + rx * c - ry * s;
    mod.worldY = ship.y + rx * s + ry * c;
  }
}

export function findModuleAt(ship: ShipState, q: number, r: number): ShipModule | undefined {
  return ship.modules.find((m) => m.q === q && m.r === r);
}

export function isHardpointInArena(state: AegisState, worldX: number, worldY: number): boolean {
  const W = state.catalog.arena.width;
  const H = state.catalog.arena.height;
  const pad = state.catalog.arena.hexRadius * 1.15 + 8 + 1e-4;
  return worldX >= pad && worldX <= W - pad && worldY >= pad && worldY <= H - pad;
}

export function listOpenHardpoints(
  state: AegisState,
  requireInArena = true,
): Array<{ q: number; r: number; localX: number; localY: number; worldX: number; worldY: number }> {
  const ship = state.ship;
  const occupied = new Set(ship.modules.map((m) => hexKey(m.q, m.r)));
  const candidates = new Map<string, { q: number; r: number }>();
  const maxRing = state.catalog.arena.maxAttachRing;
  for (const mod of ship.modules) {
    for (const [dq, dr] of HEX_DIRS) {
      const nq = mod.q + dq;
      const nr = mod.r + dr;
      if (hexDistance(nq, nr) > maxRing) continue;
      const k = hexKey(nq, nr);
      if (!occupied.has(k) && !candidates.has(k)) candidates.set(k, { q: nq, r: nr });
    }
  }
  const c = Math.cos(ship.angle);
  const s = Math.sin(ship.angle);
  const out: Array<{ q: number; r: number; localX: number; localY: number; worldX: number; worldY: number }> = [];
  for (const { q, r } of candidates.values()) {
    const loc = hexToLocal(q, r, state.catalog.arena.hexRadius);
    const rx = loc.x - ship.comX;
    const ry = loc.y - ship.comY;
    const worldX = ship.x + rx * c - ry * s;
    const worldY = ship.y + rx * s + ry * c;
    if (requireInArena && !isHardpointInArena(state, worldX, worldY)) continue;
    out.push({
      q,
      r,
      localX: loc.x,
      localY: loc.y,
      worldX,
      worldY,
    });
  }
  return out;
}

function pushEvent(state: AegisState, ev: AegisEvent): void {
  if (state.events.length < 256) state.events.push(ev);
}

/** Attach a module at axial (q, r) if valid & adjacent (or unique core at 0,0). Returns the attached module or null. */
export function attachModule(
  state: AegisState,
  q: number,
  r: number,
  kind: ModuleKind,
  weld = true,
  opts: { initialHp?: number; grantBonus?: boolean; preserveWorldAnchor?: boolean; enforceArenaBounds?: boolean } = {},
): ShipModule | null {
  const ship = state.ship;
  if (!Number.isInteger(q) || !Number.isInteger(r)) return null;
  if (findModuleAt(ship, q, r)) return null;
  const loc = hexToLocal(q, r, state.catalog.arena.hexRadius);
  if (kind === 'core') {
    if (q !== 0 || r !== 0 || ship.modules.some((m) => m.kind === 'core')) return null;
  } else {
    if (hexDistance(q, r) > state.catalog.arena.maxAttachRing) return null;
    const hasNeighbor = HEX_DIRS.some(([dq, dr]) => Boolean(findModuleAt(ship, q + dq, r + dr)));
    if (!hasNeighbor) return null;
    if (opts.enforceArenaBounds !== false) {
      const c = Math.cos(ship.angle);
      const s = Math.sin(ship.angle);
      const preserveAnchor = opts.preserveWorldAnchor !== false;
      const candSpec = state.catalog.modules[kind];
      let totalMass = candSpec.mass;
      let mx = candSpec.mass * loc.x;
      let my = candSpec.mass * loc.y;
      for (const existing of ship.modules) {
        totalMass += existing.mass;
        mx += existing.mass * existing.localX;
        my += existing.mass * existing.localY;
      }
      const newComX = totalMass > 0 ? mx / totalMass : 0;
      const newComY = totalMass > 0 ? my / totalMass : 0;
      let newShipX = ship.x;
      let newShipY = ship.y;
      if (preserveAnchor && ship.modules.length > 0) {
        const dComX = newComX - ship.comX;
        const dComY = newComY - ship.comY;
        newShipX += dComX * c - dComY * s;
        newShipY += dComX * s + dComY * c;
      }
      const clampPad = state.catalog.arena.hexRadius * 1.15 + 8;
      const W = state.catalog.arena.width;
      const H = state.catalog.arena.height;
      const checkLocal = (lx: number, ly: number, isNew: boolean): boolean => {
        const rx = lx - newComX;
        const ry = ly - newComY;
        const wx = newShipX + rx * c - ry * s;
        const wy = newShipY + rx * s + ry * c;
        if (isNew) return isHardpointInArena(state, wx, wy);
        return wx >= clampPad - 1e-6 && wx <= W - clampPad + 1e-6 && wy >= clampPad - 1e-6 && wy <= H - clampPad + 1e-6;
      };
      if (!checkLocal(loc.x, loc.y, true)) return null;
      for (const existing of ship.modules) {
        if (!checkLocal(existing.localX, existing.localY, false)) return null;
      }
    }
  }
  const spec = state.catalog.modules[kind];
  const hp =
    opts.initialHp !== undefined && Number.isFinite(opts.initialHp) && opts.initialHp > 0
      ? Math.min(spec.maxHp, opts.initialHp)
      : spec.maxHp;
  const mod: ShipModule = {
    id: state.nextId++,
    q,
    r,
    kind,
    hp,
    maxHp: spec.maxHp,
    mass: spec.mass,
    localX: loc.x,
    localY: loc.y,
    worldX: ship.x,
    worldY: ship.y,
    fireCd: 0,
    weldTimer: weld ? 0.75 : 0,
    hitFlash: 0,
  };
  ship.modules.push(mod);
  recomputeShipMetrics(state, opts.preserveWorldAnchor !== false);
  const grantBonus = opts.grantBonus !== false;
  if (grantBonus && spec.energyBonus > 0) ship.energy = Math.min(ship.energyMax, ship.energy + spec.energyBonus * 0.5);
  if (grantBonus && spec.shieldBonus > 0) ship.shield = Math.min(ship.shieldMax, ship.shield + spec.shieldBonus * 0.6);
  if (weld) {
    ship.dockFlash = 0.55;
    state.stats.modulesDocked++;
    pushEvent(state, { type: 'dock', x: mod.worldX, y: mod.worldY, kind: mod.kind });
  }
  return mod;
}

/**
 * BFS structural connectivity check rooted at Core (0, 0).
 * Any mounted module not reachable from (0, 0) via 6-neighbor hex adjacency is detached into free-floating salvage.
 */
export function pruneDisconnectedModules(state: AegisState): ShipModule[] {
  const ship = state.ship;
  const byKey = new Map<string, ShipModule>();
  for (const m of ship.modules) byKey.set(hexKey(m.q, m.r), m);
  if (!byKey.has('0,0')) return [];

  const visited = new Set<string>(['0,0']);
  const queue: Array<[number, number]> = [[0, 0]];
  let head = 0;
  while (head < queue.length) {
    const [q, r] = queue[head++];
    for (const [dq, dr] of HEX_DIRS) {
      const k = hexKey(q + dq, r + dr);
      if (byKey.has(k) && !visited.has(k)) {
        visited.add(k);
        queue.push([q + dq, r + dr]);
      }
    }
  }

  const detached: ShipModule[] = [];
  const kept: ShipModule[] = [];
  for (const mod of ship.modules) {
    if (visited.has(hexKey(mod.q, mod.r))) {
      kept.push(mod);
    } else {
      detached.push(mod);
    }
  }

  if (detached.length > 0) {
    ship.modules = kept;
    const impulse = state.catalog.physics.detachImpulse;
    for (const mod of detached) {
      const dx = mod.worldX - ship.x;
      const dy = mod.worldY - ship.y;
      const len = Math.hypot(dx, dy) || 1;
      if (mod.kind !== 'core') {
        state.salvage.push({
          id: state.nextId++,
          kind: mod.kind,
          x: mod.worldX,
          y: mod.worldY,
          vx: ship.vx + (dx / len) * impulse,
          vy: ship.vy + (dy / len) * impulse,
          angle: ship.angle,
          angVel: (nextRand(state) - 0.5) * 4.5,
          life: state.catalog.physics.salvageLifetime,
          fromDetachment: true,
          pickupCooldown: 0.75,
          hp: mod.hp > 0 ? Math.min(mod.maxHp, mod.hp) : 1e-6,
          playerOwned: true,
        });
      }
      state.stats.detachedByBfs++;
      pushEvent(state, { type: 'detach', x: mod.worldX, y: mod.worldY, kind: mod.kind });
    }
    recomputeShipMetrics(state, true);
  }
  return detached;
}

/** Destroy a specific mounted module (e.g. from localized projectile hit) and trigger BFS detachment. */
export function destroyModuleAt(state: AegisState, q: number, r: number): { destroyed: boolean; detached: ShipModule[] } {
  const ship = state.ship;
  const idx = ship.modules.findIndex((m) => m.q === q && m.r === r);
  if (idx < 0) return { destroyed: false, detached: [] };
  const target = ship.modules[idx];
  if (target.kind === 'core') {
    target.hp = 0;
    state.mode = 'defeat';
    pushEvent(state, { type: 'defeat', x: ship.x, y: ship.y });
    return { destroyed: true, detached: [] };
  }
  ship.modules.splice(idx, 1);
  state.stats.modulesDestroyed++;
  pushEvent(state, { type: 'moduleDestroy', x: target.worldX, y: target.worldY, kind: target.kind });
  const detached = pruneDisconnectedModules(state);
  if (detached.length === 0) recomputeShipMetrics(state, true);
  return { destroyed: true, detached };
}

/** Pure side-effect-free selector for the next module that pressing X will jettison, plus BFS cascade count. */
export function previewJettisonTarget(
  state: AegisState,
  specific?: { q: number; r: number },
): { target: ShipModule; cascadeCount: number } | null {
  const ship = state.ship;
  const candidates = ship.modules.filter((m) => m.kind !== 'core');
  if (candidates.length === 0) return null;

  let chosen: ShipModule | undefined;
  if (specific) {
    chosen = candidates.find((m) => m.q === specific.q && m.r === specific.r);
  }
  if (!chosen) {
    const damaged = candidates.filter((m) => m.hp / m.maxHp < 0.85);
    const pool = damaged.length > 0 ? [...damaged] : [...candidates];
    pool.sort((a, b) => {
      if (damaged.length > 0) {
        const ratioDiff = a.hp / a.maxHp - b.hp / b.maxHp;
        if (Math.abs(ratioDiff) > 1e-9) return ratioDiff;
        const ringDiff = hexDistance(b.q, b.r) - hexDistance(a.q, a.r);
        if (ringDiff !== 0) return ringDiff;
        return b.id - a.id;
      }
      const ringDiff = hexDistance(b.q, b.r) - hexDistance(a.q, a.r);
      if (ringDiff !== 0) return ringDiff;
      const ratioDiff = a.hp / a.maxHp - b.hp / b.maxHp;
      if (Math.abs(ratioDiff) > 1e-9) return ratioDiff;
      return b.id - a.id;
    });
    chosen = pool[0];
  }
  if (!chosen) return null;

  // Compute side-effect-free BFS cascade count if chosen is removed
  const remaining = new Set<string>();
  for (const m of ship.modules) {
    if (m.id !== chosen.id) remaining.add(hexKey(m.q, m.r));
  }
  if (!remaining.has('0,0')) return { target: chosen, cascadeCount: 0 };
  const visited = new Set<string>(['0,0']);
  const queue: Array<[number, number]> = [[0, 0]];
  let head = 0;
  while (head < queue.length) {
    const [q, r] = queue[head++];
    for (const [dq, dr] of HEX_DIRS) {
      const k = hexKey(q + dq, r + dr);
      if (remaining.has(k) && !visited.has(k)) {
        visited.add(k);
        queue.push([q + dq, r + dr]);
      }
    }
  }
  return { target: chosen, cascadeCount: Math.max(0, remaining.size - visited.size) };
}

/** Jettison the most damaged (<85% HP) or outermost non-core module cleanly (plus BFS prune if it was a bridge). */
export function jettisonModule(state: AegisState, specific?: { q: number; r: number }): ShipModule | null {
  const ship = state.ship;
  const preview = previewJettisonTarget(state, specific);
  if (!preview) return null;
  const chosen = preview.target;

  ship.modules = ship.modules.filter((m) => m.id !== chosen.id);
  const dx = chosen.worldX - ship.x;
  const dy = chosen.worldY - ship.y;
  const len = Math.hypot(dx, dy) || 1;
  const impulse = state.catalog.physics.detachImpulse * 1.15;
  if (chosen.kind !== 'core') {
    state.salvage.push({
      id: state.nextId++,
      kind: chosen.kind,
      x: chosen.worldX,
      y: chosen.worldY,
      vx: ship.vx + (dx / len) * impulse,
      vy: ship.vy + (dy / len) * impulse,
      angle: ship.angle,
      angVel: 2.2,
      life: state.catalog.physics.salvageLifetime,
      fromDetachment: false,
      pickupCooldown: 1.0,
      hp: chosen.hp > 0 ? Math.min(chosen.maxHp, chosen.hp) : 1e-6,
      playerOwned: true,
    });
  }
  state.stats.modulesJettisoned++;
  pushEvent(state, { type: 'jettison', x: chosen.worldX, y: chosen.worldY, kind: chosen.kind });
  const detached = pruneDisconnectedModules(state);
  if (detached.length === 0) recomputeShipMetrics(state, true);
  return chosen;
}

// -----------------------------------------------------------------------------------------------
// Initialization & Wave / Boss Spawning
// -----------------------------------------------------------------------------------------------
export function createAegisGame(
  catalog: ModuleCatalog,
  waves: CarrierWavesConfig,
  seed: number,
  opts: { invulnerable?: boolean; bareCore?: boolean } = {},
): AegisState {
  const W = catalog.arena.width;
  const H = catalog.arena.height;
  const dt = 1 / catalog.arena.tickHz;
  const state: AegisState = {
    catalog,
    waves,
    dt,
    seed: seed >>> 0,
    rng: (seed >>> 0) || 1,
    tick: 0,
    mode: 'playing',
    invulnerable: Boolean(opts.invulnerable),
    waveIndex: -1,
    waveTick: 0,
    interludeTicks: Math.round(0.6 * catalog.arena.tickHz),
    schedule: [],
    scheduleCursor: 0,
    score: 0,
    ship: {
      x: W * 0.5,
      y: H * 0.78,
      vx: 0,
      vy: 0,
      angle: 0,
      angVel: 0,
      mass: 0,
      comX: 0,
      comY: 0,
      inertia: 0,
      effectiveInertia: catalog.physics.coreSelfInertia,
      thrustPower: catalog.physics.baseThrust,
      torquePower: catalog.physics.baseTorque,
      energy: 100,
      energyMax: 100,
      energyRegen: 24,
      shield: 30,
      shieldMax: 30,
      shieldRegen: 4,
      magnetActive: false,
      braking: false,
      thrustX: 0,
      thrustY: 0,
      turning: 0,
      dockFlash: 0,
      prevMask: 0,
      modules: [],
    },
    projectiles: [],
    salvage: [],
    enemies: [],
    boss: null,
    events: [],
    stats: {
      shotsFired: 0,
      volleysFired: 0,
      modulesDocked: 0,
      modulesJettisoned: 0,
      modulesDestroyed: 0,
      detachedByBfs: 0,
      enemiesDestroyed: 0,
      bossPartsDestroyed: 0,
      bossStageHistory: [],
      bossPartOrder: [],
      peakProjectiles: 0,
      moduleHitsTaken: 0,
      shieldAbsorbed: 0,
    },
    nextId: 1,
  };

  attachModule(state, 0, 0, 'core', false, { preserveWorldAnchor: false });
  if (!opts.bareCore) {
    for (const att of catalog.startingAttachments) {
      attachModule(state, att.q, att.r, att.kind, false, { preserveWorldAnchor: false });
    }
  }
  state.ship.energy = state.ship.energyMax;
  state.ship.shield = state.ship.shieldMax;
  return state;
}

function beginWave(state: AegisState, index: number): void {
  const wave = state.waves.waves[index];
  state.waveIndex = index;
  state.waveTick = 0;
  state.scheduleCursor = 0;
  state.schedule = [];
  const hz = state.catalog.arena.tickHz;
  for (const sp of wave.spawns) {
    for (let u = 0; u < sp.count; u++) {
      state.schedule.push({
        tick: Math.round((sp.at + u * sp.every) * hz),
        kind: sp.kind,
        x: sp.x + sp.dx * u,
        y: sp.y,
        drop: sp.drop,
      });
    }
  }
  state.schedule.sort((a, b) => a.tick - b.tick);
  pushEvent(state, { type: 'wave', x: state.catalog.arena.width * 0.5, y: 80, value: wave.id });
  if (wave.boss) spawnCarrierBoss(state, false);
}

function spawnEnemy(state: AegisState, kind: EnemyKind, x: number, y: number, dropKind?: Exclude<ModuleKind, 'core'>): EnemyShip {
  const arch = state.waves.enemyArchetypes[kind];
  const e: EnemyShip = {
    id: state.nextId++,
    kind,
    x,
    y,
    vx: 0,
    vy: arch.speed,
    hp: arch.hp,
    maxHp: arch.hp,
    radius: arch.radius,
    fireCd: arch.fireInterval * (0.35 + 0.5 * nextRand(state)),
    age: 0,
    hitFlash: 0,
    score: arch.score,
    dropKind,
    color: arch.color,
  };
  state.enemies.push(e);
  return e;
}

export function spawnSalvage(state: AegisState, kind: Exclude<ModuleKind, 'core'>, x: number, y: number, vx = 0, vy = 18): SalvageModule {
  const s: SalvageModule = {
    id: state.nextId++,
    kind,
    x,
    y,
    vx,
    vy,
    angle: nextRand(state) * Math.PI * 2,
    angVel: (nextRand(state) - 0.5) * 2.2,
    life: state.catalog.physics.salvageLifetime,
    fromDetachment: false,
    pickupCooldown: 0,
    hp: state.catalog.modules[kind].maxHp,
    playerOwned: false,
  };
  state.salvage.push(s);
  return s;
}

function pickDropKind(state: AegisState, preferred?: Exclude<ModuleKind, 'core'>): Exclude<ModuleKind, 'core'> {
  if (preferred) return preferred;
  const kinds: Array<Exclude<ModuleKind, 'core'>> = ['laser', 'thruster', 'shield', 'reactor'];
  const total = kinds.reduce((acc, k) => acc + state.catalog.modules[k].dropWeight, 0);
  let r = nextRand(state) * total;
  for (const k of kinds) {
    r -= state.catalog.modules[k].dropWeight;
    if (r <= 0) return k;
  }
  return 'laser';
}

function layoutCarrierParts(boss: CarrierBoss): void {
  for (const p of boss.parts) {
    if (p.kind === 'turret') {
      const a = p.orbitAngle + boss.orbitTheta;
      p.x = boss.x + Math.cos(a) * p.orbitRadius;
      p.y = boss.y + Math.sin(a) * p.orbitRadius;
    } else {
      p.x = boss.x + p.ox;
      p.y = boss.y + p.oy;
    }
  }
}

export function spawnCarrierBoss(state: AegisState, skipEntry = false): CarrierBoss {
  const bc = state.waves.carrierBoss;
  const boss: CarrierBoss = {
    name: bc.name,
    x: bc.anchorX,
    y: skipEntry ? bc.anchorY : bc.entryY,
    age: 0,
    stage: 1,
    entering: !skipEntry,
    entryT: 0,
    transitionT: 0,
    swayPhase: 0,
    swayAmpCurrent: bc.swayAmp[0],
    orbitTheta: 0,
    cdA: 0.9,
    cdB: 1.5,
    ringRot: 0,
    parts: bc.parts.map((p) => ({
      id: p.id,
      kind: p.kind,
      stage: p.stage,
      ox: p.ox ?? 0,
      oy: p.oy ?? 0,
      orbitRadius: p.orbitRadius ?? 0,
      orbitAngle: p.orbitAngle ?? 0,
      x: bc.anchorX,
      y: bc.anchorY,
      radius: p.radius,
      hp: p.hp,
      maxHp: p.hp,
      alive: true,
      score: p.score,
      hitFlash: 0,
    })),
  };
  layoutCarrierParts(boss);
  state.boss = boss;
  state.stats.bossStageHistory = [1];
  return boss;
}

export function jumpToCarrierBoss(state: AegisState, stage: 1 | 2 | 3 = 1): void {
  const bossIdx = state.waves.waves.findIndex((w) => w.boss);
  state.enemies = [];
  state.projectiles = [];
  state.interludeTicks = 0;
  beginWave(state, bossIdx >= 0 ? bossIdx : state.waves.waves.length - 1);
  const boss = spawnCarrierBoss(state, true);
  for (const p of boss.parts) {
    if (p.stage < stage) {
      p.alive = false;
      p.hp = 0;
    }
  }
  boss.stage = stage;
  boss.swayAmpCurrent = state.waves.carrierBoss.swayAmp[stage - 1];
  state.stats.bossStageHistory = [];
  for (let s = 1; s <= stage; s++) state.stats.bossStageHistory.push(s);
  layoutCarrierParts(boss);
}

export function isCarrierPartVulnerable(boss: CarrierBoss, part: CarrierPart): boolean {
  return part.alive && part.stage === boss.stage && !boss.entering && boss.transitionT <= 0;
}

// -----------------------------------------------------------------------------------------------
// Geometry helper: swept segment-circle
// -----------------------------------------------------------------------------------------------
function segCircleFirstHitT(x0: number, y0: number, x1: number, y1: number, cx: number, cy: number, r: number): number | null {
  const fx = x0 - cx;
  const fy = y0 - cy;
  const r2 = r * r;
  const c = fx * fx + fy * fy - r2;
  if (c <= 0) return 0;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const a = dx * dx + dy * dy;
  if (a <= 1e-12) return null;
  const b = fx * dx + fy * dy;
  const disc = b * b - a * c;
  if (disc < 0) return null;
  const sqrtD = Math.sqrt(disc);
  const t1 = (-b - sqrtD) / a;
  const t2 = (-b + sqrtD) / a;
  if (t2 < 0 || t1 > 1) return null;
  return t1 < 0 ? 0 : t1;
}

function fireProjectile(
  state: AegisState,
  owner: 'player' | 'enemy',
  x: number,
  y: number,
  vx: number,
  vy: number,
  radius: number,
  damage: number,
  color: string,
  life = 4.2,
): void {
  state.projectiles.push({
    id: state.nextId++,
    owner,
    x,
    y,
    px: x,
    py: y,
    vx,
    vy,
    radius,
    damage,
    life,
    color,
  });
}

// -----------------------------------------------------------------------------------------------
// Fixed-timestep simulation tick
// -----------------------------------------------------------------------------------------------
export function stepAegis(state: AegisState, inputMask: number, aimAngle?: number | null): void {
  state.events.length = 0;
  if (state.mode !== 'playing') {
    return;
  }
  state.tick++;

  const dt = state.dt;
  const phys = state.catalog.physics;
  const ship = state.ship;

  // 1) Waves & scheduling
  if (state.interludeTicks > 0) {
    state.interludeTicks--;
    if (state.interludeTicks === 0 && state.waveIndex + 1 < state.waves.waves.length) {
      beginWave(state, state.waveIndex + 1);
    }
  } else if (state.waveIndex >= 0) {
    state.waveTick++;
    const w = state.waves.waves[state.waveIndex];
    while (state.scheduleCursor < state.schedule.length && state.schedule[state.scheduleCursor].tick <= state.waveTick) {
      const item = state.schedule[state.scheduleCursor++];
      spawnEnemy(state, item.kind, item.x, item.y, item.drop);
    }
    if (!w.boss && state.waveIndex + 1 < state.waves.waves.length) {
      const cleared = state.scheduleCursor >= state.schedule.length && state.enemies.length === 0;
      const timedOut = w.maxSeconds > 0 && state.waveTick >= w.maxSeconds * state.catalog.arena.tickHz;
      if (cleared || timedOut) {
        state.interludeTicks = Math.round(state.waves.interludeSeconds * state.catalog.arena.tickHz);
      }
    }
  }

  // 2) Ship 4-way Newtonian inertia physics (mass M, CoM, inertia I) + PD rigid-body torque attitude control
  const txIn = (inputMask & AEGIS_INPUT.THRUST_RIGHT ? 1 : 0) - (inputMask & AEGIS_INPUT.THRUST_LEFT ? 1 : 0);
  const tyIn = (inputMask & AEGIS_INPUT.THRUST_DOWN ? 1 : 0) - (inputMask & AEGIS_INPUT.THRUST_UP ? 1 : 0);
  ship.thrustX = txIn;
  ship.thrustY = tyIn;
  ship.braking = Boolean(inputMask & AEGIS_INPUT.BRAKE);
  ship.magnetActive = Boolean(inputMask & AEGIS_INPUT.MAGNET);

  if (txIn !== 0 || tyIn !== 0) {
    const invLen = 1 / Math.hypot(txIn, tyIn);
    const ax = (txIn * invLen * ship.thrustPower) / Math.max(1, ship.mass);
    const ay = (tyIn * invLen * ship.thrustPower) / Math.max(1, ship.mass);
    ship.vx += ax * dt;
    ship.vy += ay * dt;
  }

  const effI = Math.max(500, ship.effectiveInertia);
  const manualTurn = (inputMask & AEGIS_INPUT.TURN_RIGHT ? 1 : 0) - (inputMask & AEGIS_INPUT.TURN_LEFT ? 1 : 0);
  let torque = 0;
  if (manualTurn !== 0) {
    ship.turning = manualTurn;
    torque = manualTurn * ship.torquePower;
  } else if (aimAngle !== undefined && aimAngle !== null && Number.isFinite(aimAngle)) {
    let err = aimAngle - ship.angle;
    while (err > Math.PI) err -= Math.PI * 2;
    while (err < -Math.PI) err += Math.PI * 2;
    const absErr = Math.abs(err);
    const maxAlpha = ship.torquePower / effI;
    // A3: Kinematic stopping-distance velocity envelope + smooth damping all the way to zero (0 deg static overshoot)
    const brakeV = Math.sqrt(2 * maxAlpha * 0.72 * absErr);
    const desiredVel = absErr < 1e-5 ? 0 : Math.sign(err) * Math.min(phys.maxAngularSpeed, absErr * 10.5, brakeV);
    const desiredAlpha = (desiredVel - ship.angVel) / Math.max(dt, 0.032) + phys.angularDrag * ship.angVel;
    torque = Math.max(-ship.torquePower, Math.min(ship.torquePower, desiredAlpha * effI));
    ship.turning = absErr > 0.04 ? Math.sign(torque) : 0;
  } else {
    ship.turning = 0;
    torque = 0;
  }
  const alpha = torque / effI;
  ship.angVel += alpha * dt;

  const linDamp = ship.braking ? phys.brakeLinearDamp : phys.linearDrag;
  const angDamp = ship.braking ? phys.brakeAngularDamp : phys.angularDrag;
  ship.vx *= Math.max(0, 1 - linDamp * dt);
  ship.vy *= Math.max(0, 1 - linDamp * dt);
  ship.angVel *= Math.max(0, 1 - angDamp * dt);

  const speed = Math.hypot(ship.vx, ship.vy);
  if (speed > phys.maxSpeed) {
    ship.vx = (ship.vx / speed) * phys.maxSpeed;
    ship.vy = (ship.vy / speed) * phys.maxSpeed;
  }
  if (Math.abs(ship.angVel) > phys.maxAngularSpeed) {
    ship.angVel = Math.sign(ship.angVel) * phys.maxAngularSpeed;
  }

  ship.x += ship.vx * dt;
  ship.y += ship.vy * dt;
  ship.angle += ship.angVel * dt;

  clampShipToArena(state);

  ship.dockFlash = Math.max(0, ship.dockFlash - dt);
  ship.energy = Math.max(0, Math.min(ship.energyMax, ship.energy + ship.energyRegen * dt));
  ship.shield = Math.max(0, Math.min(ship.shieldMax, ship.shield + ship.shieldRegen * dt));

  for (const mod of ship.modules) {
    mod.fireCd = Math.max(0, mod.fireCd - dt);
    mod.weldTimer = Math.max(0, mod.weldTimer - dt);
    mod.hitFlash = Math.max(0, mod.hitFlash - dt);
  }
  syncModuleWorldPositions(ship);
  // A4: Compute forward vector AFTER ship.angle integration so laser muzzles & velocity strictly match current barrel heading
  const fwdX = Math.sin(ship.angle);
  const fwdY = -Math.cos(ship.angle);

  // Jettison (edge-triggered)
  if ((inputMask & AEGIS_INPUT.JETTISON) && !(ship.prevMask & AEGIS_INPUT.JETTISON)) {
    jettisonModule(state);
  }

  // 3) Synchronized multi-turret laser fire (core + all docked lasers)
  if (inputMask & AEGIS_INPUT.FIRE) {
    const barrels = ship.modules.filter((m) => (m.kind === 'core' || m.kind === 'laser') && m.fireCd <= 0);
    if (barrels.length > 0) {
      let firedInVolley = 0;
      for (const barrel of barrels) {
        const spec = state.catalog.modules[barrel.kind];
        if (ship.energy < spec.energyPerShot) continue;
        ship.energy -= spec.energyPerShot;
        barrel.fireCd = spec.fireInterval;
        const muzzleX = barrel.worldX + fwdX * (state.catalog.arena.hexRadius * 0.85);
        const muzzleY = barrel.worldY + fwdY * (state.catalog.arena.hexRadius * 0.85);
        fireProjectile(
          state,
          'player',
          muzzleX,
          muzzleY,
          fwdX * spec.bulletSpeed + ship.vx * 0.2,
          fwdY * spec.bulletSpeed + ship.vy * 0.2,
          barrel.kind === 'laser' ? 4.5 : 4,
          spec.bulletDamage,
          barrel.kind === 'laser' ? '#ff9f43' : '#4df5ff',
          2.2,
        );
        state.stats.shotsFired++;
        firedInVolley++;
      }
      if (firedInVolley > 0) {
        state.stats.volleysFired++;
        pushEvent(state, { type: 'shoot', x: ship.x, y: ship.y, value: firedInVolley });
      }
    }
  }
  ship.prevMask = inputMask;

  // 4) Salvage drift, magnetic tractor pull & hex hardpoint docking
  updateSalvageAndDocking(state);

  // 5) Enemies & Carrier Boss
  updateEnemies(state);
  if (state.boss) updateCarrierBoss(state, state.boss);

  // 6) Projectiles & localized collisions
  updateProjectilesAndCollisions(state);

  if (state.projectiles.length + state.salvage.length > state.stats.peakProjectiles) {
    state.stats.peakProjectiles = state.projectiles.length + state.salvage.length;
  }
}

function updateSalvageAndDocking(state: AegisState): void {
  const dt = state.dt;
  const W = state.catalog.arena.width;
  const H = state.catalog.arena.height;
  const phys = state.catalog.physics;
  const ship = state.ship;
  let openSlots = ship.magnetActive ? listOpenHardpoints(state) : [];

  let write = 0;
  for (let i = 0; i < state.salvage.length; i++) {
    const sv = state.salvage[i];
    sv.life -= dt;
    if (sv.life <= 0) continue;
    sv.pickupCooldown = Math.max(0, sv.pickupCooldown - dt);

    let docked = false;
    if (ship.magnetActive && sv.pickupCooldown <= 0 && openSlots.length > 0) {
      const dx = ship.x - sv.x;
      const dy = ship.y - sv.y;
      const dist = Math.hypot(dx, dy);
      if (dist <= phys.magnetRange) {
        // Pull toward nearest open hardpoint
        let best = openSlots[0];
        let bestD = Infinity;
        for (const slot of openSlots) {
          const sd = Math.hypot(slot.worldX - sv.x, slot.worldY - sv.y);
          if (sd < bestD) { bestD = sd; best = slot; }
        }
        const sx = best.worldX - sv.x;
        const sy = best.worldY - sv.y;
        const slen = Math.hypot(sx, sy) || 1;
        sv.vx += (sx / slen) * phys.magnetPull * dt * 2.2;
        sv.vy += (sy / slen) * phys.magnetPull * dt * 2.2;
        if (bestD <= phys.dockSnapDistance) {
          const added = attachModule(state, best.q, best.r, sv.kind, true, {
            initialHp: sv.hp,
            grantBonus: !sv.playerOwned,
            preserveWorldAnchor: true,
          });
          if (added) {
            docked = true;
            if (!sv.playerOwned) state.score += 120;
            openSlots = listOpenHardpoints(state);
          }
        }
      }
    }
    if (docked) continue;

    sv.vx *= Math.max(0, 1 - phys.salvageDrag * dt);
    sv.vy *= Math.max(0, 1 - phys.salvageDrag * dt);
    sv.x += sv.vx * dt;
    sv.y += sv.vy * dt;
    sv.angle += sv.angVel * dt;

    if (sv.x < 18) { sv.x = 18; sv.vx = Math.abs(sv.vx) * 0.6; }
    else if (sv.x > W - 18) { sv.x = W - 18; sv.vx = -Math.abs(sv.vx) * 0.6; }
    if (sv.y < 18) { sv.y = 18; sv.vy = Math.abs(sv.vy) * 0.6; }
    else if (sv.y > H - 18) { sv.y = H - 18; sv.vy = -Math.abs(sv.vy) * 0.6; }

    state.salvage[write++] = sv;
  }
  state.salvage.length = write;
}

function updateEnemies(state: AegisState): void {
  const dt = state.dt;
  const W = state.catalog.arena.width;
  const H = state.catalog.arena.height;
  const ship = state.ship;
  let write = 0;

  for (let i = 0; i < state.enemies.length; i++) {
    const e = state.enemies[i];
    if (e.hp <= 0) continue;
    e.age += dt;
    e.hitFlash = Math.max(0, e.hitFlash - dt);
    const arch = state.waves.enemyArchetypes[e.kind];

    if (e.kind === 'interceptor') {
      const dx = ship.x - e.x;
      const dy = ship.y - e.y;
      const d = Math.hypot(dx, dy) || 1;
      e.vx += ((dx / d) * arch.speed - e.vx) * dt * 2.4;
      e.vy += ((dy / d) * arch.speed - e.vy) * dt * 2.4;
      e.x += e.vx * dt;
      e.y += e.vy * dt;
    } else if (e.kind === 'skiff') {
      e.vx = Math.cos(e.age * 1.9 + e.id) * 115;
      e.vy = e.y < 210 ? arch.speed : arch.speed * 0.38;
      e.x += e.vx * dt;
      e.y += e.vy * dt;
    } else {
      const targetY = e.kind === 'frigate' ? 175 : 220;
      e.vy = e.y < targetY ? arch.speed * 1.3 : (e.age > 12 ? arch.speed * 0.7 : 0);
      e.vx = Math.sin(e.age * 1.1 + e.id) * 90;
      e.x += e.vx * dt;
      e.y += e.vy * dt;
    }

    if (e.x < 34) e.x = 34;
    if (e.x > W - 34) e.x = W - 34;

    e.fireCd -= dt;
    if (e.fireCd <= 0 && e.y > 24 && e.y < H * 0.74) {
      e.fireCd = arch.fireInterval * (0.85 + 0.3 * nextRand(state));
      const aim = Math.atan2(ship.y - e.y, ship.x - e.x);
      if (e.kind === 'frigate') {
        for (let k = -2; k <= 2; k++) {
          const a = aim + k * 0.16;
          fireProjectile(state, 'enemy', e.x, e.y + e.radius * 0.5, Math.cos(a) * arch.bulletSpeed, Math.sin(a) * arch.bulletSpeed, 5.5, arch.bulletDamage, '#e0aaff');
        }
      } else if (e.kind === 'corvette') {
        for (let k = -1; k <= 1; k++) {
          const a = aim + k * 0.18;
          fireProjectile(state, 'enemy', e.x, e.y + e.radius * 0.5, Math.cos(a) * arch.bulletSpeed, Math.sin(a) * arch.bulletSpeed, 5, arch.bulletDamage, '#ffbe55');
        }
      } else {
        fireProjectile(state, 'enemy', e.x, e.y + e.radius * 0.5, Math.cos(aim) * arch.bulletSpeed, Math.sin(aim) * arch.bulletSpeed, 4.5, arch.bulletDamage, '#ff5d8f');
      }
    }

    if (e.y < H + 60) state.enemies[write++] = e;
  }
  state.enemies.length = write;
}

function updateCarrierBoss(state: AegisState, boss: CarrierBoss): void {
  const dt = state.dt;
  const bc = state.waves.carrierBoss;
  boss.age += dt;
  for (const p of boss.parts) p.hitFlash = Math.max(0, p.hitFlash - dt);

  if (boss.entering) {
    boss.entryT += dt;
    const k = Math.min(1, boss.entryT / bc.entrySeconds);
    const ease = 1 - Math.pow(1 - k, 3);
    boss.y = bc.entryY + (bc.anchorY - bc.entryY) * ease;
    if (k >= 1) boss.entering = false;
  } else {
    const idx = boss.stage - 1;
    const targetAmp = bc.swayAmp[idx];
    // B2: Smoothly ramp swayAmp across stage transitions to eliminate 38-59 px horizontal snap
    boss.swayAmpCurrent += (targetAmp - boss.swayAmpCurrent) * Math.min(1, dt * 3.5);
    boss.swayPhase += 2 * Math.PI * bc.swayFreq[idx] * dt;
    boss.x = bc.anchorX + Math.sin(boss.swayPhase) * boss.swayAmpCurrent;
    boss.y = bc.anchorY + Math.sin(boss.age * 1.4) * 18;
    if (boss.stage >= 2) {
      boss.orbitTheta += bc.stage2.turretOrbitSpeed * (boss.stage === 3 ? 1.3 : 1) * dt;
    }
  }
  layoutCarrierParts(boss);

  if (boss.transitionT > 0) {
    boss.transitionT = Math.max(0, boss.transitionT - dt);
    return;
  }
  if (boss.entering || state.mode !== 'playing') return;

  boss.cdA -= dt;
  boss.cdB -= dt;
  const ship = state.ship;

  if (boss.stage === 1) {
    const s1 = bc.stage1;
    if (boss.cdA <= 0) {
      boss.cdA = s1.bayVolleyInterval;
      for (const bay of boss.parts.filter((p) => p.kind === 'bay' && p.alive)) {
        const aim = Math.atan2(ship.y - bay.y, ship.x - bay.x);
        for (let k = 0; k < s1.bayVolleyCount; k++) {
          const a = aim + (k - (s1.bayVolleyCount - 1) / 2) * 0.16;
          fireProjectile(state, 'enemy', bay.x, bay.y + 18, Math.cos(a) * s1.bayBulletSpeed, Math.sin(a) * s1.bayBulletSpeed, 5, 9, '#24d1b8');
        }
      }
    }
    if (boss.cdB <= 0) {
      boss.cdB = s1.droneSpawnInterval;
      const activeDrones = state.enemies.filter((e) => e.kind === 'interceptor').length;
      if (activeDrones < s1.maxActiveDrones) {
        const bays = boss.parts.filter((p) => p.kind === 'bay' && p.alive);
        for (const bay of bays) {
          if (state.enemies.filter((e) => e.kind === 'interceptor').length < s1.maxActiveDrones) {
            spawnEnemy(state, 'interceptor', bay.x, bay.y + 28, pickDropKind(state));
          }
        }
      }
    }
  } else if (boss.stage === 2) {
    const s2 = bc.stage2;
    if (boss.cdA <= 0) {
      boss.cdA = s2.turretFireInterval;
      for (const tur of boss.parts.filter((p) => p.kind === 'turret' && p.alive)) {
        const aim = Math.atan2(ship.y - tur.y, ship.x - tur.x);
        fireProjectile(state, 'enemy', tur.x, tur.y, Math.cos(aim) * s2.turretBulletSpeed, Math.sin(aim) * s2.turretBulletSpeed, 5.2, 10, '#f7a428');
      }
    }
    if (boss.cdB <= 0) {
      boss.cdB = s2.corePulseInterval;
      boss.ringRot += 0.24;
      for (let k = 0; k < s2.corePulseCount; k++) {
        const a = boss.ringRot + (k / s2.corePulseCount) * Math.PI * 2;
        fireProjectile(state, 'enemy', boss.x, boss.y, Math.cos(a) * s2.corePulseSpeed, Math.sin(a) * s2.corePulseSpeed, 5, 8, '#ffd166');
      }
    }
  } else {
    const s3 = bc.stage3;
    if (boss.cdA <= 0) {
      boss.cdA = s3.ringInterval;
      boss.ringRot += 0.19;
      for (let k = 0; k < s3.ringCount; k++) {
        const a = boss.ringRot + (k / s3.ringCount) * Math.PI * 2;
        fireProjectile(state, 'enemy', boss.x, boss.y, Math.cos(a) * s3.ringSpeed, Math.sin(a) * s3.ringSpeed, 5.2, 9, '#ff3b6b');
      }
    }
    if (boss.cdB <= 0) {
      boss.cdB = s3.beamBurstInterval;
      const aim = Math.atan2(ship.y - boss.y, ship.x - boss.x);
      for (let k = 0; k < s3.beamBurstCount; k++) {
        const spd = s3.beamBurstSpeed + k * 28;
        fireProjectile(state, 'enemy', boss.x, boss.y + 30, Math.cos(aim) * spd, Math.sin(aim) * spd, 6, 11, '#ff7aa2');
      }
    }
  }
}

function damageCarrierPart(state: AegisState, boss: CarrierBoss, part: CarrierPart, dmg: number): void {
  part.hp -= dmg;
  part.hitFlash = 0.12;
  if (part.hp > 0) return;

  part.hp = 0;
  part.alive = false;
  state.score += part.score;
  state.stats.bossPartsDestroyed++;
  state.stats.bossPartOrder.push(part.id);
  pushEvent(state, { type: 'partDestroy', x: part.x, y: part.y, kind: part.id });
  // Drop a bonus salvage module whenever a boss part is destroyed
  if (part.kind !== 'core') {
    spawnSalvage(state, pickDropKind(state), part.x, part.y, (nextRand(state) - 0.5) * 60, 65);
  }

  const remainingInStage = boss.parts.some((q) => q.alive && q.stage === boss.stage);
  if (remainingInStage) return;

  if (boss.stage >= 3) {
    state.mode = 'victory';
    for (const pr of state.projectiles) if (pr.owner === 'enemy') pr.life = -1;
    for (const e of state.enemies) {
      if (e.hp > 0) {
        e.hp = 0;
        pushEvent(state, { type: 'enemyExplode', x: e.x, y: e.y, kind: e.kind });
      }
    }
    state.score += state.ship.modules.length * 400;
    pushEvent(state, { type: 'victory', x: boss.x, y: boss.y });
    return;
  }

  boss.stage = (boss.stage + 1) as 2 | 3;
  boss.transitionT = state.waves.carrierBoss.transitionSeconds;
  boss.cdA = 0.6;
  boss.cdB = 1.2;
  state.stats.bossStageHistory.push(boss.stage);
  // Clear all enemy projectiles and lingering stage drones cleanly on stage transition
  for (const pr of state.projectiles) if (pr.owner === 'enemy') pr.life = -1;
  for (const e of state.enemies) {
    if (e.hp > 0) {
      e.hp = 0;
      pushEvent(state, { type: 'enemyExplode', x: e.x, y: e.y, kind: e.kind });
    }
  }
  pushEvent(state, { type: 'bossStage', x: boss.x, y: boss.y, value: boss.stage });
}

function updateProjectilesAndCollisions(state: AegisState): void {
  const dt = state.dt;
  const W = state.catalog.arena.width;
  const H = state.catalog.arena.height;
  const modHitRadius = state.catalog.arena.hexRadius * 0.88;
  const ship = state.ship;
  const boss = state.boss;

  let write = 0;
  for (let i = 0; i < state.projectiles.length; i++) {
    const pr = state.projectiles[i];
    if (pr.life <= 0) continue;
    const stepDt = Math.min(dt, pr.life);
    pr.px = pr.x;
    pr.py = pr.y;
    pr.x += pr.vx * stepDt;
    pr.y += pr.vy * stepDt;
    pr.life -= dt;

    let consumed = false;
    if (pr.owner === 'player') {
      // B2: Unified global earliest-contact-time selection across BOTH ordinary enemies and Boss parts
      let bestEnemy: EnemyShip | null = null;
      let bestEnemyT = Infinity;
      for (const e of state.enemies) {
        if (e.hp <= 0) continue;
        const hitT = segCircleFirstHitT(pr.px, pr.py, pr.x, pr.y, e.x, e.y, e.radius + pr.radius);
        if (hitT !== null && (hitT < bestEnemyT || (hitT === bestEnemyT && bestEnemy && e.id < bestEnemy.id))) {
          bestEnemyT = hitT;
          bestEnemy = e;
        }
      }
      let bestPart: CarrierPart | null = null;
      let bestPartT = Infinity;
      if (boss && state.mode === 'playing') {
        for (const part of boss.parts) {
          if (!part.alive) continue;
          const hitT = segCircleFirstHitT(pr.px, pr.py, pr.x, pr.y, part.x, part.y, part.radius + pr.radius);
          if (hitT !== null && hitT < bestPartT) {
            bestPartT = hitT;
            bestPart = part;
          }
        }
      }
      if (bestPart && (!bestEnemy || bestPartT < bestEnemyT - 1e-12)) {
        consumed = true;
        if (isCarrierPartVulnerable(boss!, bestPart)) {
          damageCarrierPart(state, boss!, bestPart, pr.damage);
        }
      } else if (bestEnemy) {
        bestEnemy.hp -= pr.damage;
        bestEnemy.hitFlash = 0.09;
        consumed = true;
        if (bestEnemy.hp <= 0) {
          bestEnemy.hp = 0;
          state.score += bestEnemy.score;
          state.stats.enemiesDestroyed++;
          pushEvent(state, { type: 'enemyExplode', x: bestEnemy.x, y: bestEnemy.y, kind: bestEnemy.kind });
          const arch = state.waves.enemyArchetypes[bestEnemy.kind];
          if (nextRand(state) <= arch.dropChance) {
            spawnSalvage(state, pickDropKind(state, bestEnemy.dropKind), bestEnemy.x, bestEnemy.y, (nextRand(state) - 0.5) * 45, 38);
          }
        }
      }
    } else if (state.mode === 'playing') {
      // Localized hit test: outer rings strictly first; within the same ring, earliest segment contact time first
      let chosenMod: ShipModule | null = null;
      let chosenRing = -1;
      let chosenT = Infinity;
      for (const mod of ship.modules) {
        const hitT = segCircleFirstHitT(pr.px, pr.py, pr.x, pr.y, mod.worldX, mod.worldY, modHitRadius + pr.radius);
        if (hitT === null) continue;
        const ring = hexDistance(mod.q, mod.r);
        if (
          !chosenMod ||
          ring > chosenRing ||
          (ring === chosenRing &&
            (hitT < chosenT - 1e-12 ||
              (Math.abs(hitT - chosenT) <= 1e-12 && (mod.q < chosenMod.q || (mod.q === chosenMod.q && mod.r < chosenMod.r)))))
        ) {
          chosenMod = mod;
          chosenRing = ring;
          chosenT = hitT;
        }
      }
      if (chosenMod) {
        const mod = chosenMod;
        consumed = true;
        state.stats.moduleHitsTaken++;
        if (!state.invulnerable) {
          if (ship.shield > 0) {
            const absorbed = Math.min(ship.shield, pr.damage);
            ship.shield -= absorbed;
            state.stats.shieldAbsorbed += absorbed;
            pushEvent(state, { type: 'shieldHit', x: mod.worldX, y: mod.worldY, value: absorbed });
            const rem = pr.damage - absorbed;
            if (rem > 0) {
              mod.hp -= rem;
              mod.hitFlash = 0.14;
              pushEvent(state, { type: 'moduleHit', x: mod.worldX, y: mod.worldY, kind: mod.kind, value: rem });
            }
          } else {
            mod.hp -= pr.damage;
            mod.hitFlash = 0.14;
            pushEvent(state, { type: 'moduleHit', x: mod.worldX, y: mod.worldY, kind: mod.kind });
          }
          if (mod.hp <= 0) {
            destroyModuleAt(state, mod.q, mod.r);
          }
        }
      }
    }

    if (!consumed && pr.life > 0 && pr.x >= -40 && pr.x <= W + 40 && pr.y >= -40 && pr.y <= H + 40) {
      state.projectiles[write++] = pr;
    }
  }
  state.projectiles.length = write;
  // Purge any projectiles expired mid-sweep (e.g., boss stage clear)
  state.projectiles = state.projectiles.filter((p) => p.life > 0);
  state.enemies = state.enemies.filter((e) => e.hp > 0);
}

// -----------------------------------------------------------------------------------------------
// Deterministic Autopilot (used by title attract, Seed=42 replay & headless boss test)
// -----------------------------------------------------------------------------------------------
export function aegisAutopilot(state: AegisState): number {
  if (state.mode !== 'playing') return 0;
  const ship = state.ship;
  const W = state.catalog.arena.width;
  const H = state.catalog.arena.height;
  let mask = 0;

  // Pick primary combat target
  let tx = W * 0.5;
  let ty = 180;
  let hasTarget = false;
  if (state.boss && !state.boss.entering) {
    const vul = state.boss.parts.filter((p) => isCarrierPartVulnerable(state.boss as CarrierBoss, p));
    if (vul.length > 0) {
      vul.sort((a, b) => Math.hypot(a.x - ship.x, a.y - ship.y) - Math.hypot(b.x - ship.x, b.y - ship.y));
      tx = vul[0].x;
      ty = vul[0].y;
      hasTarget = true;
    }
  } else if (state.enemies.length > 0) {
    let best = state.enemies[0];
    let bestD = Infinity;
    for (const e of state.enemies) {
      const d = Math.hypot(e.x - ship.x, e.y - ship.y);
      if (d < bestD) { bestD = d; best = e; }
    }
    tx = best.x;
    ty = best.y;
    hasTarget = true;
  }

  // Opportunistic salvage magnet pickup if slots available
  const slots = listOpenHardpoints(state);
  let nearestSalvage: SalvageModule | null = null;
  let salvageDist = Infinity;
  if (slots.length > 0 && state.salvage.length > 0) {
    for (const sv of state.salvage) {
      const d = Math.hypot(sv.x - ship.x, sv.y - ship.y);
      if (d < salvageDist) { salvageDist = d; nearestSalvage = sv; }
    }
  }
  if (nearestSalvage && salvageDist < state.catalog.physics.magnetRange * 1.05) {
    mask |= AEGIS_INPUT.MAGNET;
  }

  // Desired hover point below the target, actively evading incoming bullets
  let goalX = nearestSalvage && salvageDist < 260 && ship.modules.length < 8 ? nearestSalvage.x : tx;
  let goalY = nearestSalvage && salvageDist < 260 && ship.modules.length < 8 ? nearestSalvage.y : Math.min(H - 110, Math.max(480, ty + 350));

  let evadeX = 0;
  let evadeY = 0;
  for (const pr of state.projectiles) {
    if (pr.owner !== 'enemy') continue;
    const dx = ship.x - pr.x;
    const dy = ship.y - pr.y;
    const d2 = dx * dx + dy * dy;
    if (d2 < 175 * 175 && d2 > 1) {
      const vl = Math.hypot(pr.vx, pr.vy) || 1;
      const nx = -pr.vy / vl;
      const ny = pr.vx / vl;
      const side = dx * nx + dy * ny >= 0 ? 1 : -1;
      const weight = 26000 / Math.max(600, d2);
      evadeX += nx * side * weight;
      evadeY += ny * side * weight;
    }
  }
  goalX = Math.max(95, Math.min(W - 95, goalX + evadeX));
  goalY = Math.max(390, Math.min(H - 85, goalY + evadeY));

  // Omni-directional 4-way Newtonian strafing toward goal while independently aiming nose at combat target
  const dxGoal = goalX - ship.x;
  const dyGoal = goalY - ship.y;
  const distToGoal = Math.hypot(dxGoal, dyGoal);
  if (dxGoal > 24) mask |= AEGIS_INPUT.THRUST_RIGHT;
  else if (dxGoal < -24) mask |= AEGIS_INPUT.THRUST_LEFT;
  if (dyGoal > 24) mask |= AEGIS_INPUT.THRUST_DOWN;
  else if (dyGoal < -24) mask |= AEGIS_INPUT.THRUST_UP;
  if (distToGoal <= 30 && Math.hypot(ship.vx, ship.vy) > 80) {
    mask |= AEGIS_INPUT.BRAKE;
  }

  const desiredAngle = hasTarget ? Math.atan2(tx - ship.x, -(ty - ship.y)) : 0;
  let diff = desiredAngle - ship.angle;
  while (diff > Math.PI) diff -= Math.PI * 2;
  while (diff < -Math.PI) diff += Math.PI * 2;
  const leadDiff = diff - ship.angVel * 0.14;
  if (leadDiff > 0.04) mask |= AEGIS_INPUT.TURN_RIGHT;
  else if (leadDiff < -0.04) mask |= AEGIS_INPUT.TURN_LEFT;

  // Fire whenever nose faces roughly toward target
  if (hasTarget) {
    if (Math.abs(diff) < 0.32) mask |= AEGIS_INPUT.FIRE;
  }

  return mask;
}

// -----------------------------------------------------------------------------------------------
// Deterministic Hash & Snapshot
// -----------------------------------------------------------------------------------------------
export function aegisStateHash(state: AegisState): string {
  // Exact full-precision decimal for all combat thresholds/timers/stats; 1e-6 quantization for trig-derived kinematics so Node & Chromium V8 match bit-for-bit despite 1-ULP libm trig differences.
  const n = (v: number): string => (Object.is(v, -0) ? '0' : String(v));
  const q6 = (v: number): string => String(Math.round(v * 1e6) || 0);
  const s = state.ship;
  const tokens: string[] = [
    String(state.tick),
    n(state.dt),
    String(state.seed),
    String(state.score),
    String(state.rng),
    String(state.nextId),
    state.mode,
    state.invulnerable ? '1' : '0',
    String(state.waveIndex),
    String(state.waveTick),
    String(state.interludeTicks),
    String(state.scheduleCursor),
    String(s.prevMask),
    q6(s.x),
    q6(s.y),
    q6(s.vx),
    q6(s.vy),
    q6(s.angle),
    q6(s.angVel),
    n(s.mass),
    q6(s.comX),
    q6(s.comY),
    q6(s.inertia),
    q6(s.effectiveInertia),
    n(s.thrustPower),
    n(s.torquePower),
    n(s.energy),
    n(s.energyMax),
    n(s.energyRegen),
    n(s.shield),
    n(s.shieldMax),
    n(s.shieldRegen),
    n(s.dockFlash),
    s.magnetActive ? '1' : '0',
    s.braking ? '1' : '0',
    n(s.thrustX),
    n(s.thrustY),
    n(s.turning),
  ];
  for (let idx = state.scheduleCursor; idx < state.schedule.length; idx++) {
    const sc = state.schedule[idx];
    tokens.push(`sc:${sc.tick}:${sc.kind}:${q6(sc.x)},${q6(sc.y)}:${sc.drop ?? ''}`);
  }
  for (const m of s.modules) {
    tokens.push(
      `m${m.id}:${m.q},${m.r}:${m.kind}:${n(m.hp)}/${n(m.maxHp)}:${n(m.mass)}:${q6(m.localX)},${q6(m.localY)},${q6(m.worldX)},${q6(m.worldY)}:${n(m.fireCd)}:${n(m.weldTimer)}:${n(m.hitFlash)}`,
    );
  }
  for (const e of state.enemies) {
    tokens.push(
      `e${e.id}:${e.kind}:${e.dropKind ?? ''}:${n(e.radius)}:${e.score}:${q6(e.x)},${q6(e.y)},${q6(e.vx)},${q6(e.vy)},${n(e.hp)}/${n(e.maxHp)},${n(e.fireCd)},${n(e.age)},${n(e.hitFlash)}`,
    );
  }
  for (const pr of state.projectiles) {
    tokens.push(
      `p${pr.id}:${pr.owner[0]}:${n(pr.radius)}:${q6(pr.px)},${q6(pr.py)}>${q6(pr.x)},${q6(pr.y)},${q6(pr.vx)},${q6(pr.vy)},${n(pr.damage)},${n(pr.life)}`,
    );
  }
  for (const sv of state.salvage) {
    tokens.push(
      `sv${sv.id}:${sv.kind}:${q6(sv.x)},${q6(sv.y)},${q6(sv.vx)},${q6(sv.vy)},${q6(sv.angle)},${q6(sv.angVel)},${n(sv.life)},${n(sv.hp)},${n(sv.pickupCooldown)},${sv.fromDetachment ? '1' : '0'},${sv.playerOwned ? '1' : '0'}`,
    );
  }
  if (state.boss) {
    tokens.push(
      `b:${state.boss.stage}:${state.boss.entering ? '1' : '0'}:${n(state.boss.transitionT)}:${n(state.boss.age)},${n(state.boss.entryT)},${q6(state.boss.swayPhase)},${q6(state.boss.swayAmpCurrent)},${q6(state.boss.ringRot)}:${q6(state.boss.x)},${q6(state.boss.y)},${q6(state.boss.orbitTheta)},${n(state.boss.cdA)},${n(state.boss.cdB)}`,
    );
    for (const p of state.boss.parts) {
      tokens.push(
        `bp:${p.id}:${p.kind}:${p.stage}:${p.alive ? '1' : '0'}:${n(p.hp)}/${n(p.maxHp)}:${n(p.radius)}:${p.score}:${q6(p.ox)},${q6(p.oy)},${q6(p.orbitRadius)},${q6(p.orbitAngle)},${q6(p.x)},${q6(p.y)}:${n(p.hitFlash)}`,
      );
    }
  }
  return digestText(tokens.join('|'));
}

export interface AegisSnapshot {
  tick: number;
  time: number;
  seed: number;
  mode: 'playing' | 'victory' | 'defeat';
  score: number;
  hash: string;
  wave: { index: number; id: number; title: string; boss: boolean };
  ship: {
    x: number;
    y: number;
    vx: number;
    vy: number;
    angle: number;
    angVel: number;
    mass: number;
    com: { x: number; y: number };
    inertia: number;
    effectiveInertia: number;
    thrustPower: number;
    torquePower: number;
    energy: number;
    energyMax: number;
    energyRegen: number;
    shield: number;
    shieldMax: number;
    shieldRegen: number;
    magnetActive: boolean;
    braking: boolean;
    moduleCount: number;
    modules: Array<{ id: number; q: number; r: number; kind: ModuleKind; hp: number; maxHp: number; mass: number; worldX: number; worldY: number; localX: number; localY: number }>;
  };
  counts: { projectiles: number; playerBullets: number; enemyBullets: number; salvage: number; enemies: number };
  boss: null | {
    name: string;
    x: number;
    y: number;
    stage: 1 | 2 | 3;
    entering: boolean;
    entryT: number;
    transitioning: boolean;
    parts: Array<{ id: string; kind: string; stage: number; x: number; y: number; hp: number; maxHp: number; alive: boolean; vulnerable: boolean }>;
  };
  stats: AegisStats;
}

export function aegisSnapshot(state: AegisState): AegisSnapshot {
  const s = state.ship;
  const w = state.waveIndex >= 0 ? state.waves.waves[state.waveIndex] : null;
  let playerB = 0;
  for (const pr of state.projectiles) if (pr.owner === 'player') playerB++;
  const boss = state.boss;
  return {
    tick: state.tick,
    time: Number((state.tick * state.dt).toFixed(3)),
    seed: state.seed,
    mode: state.mode,
    score: state.score,
    hash: aegisStateHash(state),
    wave: { index: state.waveIndex, id: w ? w.id : 0, title: w ? w.title : 'Docking Bay', boss: Boolean(w && w.boss) },
    ship: {
      x: s.x,
      y: s.y,
      vx: s.vx,
      vy: s.vy,
      angle: s.angle,
      angVel: s.angVel,
      mass: s.mass,
      com: { x: s.comX, y: s.comY },
      inertia: s.inertia,
      effectiveInertia: s.effectiveInertia,
      thrustPower: s.thrustPower,
      torquePower: s.torquePower,
      energy: s.energy,
      energyMax: s.energyMax,
      energyRegen: s.energyRegen,
      shield: s.shield,
      shieldMax: s.shieldMax,
      shieldRegen: s.shieldRegen,
      magnetActive: s.magnetActive,
      braking: s.braking,
      moduleCount: s.modules.length,
      modules: s.modules.map((m) => ({
        id: m.id,
        q: m.q,
        r: m.r,
        kind: m.kind,
        hp: m.hp,
        maxHp: m.maxHp,
        mass: m.mass,
        worldX: m.worldX,
        worldY: m.worldY,
        localX: m.localX,
        localY: m.localY,
      })),
    },
    counts: {
      projectiles: state.projectiles.length,
      playerBullets: playerB,
      enemyBullets: state.projectiles.length - playerB,
      salvage: state.salvage.length,
      enemies: state.enemies.length,
    },
    boss: boss
      ? {
          name: boss.name,
          x: boss.x,
          y: boss.y,
          stage: boss.stage,
          entering: boss.entering,
          entryT: boss.entryT,
          transitioning: boss.transitionT > 0,
          parts: boss.parts.map((p) => ({
            id: p.id,
            kind: p.kind,
            stage: p.stage,
            x: p.x,
            y: p.y,
            hp: Math.max(0, p.hp),
            maxHp: p.maxHp,
            alive: p.alive,
            vulnerable: isCarrierPartVulnerable(boss, p),
          })),
        }
      : null,
    stats: {
      ...state.stats,
      bossStageHistory: [...state.stats.bossStageHistory],
      bossPartOrder: [...state.stats.bossPartOrder],
    },
  };
}

export function runAegisReplay(catalog: ModuleCatalog, waves: CarrierWavesConfig, seed: number, ticks: number): AegisState {
  const st = createAegisGame(catalog, waves, seed);
  for (let i = 0; i < ticks; i++) {
    stepAegis(st, aegisAutopilot(st));
  }
  return st;
}

export function spawnStressField(state: AegisState, count: number): void {
  const W = state.catalog.arena.width;
  const H = state.catalog.arena.height;
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2;
    const rx = W * 0.5 + Math.cos(a) * (160 + (i % 6) * 48);
    const ry = H * 0.42 + Math.sin(a) * (120 + (i % 5) * 32);
    fireProjectile(state, 'enemy', rx, ry, -Math.sin(a) * 55, Math.cos(a) * 55, 5, 6, i % 2 === 0 ? '#ff6b35' : '#f7a428', 25);
  }
  for (let k = 0; k < 12; k++) {
    const kinds: Array<Exclude<ModuleKind, 'core'>> = ['laser', 'thruster', 'shield', 'reactor'];
    spawnSalvage(state, kinds[k % 4], 140 + k * 90, 260 + (k % 3) * 85, (k % 2 === 0 ? 1 : -1) * 28, 16);
  }
}
