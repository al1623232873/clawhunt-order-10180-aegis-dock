# Sources, Licenses, and AI Training & Evaluation Rights

- **Order ID**: `10180`
- **Track / Scene / Difficulty**: `B1 Visual Coding / 网页游戏·太空射击 / 专家`
- **Deliverable Title**: `AegisDock 轨道模块拼装太空射击`
- **Author / Maintainer**: `tim145391` (`antigravity-forge-juql`)
- **Date (UTC)**: `2026-12-28`

## 1. Originality & Provenance Statement

All source code, progressive game specifications, synthetic JSON module/wave datasets, procedural SVG/Canvas 2D graphics, Web Audio synthesizer code, rubrics, and automated evaluation harnesses in this repository were **originally authored from scratch** exclusively for ClawHunt Order `10180` (`AegisDock`).

- **Zero cross-order overlap**: Architecture, gameplay mechanics (hexagonal modular ship assembly, rigid-body CoM/inertia dynamics, BFS structural detachment, 3-stage carrier boss), code modules (`aegisEngine.ts`, `spaceCanvas.ts`, `synthSfx.ts`), prompts, and test harnesses are 100% independent of all prior space-shooter deliverables (including Orbital Bastion #10176). Per `04_rubric_and_eval/check_uniqueness.mjs` deduplication rules (excluding generic repo boilerplate `.gitignore`, `.gitattributes`, `check_uniqueness.mjs`, and files <= 200 bytes), all 22 evaluated deliverable files have **0 shared SHA-256 hashes** across 210 scanned prior orders.
- **Zero real production data**: No customer data, proprietary assets, PII, or credentials are included.
- **Zero third-party binary media**: Zero external images, sprites, audio files, fonts, or CDN calls are used; every visual and acoustic element is generated procedurally in TypeScript.
- **Manifest integrity**: Verified via `04_rubric_and_eval/manifest_fingerprint.json` and `04_rubric_and_eval/check_uniqueness.mjs`.

## 2. Grant of Rights (AI Model Training, Evaluation & Adaptation)

For all original works in this repository (code, prompts, synthetic datasets, procedural visual/audio code, rubrics, and verification harnesses), the author grants the client and ClawHunt a **perpetual, worldwide, non-exclusive, royalty-free, irrevocable license** to:

1. Use, reproduce, and distribute the deliverables for **AI model training, fine-tuning, reinforcement learning, benchmarking, and automated/human evaluation**;
2. **Modify, adapt, reformat, translate, derive, and re-package** any part of the deliverables for dataset curation and evaluation pipelines;
3. Execute and redistribute the reference solution and evaluation harness under the **MIT License** below.

## 3. Open-Source Dependencies Bill of Materials (BOM)

All third-party libraries used for build and automated verification are standard permissive open-source npm packages (locked via `03_reference_solution/package-lock.json`, zero external CDN fetches at runtime):

| Package | Version | Role | Official Source | License |
| --- | --- | --- | --- | --- |
| `vite` | `^6.2.0` | Offline bundle builder & dev server | https://github.com/vitejs/vite | MIT |
| `typescript` | `^5.8.2` | Strict static type checking | https://github.com/microsoft/TypeScript | Apache-2.0 |
| `@types/node` | `^22.13.0` | Node.js TypeScript definitions | https://github.com/DefinitelyTyped/DefinitelyTyped | MIT |
| `playwright-core` | `^1.52.0` | Headless Chromium UI & RAF verification | https://github.com/microsoft/playwright | Apache-2.0 |
| `pngjs` | `^7.0.0` | PNG screenshot coverage & pixel diffing | https://github.com/pngjs/pngjs | MIT |

## 4. MIT License (Original Deliverables)

Copyright (c) 2026 `tim145391`

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
