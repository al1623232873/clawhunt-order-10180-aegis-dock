/**
 * spaceCanvas.ts — Procedural Canvas 2D renderer for AegisDock (ClawHunt Order #10180).
 * Draws parallax starfield, beveled hexagonal ship modules, weld arcs, thruster flames,
 * deflector shield field, magnetic tractor cone, drifting salvage, 3-stage Dreadnought Carrier, and HUD.
 */
import type { AegisState, AegisEvent, ShipModule, CarrierBoss, CarrierPart } from '../sim/aegisEngine.ts';
import { listOpenHardpoints, isCarrierPartVulnerable, previewJettisonTarget } from '../sim/aegisEngine.ts';

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  size: number;
  color: string;
  ring: boolean;
}

export interface AegisHudMeta {
  fps: number;
  autopilot: boolean;
  muted: boolean;
  showGrid: boolean;
  aimCursor?: { x: number; y: number } | null;
}

type ModulePosition = (localX: number, localY: number) => [number, number];

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpAngle(a: number, b: number, t: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

function drawHexPath(ctx: CanvasRenderingContext2D, cx: number, cy: number, radius: number, angle = 0): void {
  ctx.beginPath();
  for (let i = 0; i < 6; i++) {
    const a = angle + (i * Math.PI) / 3;
    const x = cx + Math.cos(a) * radius;
    const y = cy + Math.sin(a) * radius;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

export class SpaceCanvasRenderer {
  readonly canvas: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  private readonly worldW: number;
  private readonly worldH: number;
  private dpr = 1;
  private cssW = 1;
  private cssH = 1;
  private scale = 1;
  private ox = 0;
  private oy = 0;
  private clock = 0;
  private shake = 0;
  private stageFlash = 0;
  private jettisonFlash = 0;
  private stars: Float32Array;
  private sparks: Spark[] = [];
  private fxRngState = 0x12345678;
  private rnd: () => number = Math.random;
  // Sub-frame render interpolation caches (pure visual smoothing for 60/120/144/240Hz displays; zero sim side effects)
  private hasValidPrevPose = false;
  private prevShip: { x: number; y: number; angle: number; comX: number; comY: number } | null = null;
  private prevBoss: { x: number; y: number; orbitTheta: number; entryT: number; transitionT: number } | null = null;
  private prevEnemies = new Map<number, { x: number; y: number }>();
  private prevSalvage = new Map<number, { x: number; y: number; angle: number }>();
  private renderShipX = 0;
  private renderShipY = 0;
  private renderShipAngle = 0;
  private renderAlpha = 1;

  private nextDetRnd(): number {
    let x = this.fxRngState | 0;
    if (x === 0) x = 0x9e3779b9 | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.fxRngState = x >>> 0;
    return (this.fxRngState >>> 0) / 4294967296;
  }

  constructor(canvas: HTMLCanvasElement, worldW: number, worldH: number) {
    this.canvas = canvas;
    this.worldW = worldW;
    this.worldH = worldH;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    this.ctx = ctx;

    // Deterministic parallax starfield
    this.stars = new Float32Array(210 * 4);
    let s = 20261;
    const next = (): number => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
    for (let i = 0; i < 210; i++) {
      this.stars[i * 4] = next() * worldW;
      this.stars[i * 4 + 1] = next() * worldH;
      this.stars[i * 4 + 2] = 0.6 + next() * 1.9;
      this.stars[i * 4 + 3] = 0.25 + next() * 0.85; // parallax layer factor
    }
  }

  resize(cssW: number, cssH: number, dpr: number): void {
    this.dpr = Math.min(2, Math.max(1, dpr));
    this.cssW = Math.max(1, cssW);
    this.cssH = Math.max(1, cssH);
    this.canvas.width = Math.round(this.cssW * this.dpr);
    this.canvas.height = Math.round(this.cssH * this.dpr);
    this.scale = Math.min(this.cssW / this.worldW, this.cssH / this.worldH);
    this.ox = (this.cssW - this.worldW * this.scale) / 2;
    this.oy = (this.cssH - this.worldH * this.scale) / 2;
  }

  clientToWorld(clientX: number, clientY: number): { x: number; y: number; inArena: boolean } {
    const rect = this.canvas.getBoundingClientRect();
    const lx = clientX - rect.left;
    const ly = clientY - rect.top;
    const rawX = (lx - this.ox) / Math.max(1e-6, this.scale);
    const rawY = (ly - this.oy) / Math.max(1e-6, this.scale);
    return {
      x: Math.max(0, Math.min(this.worldW, rawX)),
      y: Math.max(0, Math.min(this.worldH, rawY)),
      inArena: rawX >= 0 && rawX <= this.worldW && rawY >= 0 && rawY <= this.worldH,
    };
  }

  private detMode = false;
  private eventRngState = 0x12345678;

  private nextEventRnd(): number {
    if (!this.detMode) return Math.random();
    let x = this.eventRngState;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.eventRngState = x >>> 0 || 0x12345678;
    return this.eventRngState / 0x100000000;
  }

  setDeterministic(on: boolean, seed = 42, tick = 0): void {
    this.detMode = on;
    if (on) {
      const s = ((((seed + 1) * 2654435761) ^ ((tick + 1) * 1597334677)) >>> 0) || 0x12345678;
      this.fxRngState = s;
      this.eventRngState = s ^ 0x9e3779b9 || 0x2468ace1;
      this.rnd = () => this.nextDetRnd();
    } else {
      this.rnd = Math.random;
    }
  }

  clearFx(): void {
    this.sparks.length = 0;
    this.clock = 0;
    this.shake = 0;
    this.stageFlash = 0;
    this.jettisonFlash = 0;
    this.fxRngState = 0x12345678;
    this.eventRngState = 0x2468ace1;
    this.snapPose();
  }

  snapPose(): void {
    this.hasValidPrevPose = false;
    this.prevShip = null;
    this.prevBoss = null;
    this.prevEnemies.clear();
    this.prevSalvage.clear();
  }

  capturePrevPose(state: AegisState): void {
    this.hasValidPrevPose = true;
    const s = state.ship;
    if (this.prevShip) {
      this.prevShip.x = s.x;
      this.prevShip.y = s.y;
      this.prevShip.angle = s.angle;
      this.prevShip.comX = s.comX;
      this.prevShip.comY = s.comY;
    } else {
      this.prevShip = { x: s.x, y: s.y, angle: s.angle, comX: s.comX, comY: s.comY };
    }
    if (state.boss) {
      if (this.prevBoss) {
        this.prevBoss.x = state.boss.x;
        this.prevBoss.y = state.boss.y;
        this.prevBoss.orbitTheta = state.boss.orbitTheta;
        this.prevBoss.entryT = state.boss.entryT;
        this.prevBoss.transitionT = state.boss.transitionT;
      } else {
        this.prevBoss = {
          x: state.boss.x,
          y: state.boss.y,
          orbitTheta: state.boss.orbitTheta,
          entryT: state.boss.entryT,
          transitionT: state.boss.transitionT,
        };
      }
    } else {
      this.prevBoss = null;
    }
    if (this.prevEnemies.size > state.enemies.length + 16) this.prevEnemies.clear();
    for (const e of state.enemies) {
      const p = this.prevEnemies.get(e.id);
      if (p) { p.x = e.x; p.y = e.y; }
      else this.prevEnemies.set(e.id, { x: e.x, y: e.y });
    }
    if (this.prevSalvage.size > state.salvage.length + 16) this.prevSalvage.clear();
    for (const sv of state.salvage) {
      const p = this.prevSalvage.get(sv.id);
      if (p) { p.x = sv.x; p.y = sv.y; p.angle = sv.angle; }
      else this.prevSalvage.set(sv.id, { x: sv.x, y: sv.y, angle: sv.angle });
    }
  }

  advanceFx(dt: number): void {
    if (dt <= 0) return;
    this.clock += dt;
    this.shake = Math.max(0, this.shake - dt * 36);
    this.stageFlash = Math.max(0, this.stageFlash - dt * 1.8);
    this.jettisonFlash = Math.max(0, this.jettisonFlash - dt);
    let w = 0;
    for (let i = 0; i < this.sparks.length; i++) {
      const sp = this.sparks[i];
      sp.life -= dt;
      if (sp.life <= 0) continue;
      if (!sp.ring) {
        sp.x += sp.vx * dt;
        sp.y += sp.vy * dt;
        const damp = Math.pow(0.95, dt * 60);
        sp.vx *= damp;
        sp.vy *= damp;
      }
      this.sparks[w++] = sp;
    }
    this.sparks.length = w;
  }

  consume(events: readonly AegisEvent[]): void {
    for (const ev of events) {
      switch (ev.type) {
        case 'dock':
          this.burst(ev.x, ev.y, '#ffd93d', 26, 220, 0.55, 2.6);
          this.ring(ev.x, ev.y, '#38e8ff', 0.55, 160);
          this.shake = Math.max(this.shake, 4);
          break;
        case 'jettison':
          this.burst(ev.x, ev.y, '#9bb8ff', 14, 150, 0.4, 2.0);
          this.jettisonFlash = 0.45;
          break;
        case 'detach':
          this.burst(ev.x, ev.y, '#ff9f43', 22, 240, 0.6, 2.5);
          this.ring(ev.x, ev.y, '#ff6b35', 0.45, 95);
          this.shake = Math.max(this.shake, 7);
          break;
        case 'moduleDestroy':
          this.burst(ev.x, ev.y, '#ff5d5d', 30, 270, 0.65, 2.8);
          this.ring(ev.x, ev.y, '#ffd166', 0.5, 110);
          this.shake = Math.max(this.shake, 9);
          break;
        case 'shieldHit':
          this.burst(ev.x, ev.y, '#8d99ff', 7, 130, 0.25, 1.8);
          break;
        case 'moduleHit':
          this.burst(ev.x, ev.y, '#ff8a65', 9, 160, 0.3, 2.0);
          this.shake = Math.max(this.shake, 4);
          break;
        case 'enemyExplode':
          this.burst(ev.x, ev.y, '#ff9f1c', 26, 260, 0.65, 2.6);
          this.ring(ev.x, ev.y, '#ffe08a', 0.45, 78);
          this.shake = Math.max(this.shake, 5);
          break;
        case 'partDestroy':
          this.burst(ev.x, ev.y, '#ffd166', 54, 340, 0.95, 3.2);
          this.ring(ev.x, ev.y, '#ffffff', 0.65, 180);
          this.shake = Math.max(this.shake, 13);
          break;
        case 'bossStage':
          this.ring(ev.x, ev.y, '#ffffff', 0.9, 640);
          this.stageFlash = 0.48;
          this.shake = Math.max(this.shake, 16);
          break;
        case 'victory':
          this.burst(ev.x, ev.y, '#38e8ff', 100, 460, 1.5, 3.5);
          this.ring(ev.x, ev.y, '#ffd93d', 1.2, 900);
          this.stageFlash = 0.65;
          this.shake = 20;
          break;
        case 'defeat':
          this.burst(ev.x, ev.y, '#ff3b6b', 75, 340, 1.2, 3.0);
          this.shake = 18;
          break;
        default:
          break;
      }
    }
  }

  private burst(x: number, y: number, color: string, count: number, speed: number, life: number, size: number): void {
    for (let i = 0; i < count && this.sparks.length < 850; i++) {
      const a = this.nextEventRnd() * Math.PI * 2;
      const v = speed * (0.25 + this.nextEventRnd() * 0.75);
      this.sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life, maxLife: life, size: size * (0.6 + this.nextEventRnd() * 0.8), color, ring: false });
    }
  }

  private ring(x: number, y: number, color: string, life: number, maxRadius: number): void {
    if (this.sparks.length < 850) {
      this.sparks.push({ x, y, vx: maxRadius, vy: 0, life, maxLife: life, size: 3.5, color, ring: true });
    }
  }

  render(state: AegisState, meta: AegisHudMeta, realDt: number, interpAlpha = 1): void {
    const ctx = this.ctx;
    if (realDt > 0 && !this.detMode) {
      this.rnd = Math.random;
    } else {
      this.fxRngState = ((((state.seed + 1) * 2654435761) ^ ((state.tick + 1) * 1597334677)) >>> 0) || 0x12345678;
      this.rnd = () => this.nextDetRnd();
    }
    this.clock += realDt;
    this.jettisonFlash = Math.max(0, this.jettisonFlash - realDt);
    // A2: Unified interpolation validity guard — forces exact current pose (a=1) after snapPose() or post-gameover so lasers/stars never jump backward
    const a = this.detMode || realDt <= 0 || !this.hasValidPrevPose || state.mode !== 'playing' ? 1 : Math.max(0, Math.min(1, interpAlpha));
    this.renderAlpha = a;
    if (this.prevShip && a < 1) {
      // A2: Re-anchor previous ship pivot to current CoM so weld/jettison/BFS detachment produces zero translation or lever-arm jump
      const dComX = state.ship.comX - this.prevShip.comX;
      const dComY = state.ship.comY - this.prevShip.comY;
      let prevPivotX = this.prevShip.x;
      let prevPivotY = this.prevShip.y;
      if (dComX !== 0 || dComY !== 0) {
        const pc = Math.cos(this.prevShip.angle);
        const ps = Math.sin(this.prevShip.angle);
        prevPivotX += dComX * pc - dComY * ps;
        prevPivotY += dComX * ps + dComY * pc;
      }
      this.renderShipX = lerp(prevPivotX, state.ship.x, a);
      this.renderShipY = lerp(prevPivotY, state.ship.y, a);
      this.renderShipAngle = lerpAngle(this.prevShip.angle, state.ship.angle, a);
    } else {
      this.renderShipX = state.ship.x;
      this.renderShipY = state.ship.y;
      this.renderShipAngle = state.ship.angle;
    }

    const themeHex = state.boss
      ? state.waves.carrierBoss.themes[state.boss.stage - 1]
      : '#38e8ff';
    const [tr, tg, tb] = hexToRgb(themeHex);

    // Outer viewport backdrop
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#040812';
    ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);

    // Transform into logical 1280x800 arena
    this.shake = Math.max(0, this.shake - realDt * 36);
    const sx = (this.rnd() - 0.5) * this.shake;
    const sy = (this.rnd() - 0.5) * this.shake;
    const k = this.dpr * this.scale;
    ctx.setTransform(k, 0, 0, k, this.dpr * this.ox + sx * k, this.dpr * this.oy + sy * k);

    const W = this.worldW;
    const H = this.worldH;

    // Deep-space orbital dock background with subtle stage tint
    const bg = ctx.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, `rgb(${6 + ((tr * 0.14) | 0)},${12 + ((tg * 0.13) | 0)},${24 + ((tb * 0.13) | 0)})`);
    bg.addColorStop(0.55, `rgb(${7 + ((tr * 0.06) | 0)},${14 + ((tg * 0.07) | 0)},${28 + ((tb * 0.08) | 0)})`);
    bg.addColorStop(1, '#060c19');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.clip();

    this.drawParallaxBackdrop(state, tr, tg, tb, meta.showGrid);
    this.drawSalvage(state);
    this.drawEnemies(state);
    if (state.boss) this.drawCarrierBoss(state, state.boss, themeHex);
    this.drawMagnetField(state);
    // Use the same interpolated rigid transform for the hull, labels and muzzle.
    const c = Math.cos(this.renderShipAngle);
    const s = Math.sin(this.renderShipAngle);
    const modPos: ModulePosition = (lx, ly) => {
      const rx = lx - state.ship.comX;
      const ry = ly - state.ship.comY;
      return [this.renderShipX + rx * c - ry * s, this.renderShipY + rx * s + ry * c];
    };
    this.drawPlayerShip(state, modPos);
    this.drawProjectiles(state);
    this.drawSparks(realDt);
    if (meta.aimCursor) this.drawAimReticle(state, meta.aimCursor.x, meta.aimCursor.y, modPos);
    ctx.restore();

    // Crisp themed arena border
    ctx.strokeStyle = `rgba(${tr},${tg},${tb},0.85)`;
    ctx.lineWidth = 3;
    ctx.strokeRect(1.5, 1.5, W - 3, H - 3);

    if (this.stageFlash > 0) {
      ctx.fillStyle = `rgba(255,255,255,${Math.min(0.5, this.stageFlash)})`;
      ctx.fillRect(0, 0, W, H);
      this.stageFlash = Math.max(0, this.stageFlash - realDt * 1.8);
    }

    this.drawHud(state, meta, themeHex);
  }

  private drawParallaxBackdrop(state: AegisState, tr: number, tg: number, tb: number, showGrid: boolean): void {
    const ctx = this.ctx;
    const W = this.worldW;
    const H = this.worldH;

    // Soft orbital nebula bands
    const neb1 = ctx.createRadialGradient(W * 0.24, H * 0.28, 10, W * 0.24, H * 0.28, 380);
    neb1.addColorStop(0, `rgba(${tr},${tg},${tb},0.16)`);
    neb1.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = neb1;
    ctx.fillRect(0, 0, W, H);

    const neb2 = ctx.createRadialGradient(W * 0.78, H * 0.68, 10, W * 0.78, H * 0.68, 420);
    neb2.addColorStop(0, 'rgba(40,115,210,0.14)');
    neb2.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = neb2;
    ctx.fillRect(0, 0, W, H);

    // Subtle tactical blueprint grid with velocity parallax
    const sx = this.renderShipX;
    const sy = this.renderShipY;
    if (showGrid) {
      const step = 80;
      const offX = ((-sx * 0.15) % step + step) % step;
      const offY = ((this.clock * 14 - sy * 0.15) % step + step) % step;
      ctx.strokeStyle = `rgba(${tr},${tg},${tb},0.09)`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = offX; x < W; x += step) {
        ctx.moveTo(x, 0);
        ctx.lineTo(x, H);
      }
      for (let y = offY; y < H; y += step) {
        ctx.moveTo(0, y);
        ctx.lineTo(W, y);
      }
      ctx.stroke();
    }

    // Parallax starfield
    const t = Math.max(0, state.tick - (1 - this.renderAlpha)) * state.dt;
    for (let i = 0; i < 210; i++) {
      const layer = this.stars[i * 4 + 3];
      const x = ((this.stars[i * 4] - sx * 0.08 * layer) % W + W) % W;
      const y = ((this.stars[i * 4 + 1] + t * 28 * layer - sy * 0.06 * layer) % H + H) % H;
      const sz = this.stars[i * 4 + 2];
      ctx.fillStyle = layer > 0.75 ? 'rgba(225,245,255,0.88)' : 'rgba(145,180,230,0.52)';
      ctx.fillRect(x, y, sz, sz);
    }
  }

  private drawSalvage(state: AegisState): void {
    const ctx = this.ctx;
    const R = state.catalog.arena.hexRadius * 0.84;
    const a = this.renderAlpha;
    for (const sv of state.salvage) {
      const spec = state.catalog.modules[sv.kind];
      const pulse = 0.5 + 0.5 * Math.sin(this.clock * 6 + sv.id);
      const prev = a < 1 ? this.prevSalvage.get(sv.id) : undefined;
      const vx = prev ? lerp(prev.x, sv.x, a) : sv.x;
      const vy = prev ? lerp(prev.y, sv.y, a) : sv.y;
      const vang = prev ? lerpAngle(prev.angle, sv.angle, a) : sv.angle;
      ctx.save();
      ctx.translate(vx, vy);

      // Pulsing salvage beacon halo
      ctx.strokeStyle = spec.color;
      ctx.globalAlpha = 0.35 + pulse * 0.45;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(0, 0, R + 7 + pulse * 5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;

      ctx.rotate(vang);
      drawHexPath(ctx, 0, 0, R);
      ctx.fillStyle = '#0f1d34';
      ctx.fill();
      ctx.strokeStyle = spec.color;
      ctx.lineWidth = 2.4;
      ctx.stroke();

      // Inner glyph by module kind
      ctx.fillStyle = spec.accent;
      ctx.font = '700 11px ui-monospace, Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const glyph = sv.kind === 'laser' ? 'LSR' : sv.kind === 'thruster' ? 'THR' : sv.kind === 'shield' ? 'SHD' : 'RCT';
      ctx.fillText(glyph, 0, 1);
      ctx.restore();
    }
  }

  private drawMagnetField(state: AegisState): void {
    const ship = state.ship;
    if (!ship.magnetActive) return;
    const ctx = this.ctx;
    const range = state.catalog.physics.magnetRange;
    const pulse = (this.clock * 1.4) % 1;
    const sx = this.renderShipX;
    const sy = this.renderShipY;
    const a = this.renderAlpha;

    ctx.save();
    const grad = ctx.createRadialGradient(sx, sy, 24, sx, sy, range);
    grad.addColorStop(0, 'rgba(56,232,255,0.22)');
    grad.addColorStop(0.7, 'rgba(56,232,255,0.08)');
    grad.addColorStop(1, 'rgba(56,232,255,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(sx, sy, range, 0, Math.PI * 2);
    ctx.fill();

    // Inward-contracting tractor rings
    for (let i = 0; i < 2; i++) {
      const k = (pulse + i * 0.5) % 1;
      const rad = range * (1 - k * 0.78);
      ctx.strokeStyle = `rgba(56,232,255,${0.55 * (1 - k)})`;
      ctx.lineWidth = 2;
      ctx.setLineDash([10, 8]);
      ctx.beginPath();
      ctx.arc(sx, sy, rad, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Tractor tethers to salvage in range
    for (const sv of state.salvage) {
      const prev = a < 1 ? this.prevSalvage.get(sv.id) : undefined;
      const vx = prev ? lerp(prev.x, sv.x, a) : sv.x;
      const vy = prev ? lerp(prev.y, sv.y, a) : sv.y;
      if (Math.hypot(vx - sx, vy - sy) <= range) {
        ctx.strokeStyle = 'rgba(255,217,61,0.72)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(vx, vy);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  private drawPlayerShip(state: AegisState, modPos: ModulePosition): void {
    const ship = state.ship;
    const ctx = this.ctx;
    const R = state.catalog.arena.hexRadius;
    const sx = this.renderShipX;
    const sy = this.renderShipY;
    const sAngle = this.renderShipAngle;
    const cosA = Math.cos(sAngle);
    const sinA = Math.sin(sAngle);
    const fwdX = sinA;
    const fwdY = -cosA;

    // Docking wave flash around the ship for strong visual feedback on new attachment
    if (ship.dockFlash > 0) {
      const k = 1 - ship.dockFlash / 0.55;
      const rad = 52 + k * 210;
      const glow = ctx.createRadialGradient(sx, sy, 12, sx, sy, rad);
      glow.addColorStop(0, `rgba(255,217,61,${0.36 * (1 - k)})`);
      glow.addColorStop(0.6, `rgba(56,232,255,${0.26 * (1 - k)})`);
      glow.addColorStop(1, 'rgba(56,232,255,0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(sx, sy, rad, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = `rgba(255,217,61,${0.85 * (1 - k)})`;
      ctx.lineWidth = 3.5;
      drawHexPath(ctx, sx, sy, 58 + k * 170, sAngle);
      ctx.stroke();
    }

    // Open hardpoint ghost hexes when magnet is active or salvage is close
    const showSlots = ship.magnetActive || state.salvage.some((sv) => Math.hypot(sv.x - ship.x, sv.y - ship.y) < 260);
    if (showSlots) {
      const slots = listOpenHardpoints(state);
      ctx.save();
      ctx.strokeStyle = 'rgba(56,232,255,0.42)';
      ctx.fillStyle = 'rgba(56,232,255,0.06)';
      ctx.lineWidth = 1.4;
      ctx.setLineDash([4, 4]);
      for (const sl of slots) {
        const [wx, wy] = modPos(sl.localX, sl.localY);
        drawHexPath(ctx, wx, wy, R * 0.92, sAngle);
        ctx.fill();
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Deflector shield aura enveloping the ship
    if (ship.shield > 1) {
      let maxExtent = R * 1.4;
      for (const m of ship.modules) {
        const d = Math.hypot(m.localX - ship.comX, m.localY - ship.comY) + R;
        if (d > maxExtent) maxExtent = d;
      }
      const alpha = 0.14 + 0.24 * (ship.shield / Math.max(1, ship.shieldMax));
      ctx.save();
      ctx.strokeStyle = `rgba(123,123,255,${alpha + 0.25})`;
      ctx.fillStyle = `rgba(100,130,255,${alpha * 0.45})`;
      ctx.lineWidth = 2.2;
      drawHexPath(ctx, sx, sy, maxExtent + 8, sAngle);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Draw directional thruster plumes & tangential RCS attitude jets behind core & thruster modules
    const hasLinearThrust = ship.thrustX !== 0 || ship.thrustY !== 0;
    const thrustLen = hasLinearThrust ? Math.hypot(ship.thrustX, ship.thrustY) : 1;
    const exhaustX = hasLinearThrust ? -ship.thrustX / thrustLen : -fwdX;
    const exhaustY = hasLinearThrust ? -ship.thrustY / thrustLen : -fwdY;
    const perpX = -exhaustY;
    const perpY = exhaustX;
    const sideX = cosA;
    const sideY = sinA;
    for (const mod of ship.modules) {
      const [mwx, mwy] = modPos(mod.localX, mod.localY);
      if ((mod.kind === 'core' || mod.kind === 'thruster') && hasLinearThrust) {
        const baseLen = mod.kind === 'thruster' ? 28 : 20;
        const flameLen = baseLen + this.rnd() * 14;
        const bx = mwx + exhaustX * (R * 0.85);
        const by = mwy + exhaustY * (R * 0.85);
        ctx.fillStyle = mod.kind === 'thruster' ? 'rgba(68,255,154,0.88)' : 'rgba(56,232,255,0.85)';
        ctx.beginPath();
        ctx.moveTo(bx + perpX * 6, by + perpY * 6);
        ctx.lineTo(bx + exhaustX * flameLen, by + exhaustY * flameLen);
        ctx.lineTo(bx - perpX * 6, by - perpY * 6);
        ctx.closePath();
        ctx.fill();
      } else if ((mod.kind === 'core' || mod.kind === 'thruster') && ship.turning !== 0) {
        // C2: Tangential RCS micro-jets showing real rigid-body torque rotation
        const dir = -Math.sign(ship.turning);
        const jetLen = (mod.kind === 'thruster' ? 16 : 11) + this.rnd() * 7;
        const jx = mwx + fwdX * (R * 0.55) + sideX * dir * (R * 0.65);
        const jy = mwy + fwdY * (R * 0.55) + sideY * dir * (R * 0.65);
        ctx.fillStyle = mod.kind === 'thruster' ? 'rgba(68,255,154,0.78)' : 'rgba(56,232,255,0.75)';
        ctx.beginPath();
        ctx.moveTo(jx + fwdX * 3.5, jy + fwdY * 3.5);
        ctx.lineTo(jx + sideX * dir * jetLen, jy + sideY * dir * jetLen);
        ctx.lineTo(jx - fwdX * 3.5, jy - fwdY * 3.5);
        ctx.closePath();
        ctx.fill();
      }
      if (ship.braking && (mod.kind === 'core' || mod.kind === 'thruster')) {
        const fx = mwx + fwdX * (R * 0.9);
        const fy = mwy + fwdY * (R * 0.9);
        ctx.fillStyle = 'rgba(255,217,61,0.75)';
        ctx.beginPath();
        ctx.arc(fx, fy, 6 + this.rnd() * 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Structural weld struts connecting adjacent modules
    ctx.strokeStyle = 'rgba(130,190,235,0.55)';
    ctx.lineWidth = 4;
    for (let i = 0; i < ship.modules.length; i++) {
      for (let j = i + 1; j < ship.modules.length; j++) {
        const a = ship.modules[i];
        const b = ship.modules[j];
        const d = Math.hypot(a.localX - b.localX, a.localY - b.localY);
        if (d < R * 1.95) {
          const [ax, ay] = modPos(a.localX, a.localY);
          const [bx, by] = modPos(b.localX, b.localY);
          ctx.beginPath();
          ctx.moveTo(ax, ay);
          ctx.lineTo(bx, by);
          ctx.stroke();
        }
      }
    }

    // Draw every mounted hexagonal module with distinct silhouette
    for (const mod of ship.modules) {
      const [mwx, mwy] = modPos(mod.localX, mod.localY);
      this.drawSingleModule(state, mod, R, mwx, mwy, sAngle);
    }

    // C2: Side-effect-free jettison target & BFS cascade preview (shown when target is damaged or acts as a bridge)
    const jPrev = previewJettisonTarget(state);
    if (jPrev && (jPrev.target.hp / jPrev.target.maxHp < 0.85 || jPrev.cascadeCount > 0)) {
      const [jx, jy] = modPos(jPrev.target.localX, jPrev.target.localY);
      ctx.save();
      ctx.strokeStyle = jPrev.cascadeCount > 0 ? 'rgba(255,107,53,0.92)' : 'rgba(255,180,70,0.75)';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      drawHexPath(ctx, jx, jy, R * 1.12, sAngle);
      ctx.stroke();
      ctx.setLineDash([]);
      if (jPrev.cascadeCount > 0) {
        ctx.font = '700 10px ui-monospace, Consolas, monospace';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'bottom';
        ctx.fillStyle = 'rgba(20,8,10,0.82)';
        const label = `JETT -${jPrev.cascadeCount + 1}`;
        const [cx, cy] = modPos(0, 0);
        const outward = Math.atan2(jy - cy, jx - cx);
        const centers = ship.modules.map(m => modPos(m.localX, m.localY));
        const halfW = Math.max(28, Math.ceil(ctx.measureText(label).width / 2) + 3);
        const halfH = 7;
        // Clear the entire chain along the target direction. At a wall, try nearby
        // directions until the clamped label still clears every module.
        let x = jx, y = jy;
        for (const turn of [0, 1, -1, 2, -2, 3, -3, 4]) {
          const angle = outward + turn * Math.PI / 4;
          const ux = Math.cos(angle), uy = Math.sin(angle);
          let extent = 0;
          for (const [mx, my] of centers) {
            extent = Math.max(extent, (mx - jx) * ux + (my - jy) * uy);
          }
          const offset = extent + R + 6 + halfW * Math.abs(ux) + halfH * Math.abs(uy);
          x = Math.max(halfW, Math.min(this.worldW - halfW, jx + ux * offset));
          y = Math.max(halfH, Math.min(this.worldH - halfH, jy + uy * offset));
          if (centers.every(([mx, my]) => Math.hypot(
            Math.max(0, Math.abs(mx - x) - halfW), Math.max(0, Math.abs(my - y) - halfH),
          ) >= R + 3)) break;
        }
        ctx.fillRect(x - halfW, y - halfH, halfW * 2, halfH * 2);
        ctx.fillStyle = '#ff8c42';
        ctx.fillText(label, x, y + 6);
      }
      ctx.restore();
    }

    // Center-of-Mass crosshair reticle at ship pivot (sx, sy)
    ctx.save();
    ctx.strokeStyle = 'rgba(255,217,61,0.9)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.arc(sx, sy, 5, 0, Math.PI * 2);
    ctx.moveTo(sx - 9, sy);
    ctx.lineTo(sx + 9, sy);
    ctx.moveTo(sx, sy - 9);
    ctx.lineTo(sx, sy + 9);
    ctx.stroke();
    ctx.restore();
  }

  private drawSingleModule(state: AegisState, mod: ShipModule, R: number, wx: number, wy: number, angle: number): void {
    const ctx = this.ctx;
    const spec = state.catalog.modules[mod.kind];

    ctx.save();
    ctx.translate(wx, wy);
    ctx.rotate(angle);

    // Outer hex chassis
    drawHexPath(ctx, 0, 0, R * 0.96);
    if (mod.hitFlash > 0) {
      ctx.fillStyle = '#ffffff';
    } else if (mod.kind === 'core') {
      const g = ctx.createRadialGradient(0, -4, 2, 0, 0, R);
      g.addColorStop(0, '#5ef2ff');
      g.addColorStop(0.55, '#17668a');
      g.addColorStop(1, '#0b253a');
      ctx.fillStyle = g;
    } else {
      ctx.fillStyle = '#13223b';
    }
    ctx.fill();
    ctx.strokeStyle = mod.weldTimer > 0 ? '#ffffff' : spec.color;
    ctx.lineWidth = mod.kind === 'core' ? 3 : 2.3;
    ctx.stroke();

    // Inner role-specific hardware
    if (mod.kind === 'core') {
      // Forward prow & cockpit dome
      ctx.fillStyle = '#d9fbff';
      ctx.beginPath();
      ctx.moveTo(0, -R * 0.85);
      ctx.lineTo(7, 2);
      ctx.lineTo(0, 6);
      ctx.lineTo(-7, 2);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#38e8ff';
      ctx.fillRect(-2.5, -R * 1.15, 5, 8);
    } else if (mod.kind === 'laser') {
      // Twin forward laser rail barrels
      ctx.fillStyle = '#ff6b35';
      ctx.fillRect(-7, -R * 1.18, 4, 15);
      ctx.fillRect(3, -R * 1.18, 4, 15);
      ctx.fillStyle = '#ffd166';
      ctx.beginPath();
      ctx.arc(0, 2, 6, 0, Math.PI * 2);
      ctx.fill();
    } else if (mod.kind === 'thruster') {
      // Vector thrust nozzle + chevron
      ctx.fillStyle = '#44ff9a';
      ctx.beginPath();
      ctx.moveTo(0, -8);
      ctx.lineTo(8, 5);
      ctx.lineTo(-8, 5);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#1f5c43';
      ctx.fillRect(-8, 6, 16, 7);
    } else if (mod.kind === 'shield') {
      // Concentric deflector emitter coil
      ctx.strokeStyle = '#9aa0ff';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(0, 0, 9, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = '#d5d8ff';
      ctx.beginPath();
      ctx.arc(0, 0, 4, 0, Math.PI * 2);
      ctx.fill();
    } else if (mod.kind === 'reactor') {
      // Triple golden fission cells
      const glow = 0.7 + 0.3 * Math.sin(this.clock * 7 + mod.id);
      ctx.fillStyle = `rgba(255,217,61,${glow})`;
      for (let i = 0; i < 3; i++) {
        const a = (i * Math.PI * 2) / 3 - Math.PI / 2;
        ctx.beginPath();
        ctx.arc(Math.cos(a) * 6.5, Math.sin(a) * 6.5, 4.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Welding glow ring on newly docked modules
    if (mod.weldTimer > 0) {
      ctx.strokeStyle = '#ffd93d';
      ctx.lineWidth = 3;
      drawHexPath(ctx, 0, 0, R * 1.15);
      ctx.stroke();
    }

    // Local damage bar if module took damage
    if (mod.hp < mod.maxHp) {
      const w = R * 1.3;
      ctx.rotate(-angle);
      ctx.fillStyle = 'rgba(0,0,0,0.65)';
      ctx.fillRect(-w / 2, R + 3, w, 4);
      ctx.fillStyle = mod.hp / mod.maxHp > 0.4 ? '#44ff9a' : '#ff4d6d';
      ctx.fillRect(-w / 2, R + 3, (w * Math.max(0, mod.hp)) / mod.maxHp, 4);
    }

    ctx.restore();
  }

  private drawEnemies(state: AegisState): void {
    const ctx = this.ctx;
    const a = this.renderAlpha;
    for (const e of state.enemies) {
      const prev = a < 1 ? this.prevEnemies.get(e.id) : undefined;
      const ex = prev ? lerp(prev.x, e.x, a) : e.x;
      const ey = prev ? lerp(prev.y, e.y, a) : e.y;
      ctx.save();
      ctx.translate(ex, ey);
      ctx.fillStyle = e.hitFlash > 0 ? '#ffffff' : '#181a30';
      ctx.strokeStyle = e.color;
      ctx.lineWidth = 2.4;

      if (e.kind === 'interceptor') {
        ctx.beginPath();
        ctx.moveTo(0, e.radius);
        ctx.lineTo(e.radius * 0.9, -e.radius * 0.6);
        ctx.lineTo(0, -e.radius * 0.2);
        ctx.lineTo(-e.radius * 0.9, -e.radius * 0.6);
        ctx.closePath();
      } else if (e.kind === 'skiff') {
        drawHexPath(ctx, 0, 0, e.radius, Math.PI / 6);
      } else if (e.kind === 'corvette') {
        ctx.beginPath();
        ctx.moveTo(0, e.radius * 1.1);
        ctx.lineTo(e.radius * 1.15, 0);
        ctx.lineTo(e.radius * 0.65, -e.radius * 0.9);
        ctx.lineTo(-e.radius * 0.65, -e.radius * 0.9);
        ctx.lineTo(-e.radius * 1.15, 0);
        ctx.closePath();
      } else {
        // Heavy frigate with dual cargo pods
        drawHexPath(ctx, 0, 0, e.radius, 0);
      }
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = e.color;
      ctx.beginPath();
      ctx.arc(0, 0, e.radius * 0.28, 0, Math.PI * 2);
      ctx.fill();

      if (e.hp < e.maxHp) {
        ctx.fillStyle = 'rgba(255,255,255,0.18)';
        ctx.fillRect(-e.radius, -e.radius - 9, e.radius * 2, 3.5);
        ctx.fillStyle = e.color;
        ctx.fillRect(-e.radius, -e.radius - 9, (e.radius * 2 * Math.max(0, e.hp)) / e.maxHp, 3.5);
      }
      ctx.restore();
    }
  }

  private drawCarrierBoss(state: AegisState, boss: CarrierBoss, themeHex: string): void {
    const ctx = this.ctx;
    const [tr, tg, tb] = hexToRgb(themeHex);
    const a = this.renderAlpha;
    const entryT = this.prevBoss && a < 1 ? lerp(this.prevBoss.entryT, boss.entryT, a) : boss.entryT;
    // B2: Avoid reverse-shrinking shockwave on the first tick of a stage transition (0 -> transitionSeconds)
    const prevTransT =
      this.prevBoss && this.prevBoss.transitionT > 0 ? this.prevBoss.transitionT : state.waves.carrierBoss.transitionSeconds;
    const transitionT = this.prevBoss && a < 1 && boss.transitionT > 0 ? lerp(prevTransT, boss.transitionT, a) : boss.transitionT;
    const orbitTheta = this.prevBoss && a < 1 ? lerp(this.prevBoss.orbitTheta, boss.orbitTheta, a) : boss.orbitTheta;
    const entryRatio = boss.entering ? Math.min(1, entryT / Math.max(0.01, state.waves.carrierBoss.entrySeconds)) : 1;
    const entryEase = 1 - Math.pow(1 - entryRatio, 3);

    // Dreadnought main armored flight-deck silhouette (warps in at anchor without clipping top HUD)
    const bx = this.prevBoss && a < 1 ? lerp(this.prevBoss.x, boss.x, a) : boss.x;
    const by = this.prevBoss && a < 1 ? lerp(this.prevBoss.y, boss.y, a) : boss.y;
    ctx.save();
    ctx.globalAlpha = boss.entering ? 0.25 + 0.75 * entryEase : 1;
    ctx.translate(bx, by);
    if (boss.entering) {
      const warpScale = 0.65 + 0.35 * entryEase;
      ctx.scale(warpScale, warpScale);
      ctx.strokeStyle = `rgba(${tr},${tg},${tb},${0.75 * (1 - entryEase) + 0.15})`;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, 145 * (1 - entryEase * 0.2), 0, Math.PI * 2);
      ctx.stroke();
    }
    const hullGrad = ctx.createLinearGradient(0, -82, 0, 76);
    hullGrad.addColorStop(0, '#2a3752');
    hullGrad.addColorStop(1, '#101829');
    ctx.fillStyle = hullGrad;
    ctx.strokeStyle = `rgba(${tr},${tg},${tb},0.9)`;
    ctx.lineWidth = 2.8;
    ctx.beginPath();
    ctx.moveTo(0, -76);
    ctx.lineTo(130, -54);
    ctx.lineTo(222, -10);
    ctx.lineTo(212, 48);
    ctx.lineTo(116, 62);
    ctx.lineTo(58, 76);
    ctx.lineTo(-58, 76);
    ctx.lineTo(-116, 62);
    ctx.lineTo(-212, 48);
    ctx.lineTo(-222, -10);
    ctx.lineTo(-130, -54);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Rotating turret rail ring (prominent in Stage 2/3)
    ctx.strokeStyle = boss.stage >= 2 ? `rgba(${tr},${tg},${tb},0.65)` : 'rgba(120,150,200,0.22)';
    ctx.lineWidth = boss.stage === 2 ? 4 : 2;
    ctx.setLineDash(boss.stage === 2 ? [16, 8] : [6, 10]);
    ctx.beginPath();
    ctx.arc(0, 0, 132, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Draw all 7 parts inside the same warp-in alpha & scale transform (A3: smooth interpolated orbitTheta & barrel aim)
    for (const part of boss.parts) {
      if (part.kind === 'bay') this.drawCarrierPart(boss, part, bx, by, orbitTheta, tr, tg, tb);
    }
    for (const part of boss.parts) {
      if (part.kind === 'turret') this.drawCarrierPart(boss, part, bx, by, orbitTheta, tr, tg, tb);
    }
    for (const part of boss.parts) {
      if (part.kind === 'core') this.drawCarrierPart(boss, part, bx, by, orbitTheta, tr, tg, tb);
    }
    ctx.restore();

    if (transitionT > 0) {
      const k = 1 - transitionT / Math.max(0.01, state.waves.carrierBoss.transitionSeconds);
      ctx.strokeStyle = `rgba(255,255,255,${0.85 * (1 - k)})`;
      ctx.lineWidth = 5 * (1 - k) + 1.5;
      ctx.beginPath();
      ctx.arc(bx, by, 64 + k * 420, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  private drawCarrierPart(
    boss: CarrierBoss,
    part: CarrierPart,
    bx: number,
    by: number,
    orbitTheta: number,
    tr: number,
    tg: number,
    tb: number,
  ): void {
    const ctx = this.ctx;
    const vul = isCarrierPartVulnerable(boss, part);
    const localX = part.kind === 'turret' ? Math.cos(part.orbitAngle + orbitTheta) * part.orbitRadius : part.ox;
    const localY = part.kind === 'turret' ? Math.sin(part.orbitAngle + orbitTheta) * part.orbitRadius : part.oy;
    const worldX = bx + localX;
    const worldY = by + localY;

    ctx.save();
    ctx.translate(localX, localY);

    if (!part.alive) {
      ctx.fillStyle = 'rgba(22,18,24,0.88)';
      ctx.strokeStyle = 'rgba(255,120,60,0.5)';
      ctx.lineWidth = 2;
      ctx.setLineDash([5, 5]);
      ctx.beginPath();
      ctx.arc(0, 0, part.radius * 0.85, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
      return;
    }

    if (part.kind === 'bay') {
      ctx.fillStyle = part.hitFlash > 0 ? '#ffffff' : '#152e3a';
      ctx.strokeStyle = vul ? `rgb(${tr},${tg},${tb})` : 'rgba(130,155,190,0.5)';
      ctx.lineWidth = vul ? 3.2 : 2;
      ctx.fillRect(-part.radius, -part.radius * 0.75, part.radius * 2, part.radius * 1.5);
      ctx.strokeRect(-part.radius, -part.radius * 0.75, part.radius * 2, part.radius * 1.5);
      // Launch deck chevron lights
      ctx.fillStyle = '#24d1b8';
      ctx.fillRect(-part.radius * 0.65, -4, part.radius * 1.3, 8);
    } else if (part.kind === 'turret') {
      const aim = Math.atan2(this.renderShipY - worldY, this.renderShipX - worldX);
      ctx.save();
      ctx.rotate(aim);
      ctx.fillStyle = '#6c7c9e';
      ctx.fillRect(0, -6, part.radius + 14, 12);
      ctx.restore();

      ctx.fillStyle = part.hitFlash > 0 ? '#ffffff' : '#292218';
      ctx.strokeStyle = vul ? `rgb(${tr},${tg},${tb})` : 'rgba(130,155,190,0.45)';
      ctx.lineWidth = vul ? 3 : 2;
      drawHexPath(ctx, 0, 0, part.radius);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = vul ? '#f7a428' : '#7b8aa8';
      ctx.beginPath();
      ctx.arc(0, 0, part.radius * 0.36, 0, Math.PI * 2);
      ctx.fill();
    } else {
      const pulse = 0.5 + 0.5 * Math.sin(this.clock * (boss.stage === 3 ? 10 : 3.5));
      const g = ctx.createRadialGradient(0, 0, 4, 0, 0, part.radius);
      g.addColorStop(0, '#ffffff');
      g.addColorStop(0.4, `rgb(${tr},${tg},${tb})`);
      g.addColorStop(1, `rgb(${(tr * 0.3) | 0},${(tg * 0.3) | 0},${(tb * 0.3) | 0})`);
      ctx.fillStyle = part.hitFlash > 0 ? '#ffffff' : g;
      ctx.beginPath();
      ctx.arc(0, 0, part.radius * (0.94 + pulse * 0.08), 0, Math.PI * 2);
      ctx.fill();

      if (!vul) {
        ctx.strokeStyle = 'rgba(140,190,255,0.6)';
        ctx.lineWidth = 3;
        drawHexPath(ctx, 0, 0, part.radius + 14, this.clock * 0.5);
        ctx.stroke();
      } else {
        ctx.strokeStyle = `rgba(255,255,255,${0.45 + pulse * 0.5})`;
        ctx.lineWidth = 3.2;
        ctx.beginPath();
        ctx.arc(0, 0, part.radius + 7 + pulse * 6, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // Mini part HP bar
    const bw = 54;
    ctx.fillStyle = 'rgba(0,0,0,0.55)';
    ctx.fillRect(-bw / 2, part.radius + 8, bw, 4.5);
    ctx.fillStyle = `rgb(${tr},${tg},${tb})`;
    ctx.fillRect(-bw / 2, part.radius + 8, (bw * Math.max(0, part.hp)) / part.maxHp, 4.5);
    ctx.restore();
  }

  private drawProjectiles(state: AegisState): void {
    const ctx = this.ctx;
    const a = this.renderAlpha;
    ctx.lineCap = 'round';
    for (const pr of state.projectiles) {
      const px = a < 1 ? lerp(pr.px, pr.x, a) : pr.x;
      const py = a < 1 ? lerp(pr.py, pr.y, a) : pr.y;
      if (pr.owner === 'player') {
        ctx.strokeStyle = pr.color;
        ctx.lineWidth = 3.8;
        ctx.beginPath();
        ctx.moveTo(px - pr.vx * 0.024, py - pr.vy * 0.024);
        ctx.lineTo(px, py);
        ctx.stroke();
      } else {
        ctx.fillStyle = pr.color;
        ctx.beginPath();
        ctx.arc(px, py, pr.radius + 1.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.arc(px, py, pr.radius * 0.45, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.lineCap = 'butt';
  }

  private drawSparks(dt: number): void {
    const ctx = this.ctx;
    let w = 0;
    for (let i = 0; i < this.sparks.length; i++) {
      const sp = this.sparks[i];
      sp.life -= dt;
      if (sp.life <= 0) continue;
      const a = sp.life / sp.maxLife;
      ctx.globalAlpha = Math.min(1, a * 1.25);
      if (sp.ring) {
        ctx.strokeStyle = sp.color;
        ctx.lineWidth = sp.size * a + 0.6;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, sp.vx * (1 - a) + 8, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        sp.x += sp.vx * dt;
        sp.y += sp.vy * dt;
        const damp = Math.pow(0.95, dt * 60);
        sp.vx *= damp;
        sp.vy *= damp;
        ctx.fillStyle = sp.color;
        ctx.fillRect(sp.x - sp.size / 2, sp.y - sp.size / 2, sp.size, sp.size);
      }
      this.sparks[w++] = sp;
    }
    this.sparks.length = w;
    ctx.globalAlpha = 1;
  }

  private drawAimReticle(state: AegisState, ax: number, ay: number, modPos: ModulePosition): void {
    const ctx = this.ctx;
    const ship = state.ship;
    const R = state.catalog.arena.hexRadius;
    const sx = this.renderShipX;
    const sy = this.renderShipY;
    const fwdX = Math.sin(this.renderShipAngle);
    const fwdY = -Math.cos(this.renderShipAngle);
    const dx = ax - sx;
    const dy = ay - sy;
    const dist = Math.hypot(dx, dy);

    // Lock feedback measures nose alignment only, independent of projectile drift.
    const targetAngle = dist > 1 ? Math.atan2(dx, -dy) : this.renderShipAngle;
    let err = targetAngle - this.renderShipAngle;
    while (err > Math.PI) err -= Math.PI * 2;
    while (err < -Math.PI) err += Math.PI * 2;
    const absErr = Math.abs(err);
    const locked = absErr <= 0.05;

    ctx.save();
    const [coreX, coreY] = modPos(0, 0);
    const muzzleX = coreX + fwdX * R * 0.85;
    const muzzleY = coreY + fwdY * R * 0.85;
    const coreSpeed = state.catalog.modules.core.bulletSpeed;
    const bvx = fwdX * coreSpeed + ship.vx * 0.2;
    const bvy = fwdY * coreSpeed + ship.vy * 0.2;
    const bvLen = Math.hypot(bvx, bvy) || 1;
    const bux = bvx / bvLen;
    const buy = bvy / bvLen;
    let hullClearR = R * 1.65;
    let exit = 0;
    for (const m of ship.modules) {
      hullClearR = Math.max(hullClearR, Math.hypot(m.localX - ship.comX, m.localY - ship.comY) + R + 8);
      const [mx, my] = modPos(m.localX, m.localY);
      const rx = mx - muzzleX, ry = my - muzzleY;
      const along = rx * bux + ry * buy;
      const across = rx * buy - ry * bux;
      // Farthest forward ray/circle exit, including modules separated by a gap.
      const chordSq = R * R - across * across;
      if (chordSq >= 0) exit = Math.max(exit, along + Math.sqrt(chordSq));
    }
    const muzzleStart = exit + 6;
    const tracerLen = Math.min(175, Math.max(85, dist - muzzleStart));
    ctx.strokeStyle = 'rgba(191,223,255,0.34)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(muzzleX + bux * muzzleStart, muzzleY + buy * muzzleStart);
    ctx.lineTo(muzzleX + bux * (muzzleStart + tracerLen), muzzleY + buy * (muzzleStart + tracerLen));
    ctx.stroke();

    if (dist > hullClearR + 20) {
      const ux = dx / dist;
      const uy = dy / dist;
      ctx.strokeStyle = locked ? 'rgba(56,232,255,0.22)' : 'rgba(255,217,61,0.2)';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([6, 8]);
      ctx.beginPath();
      ctx.moveTo(sx + ux * hullClearR, sy + uy * hullClearR);
      ctx.lineTo(ax - ux * 16, ay - uy * 16);
      ctx.stroke();
      ctx.setLineDash([]);

      if (!locked) {
        const arcSpan = Math.min(Math.PI, absErr);
        const mid = -Math.PI / 2 + targetAngle;
        ctx.strokeStyle = 'rgba(255,217,61,0.9)';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(ax, ay, 16, mid - arcSpan * 0.5, mid + arcSpan * 0.5);
        ctx.stroke();
      }
    }
    ctx.strokeStyle = locked ? 'rgba(68,255,154,0.9)' : 'rgba(255,217,61,0.88)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(ax, ay, 11, 0, Math.PI * 2);
    ctx.moveTo(ax - 16, ay);
    ctx.lineTo(ax - 6, ay);
    ctx.moveTo(ax + 6, ay);
    ctx.lineTo(ax + 16, ay);
    ctx.moveTo(ax, ay - 16);
    ctx.lineTo(ax, ay - 6);
    ctx.moveTo(ax, ay + 6);
    ctx.lineTo(ax, ay + 16);
    ctx.stroke();
    ctx.fillStyle = locked ? '#38e8ff' : '#ffd93d';
    ctx.beginPath();
    ctx.arc(ax, ay, 2.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  private drawHud(state: AegisState, meta: AegisHudMeta, themeHex: string): void {
    const ctx = this.ctx;
    const W = this.worldW;
    const H = this.worldH;
    const ship = state.ship;
    const [tr, tg, tb] = hexToRgb(themeHex);

    const panel = (x: number, y: number, w: number, h: number): void => {
      ctx.fillStyle = 'rgba(5,10,20,0.72)';
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = `rgba(${tr},${tg},${tb},0.55)`;
      ctx.lineWidth = 1.2;
      ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    };

    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';

    // Top-Left: Score + Mass / CoM / Inertia Telemetry
    panel(16, 14, 318, 74);
    ctx.fillStyle = '#8cb4d9';
    ctx.font = '600 11px ui-monospace, Consolas, monospace';
    ctx.fillText('SCORE', 26, 22);
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 22px ui-monospace, Consolas, monospace';
    ctx.fillText(String(state.score).padStart(7, '0'), 26, 36);
    ctx.fillStyle = '#38e8ff';
    ctx.font = '700 12px ui-monospace, Consolas, monospace';
    ctx.fillText(`MODS ${ship.modules.length}`, 152, 22);
    ctx.fillStyle = '#ffd93d';
    ctx.font = '600 11px ui-monospace, Consolas, monospace';
    ctx.fillText(`M=${ship.mass.toFixed(1)}t  I=${Math.round(ship.inertia)}`, 152, 42);
    ctx.fillStyle = '#9db7d8';
    ctx.fillText(`CoM (${ship.comX.toFixed(1)}, ${ship.comY.toFixed(1)})`, 26, 66);

    // Top-Center: Wave or 3-Stage Carrier Boss HP Bar
    const boss = state.boss;
    if (boss) {
      panel(W / 2 - 224, 14, 448, 48);
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 13px ui-monospace, Consolas, monospace';
      ctx.fillText(`${boss.name.toUpperCase()} · STAGE ${boss.stage}/3`, W / 2 - 212, 21);
      let bx = W / 2 - 212;
      for (let st = 1; st <= 3; st++) {
        const ps = boss.parts.filter((p) => p.stage === st);
        const hp = ps.reduce((acc, p) => acc + Math.max(0, p.hp), 0);
        const max = ps.reduce((acc, p) => acc + p.maxHp, 0);
        ctx.fillStyle = 'rgba(255,255,255,0.14)';
        ctx.fillRect(bx, 42, 136, 10);
        ctx.fillStyle = state.waves.carrierBoss.themes[st - 1];
        ctx.fillRect(bx, 42, (136 * hp) / Math.max(1, max), 10);
        bx += 144;
      }
    } else {
      const wave = state.waveIndex >= 0 ? state.waves.waves[state.waveIndex] : null;
      panel(W / 2 - 170, 14, 340, 34);
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 13px ui-monospace, Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(wave ? `WAVE ${wave.id} · ${wave.title.toUpperCase()}` : 'ORBITAL DOCK LAUNCH', W / 2, 24);
      ctx.textAlign = 'left';
    }

    // Top-Right: Core Hull, Deflector Shield, Reactor Energy Bars
    panel(W - 310, 14, 294, 74);
    const core = ship.modules.find((m) => m.kind === 'core');
    const coreHp = core ? Math.max(0, core.hp) : 0;
    const coreMax = core ? core.maxHp : 120;
    const bar = (label: string, y: number, val: number, max: number, color: string): void => {
      ctx.fillStyle = '#8cb4d9';
      ctx.font = '600 11px ui-monospace, Consolas, monospace';
      ctx.fillText(label, W - 298, y);
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      ctx.fillRect(W - 220, y + 1, 152, 10);
      ctx.fillStyle = color;
      ctx.fillRect(W - 220, y + 1, (152 * Math.max(0, val)) / Math.max(1, max), 10);
      ctx.fillStyle = '#d9ecff';
      ctx.fillText(`${Math.round(val)}/${Math.round(max)}`, W - 62, y);
    };
    bar('CORE', 22, coreHp, coreMax, '#44ff9a');
    bar('SHIELD', 44, ship.shield, Math.max(1, ship.shieldMax), '#7b7bff');
    bar('ENERGY', 66, ship.energy, ship.energyMax, '#ffd93d');

    // Bottom-Left: Live Action Status Strip
    panel(16, H - 56, 356, 40);
    const chip = (x: number, w: number, text: string, active: boolean, col: string): void => {
      ctx.fillStyle = active ? col : 'rgba(255,255,255,0.08)';
      ctx.fillRect(x, H - 47, w, 22);
      ctx.fillStyle = active ? '#050a14' : '#8cb4d9';
      ctx.font = '700 11px ui-monospace, Consolas, monospace';
      ctx.fillText(text, x + 7, H - 41);
    };
    chip(24, 86, 'MAG [E/RB]', ship.magnetActive, '#38e8ff');
    chip(115, 74, 'BRK [SH]', ship.braking, '#ffd93d');
    chip(194, 70, 'JETT [X]', this.jettisonFlash > 0 || (ship.prevMask & 128) !== 0, '#ff6b35');
    chip(269, 95, 'FIRE [LB/SP]', (ship.prevMask & 32) !== 0, '#ff9f43');

    // Bottom-Right: Seed / Tick / FPS / Entity Telemetry
    panel(W - 332, H - 56, 316, 40);
    ctx.fillStyle = '#8cb4d9';
    ctx.font = '600 11px ui-monospace, Consolas, monospace';
    ctx.fillText(
      `SEED ${state.seed}  TICK ${state.tick}  ${meta.fps.toFixed(0)} FPS${meta.muted ? '  MUTED' : ''}`,
      W - 322,
      H - 49,
    );
    const spd = Math.hypot(ship.vx, ship.vy);
    ctx.fillText(
      `PROJ ${state.projectiles.length}  SALV ${state.salvage.length}  SPD ${spd.toFixed(0)}${meta.autopilot ? '  AUTO' : ''}`,
      W - 322,
      H - 32,
    );
  }
}
