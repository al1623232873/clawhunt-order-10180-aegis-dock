# AegisDock 轨道模块拼装太空射击 (ClawHunt Order #10180)

- **Track**: B1 Visual Coding
- **Scene**: 网页游戏·太空射击
- **Difficulty**: 专家

Offline HTML5 Canvas 2D + Web Audio API modular ship-building space shooter built with Vite & TypeScript. Salvage enemy laser turrets, lateral thrusters, deflector shields, and reactor pods onto hexagonal hardpoints in real time; every docked or lost module recalculates ship mass `M`, Center of Mass `CoM`, and Moment of Inertia `I = Σ m_i r_i²`, localized module hits destroy individual parts with BFS structural detachment of disconnected branches, and a 3-stage Dreadnought Carrier Boss tests your custom rig.

## Directory Structure

- `01_prompt/` — Three progressive design specs (`v1_hex_modular_ship.md`, `v2_inertia_detachment.md`, `v3_carrier_boss_audio.md`).
- `02_inputs/` — Module archetype stats (`module_catalog.json`), deterministic Seed=42 waves & 3-stage Carrier Boss config (`carrier_waves.json`), and hexagonal hardpoint / BFS schematic (`hex_hardpoints_spec.svg`).
- `03_reference_solution/` — Pure offline Vite + TypeScript solution: decoupled 60 Hz simulation (`src/sim/aegisEngine.ts`), parallax Canvas 2D renderer (`src/render/spaceCanvas.ts`), procedural Web Audio SFX (`src/audio/synthSfx.ts`), browser shell (`src/main.ts`), pinned `package-lock.json`, inline SVG favicon, and deep-frozen read-only `window.__AEGIS_STATE__`.
- `04_rubric_and_eval/` — 22 binary PASS/FAIL criteria (`rubric.md`, `rubric.json`), headless physics/BFS/replay verifier (`verify_aegis_sim.mjs`), Playwright + `pngjs` 22-criterion UI/perf verifier (`verify_aegis_ui.mjs`), and SHA-256 uniqueness manifest (`check_uniqueness.mjs`, `manifest_fingerprint.json`).
- `LICENSES_AND_RIGHTS.md` — Originality, zero-overlap provenance, open-source BOM, and AI training/evaluation/modification rights.

## Clean-Room Verification

> **Requirements**: Node.js `>= 22.18.0` (native `.ts` type stripping used by `verify_aegis_sim.mjs`) and a local Chromium/Chrome/Edge browser (or `PLAYWRIGHT_CHROME_PATH`).

```bash
# 1. Install locked dependencies & build offline static bundle
cd 03_reference_solution && npm ci && npm run build && cd ..

# 2. Run headless physics, CoM/inertia (<1e-4), BFS detachment, 3-stage Boss & Seed=42 verifier
node 04_rubric_and_eval/verify_aegis_sim.mjs

# 3. Run full 22-criterion Playwright visual, functional & RAF P95 verifier
node 04_rubric_and_eval/verify_aegis_ui.mjs --dist 03_reference_solution/dist --out 04_rubric_and_eval/eval_artifacts

# 4. Verify taxonomy metadata, zero placeholders & full SHA-256 manifest (pass --registry <prior_registry.json> to also run cross-order dedup against prior orders)
node 04_rubric_and_eval/check_uniqueness.mjs --root . --order 10180 --track "B1 Visual Coding" --scene "网页游戏·太空射击" --difficulty "专家" --title "AegisDock 轨道模块拼装太空射击"
```
