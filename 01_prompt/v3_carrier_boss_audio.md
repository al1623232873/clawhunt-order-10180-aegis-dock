# 《AegisDock 轨道模块拼装太空射击》策划规格 · 第 3 轮（三阶段航母 Boss、程序化音效与验收打磨）

> **迭代目标**：构建完整的 3 波敌舰编队与 3 阶段航空母舰 Boss「Aegis Dreadnought」、程序化 Web Audio 音效系统、确定性回放探针与高密度同屏性能保障。

---

## 1. 三波编队与三阶段航空母舰 Boss

按照 `02_inputs/carrier_waves.json` 推进 4 个战斗波次：
- **Wave 1–3（Salvage Recon / Flank Escort / Vanguard Breaker）**：依次派出侦察轻艇（`skiff`）、双联护卫艇（`corvette`）与重型补给护卫舰（`frigate`），击毁后高概率掉落 `laser / thruster / shield / reactor` 残骸供玩家边打边装。
- **Wave 4 · 3 阶段航母 Boss「Aegis Dreadnought」**（7 个独立部位，严格阶段门控）：
  1. **Stage 1 · 无人机发射舱（青绿主题 `#24d1b8`）**：左右挂舱 `bayL` / `bayR`（各 `190 HP`）周期释放高机动拦截无人机（`interceptor`）与 4 发扇形等离子齐射；旋转炮塔与核心处于装甲保护态不受伤害。双舱击破后清屏并转入 Stage 2。
  2. **Stage 2 · 旋转主炮阵列（琥珀主题 `#f7a428`）**：4 座重型炮塔（`turretNW / NE / SW / SE`，各 `150 HP`）沿 `r = 132 px` 环形轨道以 `0.72 rad/s` 持续公转瞄准齐射，中枢周期发射 14 发脉冲环弹。全部 4 门炮塔击毁后解锁 Stage 3。
  3. **Stage 3 · 过载反应堆核心（猩红主题 `#ff3b6b`）**：中央核心（`reactorCore`，`r = 44 px`，`360 HP`）解除六边形护盾，高速喷射 20 发旋转环弹与 5 发变速集束齐射；击破核心即清屏并进入 `victory` 结算画面。
  - 每击毁一座非核心 Boss 部位均向场内弹出 1 枚补给残骸模块，鼓励玩家战中抢修拼装。

## 2. 程序化 Web Audio 音效（`src/audio/synthSfx.ts`）

- 首次用户交互后延迟初始化 `AudioContext`，确保自动播放策略下 **0 控制台报错**；
- 全部音效以原生振荡器与带通白噪声实时合成：多管激光脉冲、磁吸金属卡扣落锁+确认和弦（`dock`）、抛弃泄压（`jettison`）、结构撕裂断离（`detach`）、护盾偏导（`shieldHit`）、模块受击、敌舰与 Boss 部位爆破、阶段警报与胜负旋律，支持 `M` 键静音。

## 3. 确定性回放、只读探针与性能验收

1. **URL 种子与确定性**：支持 `?seed=42`（及可选 `?autoplay=1`），在固定 `seed=42` 下多次运行 `2,400` ticks（Node 无头与浏览器双端）必须得到完全相同的分数、模块数与状态哈希（偏差 = `0`），并与 `02_inputs/carrier_waves.json` 黄金基准一致。
2. **只读探针 `window.__AEGIS_STATE__`**：通过 `Object.defineProperty` 暴露为仅 getter、`configurable: false` 且递归 `Object.freeze` 的只读快照，包含 `tick`、`seed`、`mode`、`score`、`hash`、`wave`、`ship`（含精确 `mass`、`com`、`inertia`、`effectiveInertia`、`energy/energyMax`、`shield/shieldMax`、`modules[]`）、`counts`、`boss`、`stats`、`ui`、`perf`。
3. **HUD、结算与高负载性能**：
   - HUD 四角与顶中分区展示得分、质量/质心/惯量、核心/护盾/能量、航母三阶段血条、实时键位状态灯与种子/帧率遥测，各区互不重叠；
   - 在 `1440 × 900` 分辨率、同屏存在 **100+ 活跃子弹与残骸**时，持续实测 **RAF P95 `<= 20 ms`**（CPU 单帧计算与渲染 P95 `<= 16.7 ms`）；
   - 支持暂停（`P`）冻结仿真、干净重开（`R` 复原初始哈希）、以及完整展示质量/惯量/对接/BFS 断离/Boss 进度的胜利与战败结算面板。
