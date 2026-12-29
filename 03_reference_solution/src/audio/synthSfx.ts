/**
 * synthSfx.ts — Procedural Web Audio synthesizer for AegisDock (zero audio assets).
 * AudioContext is lazily unlocked on the first user gesture so autoplay rules never emit console errors.
 */

export type AegisSfxKind =
  | 'shoot'
  | 'dock'
  | 'jettison'
  | 'detach'
  | 'moduleHit'
  | 'shieldHit'
  | 'enemyExplode'
  | 'partDestroy'
  | 'bossStage'
  | 'victory'
  | 'defeat'
  | 'ui';

export class SynthSfx {
  private ctx: AudioContext | null = null;
  private bus: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private lastPlayed: Record<string, number> = {};
  muted = false;

  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume().catch(() => undefined);
      return;
    }
    const AC = window.AudioContext;
    if (!AC) return;
    try {
      this.ctx = new AC();
      this.bus = this.ctx.createGain();
      this.bus.gain.value = 0.28;
      this.bus.connect(this.ctx.destination);
      const len = Math.floor(this.ctx.sampleRate * 0.5);
      this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const ch = this.noiseBuf.getChannelData(0);
      let s = 31337;
      for (let i = 0; i < len; i++) {
        s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
        ch[i] = (s / 0x7fffffff) * 2 - 1;
      }
    } catch {
      this.ctx = null;
    }
  }

  private osc(type: OscillatorType, fStart: number, fEnd: number, dur: number, gainPeak: number, delay = 0): void {
    if (!this.ctx || !this.bus) return;
    const t0 = this.ctx.currentTime + delay;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(fStart, t0);
    o.frequency.exponentialRampToValueAtTime(Math.max(24, fEnd), t0 + dur);
    g.gain.setValueAtTime(gainPeak, t0);
    g.gain.exponentialRampToValueAtTime(0.0008, t0 + dur);
    o.connect(g);
    g.connect(this.bus);
    o.start(t0);
    o.stop(t0 + dur + 0.02);
  }

  private noise(dur: number, gainPeak: number, cutoff: number): void {
    if (!this.ctx || !this.bus || !this.noiseBuf) return;
    const t0 = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const flt = this.ctx.createBiquadFilter();
    flt.type = 'bandpass';
    flt.frequency.setValueAtTime(cutoff, t0);
    flt.Q.value = 1.4;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(gainPeak, t0);
    g.gain.exponentialRampToValueAtTime(0.0008, t0 + dur);
    src.connect(flt);
    flt.connect(g);
    g.connect(this.bus);
    src.start(t0);
    src.stop(t0 + dur);
  }

  play(kind: AegisSfxKind): void {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;
    const cooldown: Record<AegisSfxKind, number> = {
      shoot: 0.06,
      dock: 0.08,
      jettison: 0.1,
      detach: 0.12,
      moduleHit: 0.08,
      shieldHit: 0.06,
      enemyExplode: 0.07,
      partDestroy: 0.15,
      bossStage: 0.3,
      victory: 0.8,
      defeat: 0.8,
      ui: 0.05,
    };
    if (now - (this.lastPlayed[kind] ?? -1) < cooldown[kind]) return;
    this.lastPlayed[kind] = now;

    switch (kind) {
      case 'shoot':
        this.osc('sawtooth', 980, 340, 0.065, 0.07);
        break;
      case 'dock':
        // Metallic magnetic latch clunk + confirmation chime
        this.osc('triangle', 160, 95, 0.07, 0.22);
        this.osc('sine', 520, 1040, 0.12, 0.16, 0.045);
        break;
      case 'jettison':
        this.noise(0.16, 0.18, 1900);
        this.osc('triangle', 420, 190, 0.14, 0.12);
        break;
      case 'detach':
        this.noise(0.28, 0.3, 1200);
        this.osc('sawtooth', 260, 75, 0.26, 0.18);
        break;
      case 'shieldHit':
        this.osc('sine', 1200, 780, 0.08, 0.12);
        break;
      case 'moduleHit':
        this.osc('square', 210, 85, 0.14, 0.16);
        break;
      case 'enemyExplode':
        this.noise(0.32, 0.28, 950);
        this.osc('triangle', 150, 42, 0.28, 0.16);
        break;
      case 'partDestroy':
        this.noise(0.5, 0.4, 1500);
        this.osc('sawtooth', 240, 38, 0.5, 0.22);
        break;
      case 'bossStage':
        this.osc('sawtooth', 140, 560, 0.65, 0.24);
        this.osc('triangle', 280, 840, 0.65, 0.15, 0.1);
        break;
      case 'victory':
        [440, 554, 659, 880].forEach((f, idx) => this.osc('triangle', f, f, 0.32, 0.18, idx * 0.13));
        break;
      case 'defeat':
        [330, 293, 247, 196].forEach((f, idx) => this.osc('sawtooth', f, f * 0.96, 0.36, 0.14, idx * 0.15));
        break;
      case 'ui':
        this.osc('sine', 660, 920, 0.06, 0.1);
        break;
      default:
        break;
    }
  }
}
