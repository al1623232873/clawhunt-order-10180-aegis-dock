# 《AegisDock 轨道模块拼装太空射击》自动化评审 Rubric（Order #10180）

本评审规范定义 **22 项二元（PASS / FAIL）验收标准**：**7 项视觉（V1–V7）+ 9 项功能（F1–F9）+ 6 项量化（Q1–Q6）**。无头仿真指标由 `verify_aegis_sim.mjs` 独立校验，全量 22 项由 `verify_aegis_ui.mjs` 综合断言并产出 `eval_report.json`（仅 `passed === 22 && failed === 0` 为通过）。

---

## Clean-Room 可复现验证命令

在仓库根目录顺序执行（4 条命令均须 `exit code 0`）：

```bash
# 1. 安装锁版本依赖并构建离线产物
cd 03_reference_solution && npm ci && npm run build && cd ..

# 2. 无头物理/刚体/BFS断离/Boss/Seed=42 确定性仿真验证（输出 sim_report.json）
node 04_rubric_and_eval/verify_aegis_sim.mjs

# 3. Playwright 22 项全量视觉/功能/定量评测（输出 eval_report.json 与 2 张 1440x900 截图）
node 04_rubric_and_eval/verify_aegis_ui.mjs --dist 03_reference_solution/dist --out 04_rubric_and_eval/eval_artifacts

# 4. 校验场景元数据、零占位符与全仓 SHA-256 指纹清单
node 04_rubric_and_eval/check_uniqueness.mjs --root .
```

---

## 一、视觉验收（7 项：V1–V7）

| ID | 验收项 | 判定阈值 |
| :---: | :--- | :--- |
| **V1** | 核心舱与六边形挂载模块视觉区分明确且战斗覆盖充足 | `nonBgRatio > 0.15`、`nonBlackRatio > 0.15`，核心舱与激光模块裁剪区 RGB 距离 `> 40` |
| **V2** | 推进喷口尾焰与多炮塔激光特效清晰可见 | 同 tick 静止 vs 推进+开火背景控制区差 `< 0.0005`、舰体射界 ROI 差 `> 0.004`、尾焰区差 `> 0.01`、高亮激光像素增量 `>= 80` 且活跃玩家激光 `>= 4` |
| **V3** | HUD 质量/质心/惯量、核心/护盾/能量与航母三阶段血条无遮挡 | 四区 HUD 面板前景密度均 `> 0.08`，Boss 三阶段舰体与全部部位均在顶中血条下方（`minTopY > 62`）无遮挡 |
| **V4** | 磁吸拼装与焊光反馈（`aegis_docking_1440.png`） | 1440×900 截图的 `nonBgRatio` 和 `nonBlackRatio` 均 `> 0.15`，磁吸开启。Q5 相邻帧间隔 1 tick，舰体 ROI 差 `>= 0.02`，新增模块各自 64×64 区域内的金色焊光像素（R > 200、G > 170、B < 110）合计净增 `>= 40` |
| **V5** | 航母 Boss 三阶段视觉区分（`aegis_carrier_boss_1440.png`） | 三阶段两两全屏差 `> 0.05`、Boss ROI（220,90 至 1060,460）差 `> 0.06`、边框 RGB L1 距离 `> 35`、7 部件轮廓边缘能量平均绝对差 `> 2.5`（各取 56×56 区域）。双机库平均能量降幅（阶段 1→2）与四炮塔平均能量降幅（阶段 2→3）均 `> 2.0` |
| **V6** | 胜利与战败结算面板完整一致 | `#layer-summary` 胜/败态均可见，`data-outcome` 正确且分数等于引擎 `score` |
| **V7** | 桌面端 1440×900 与平板端 768×1024 零溢出 | 两端 `scrollWidth <= clientWidth`、`scrollHeight <= clientHeight`，平板覆盖率 `> 0.15` |

---

## 二、功能验收（9 项：F1–F9）

| ID | 验收项 | 判定阈值 |
| :---: | :--- | :--- |
| **F1** | 零 Console/Page/HTTP 报错、完全离线纯净、内联 SVG Favicon、只读 `window.__AEGIS_STATE__` | 0 报错/外链/二进制媒体，存在内联 SVG Favicon，`__AEGIS_STATE__` getter-only 递归冻结 |
| **F2** | 四向惯性推进、刹车、鼠标扭矩瞄准与组合输入 | `W/A/S/D` 四向推进、对角归一化、反键抵消，同初速 `Shift` 刹车速度低于自然滑行的 25%。静止起转对固定 90° 目标连续 90 ticks 单调无过冲，首 tick 起角加速度受扭矩上限约束且角度符合积分，终差 `< 0.04 rad`、角速率 `< 0.1 rad/s`。双向叠按跨冷却期持续磁吸且再次齐射，松开一键另一键独立生效。短点射、鼠标与键盘及触屏隔离、死区原地点击保持锁存与 `1 px × 5` 第 3 px 解锁均通过 |
| **F3** | 多炮塔联动齐射与能量消耗 | 1 炮塔齐射 `2` 发（核心+1 炮）→ 3 炮塔齐射 `4` 发（核心+3 炮），能量扣减 |
| **F4** | 磁吸拾取（`E`）自动对接相邻空闲六边形挂点 | 模块数 `+1`、质量增加、残骸被吸收、`stats.modulesDocked +1` |
| **F5** | 一键抛弃外挂模块（`X`） | 模块数 `-1`、质量下降、生成漂浮模块、`stats.modulesJettisoned +1` |
| **F6** | 反应堆扩容能量上限与回能、侧推提升推力与扭矩 | 挂载反应堆 `energyMax +55`、`energyRegen +16`；挂载推进器 `thrustPower +1350`、`torquePower +16500` |
| **F7** | 桥接模块摧毁触发外侧孤立分支 BFS 断离 | 外侧孤立模块脱离为漂浮件，核心连通块完整保留，`stats.detachedByBfs` 精确匹配 |
| **F8** | 3 阶段航母 Boss 转阶段（发射舱 → 旋转主炮 → 过载核心 → 胜利） | 无头与浏览器均严格按 `1 → 2 → 3` 与部位顺序推进至 `victory` |
| **F9** | 暂停（`P`）冻结仿真与干净重开（`R`） | 暂停 500 ms `tick` 冻结、恢复推进、重开哈希与 `initialHash(42)` 相等 |

---

## 三、量化验收（6 项：Q1–Q6）

| ID | 验收项 | 判定阈值 |
| :---: | :--- | :--- |
| **Q1** | 质心与转动惯量 `I = Σ m_i r_i²` 解析精度 | 6 组对称/非对称构型 `M`、`CoM`、`I` 最大相对误差 `< 1e-4`，且外挂重块显著降低角加速度 |
| **Q2** | BFS 连通断离拓扑精确性 | 链式/Y 分支/冗余环路/双切断 4 种拓扑保留与脱离集合 100% 匹配独立参考 BFS |
| **Q3** | 确定性 `seed=42` 回放零偏差 | 2,400 ticks Node×2 + Browser×2 + 黄金基准得分与模块数偏差 `= 0`、哈希一致，`seed=43` 分歧 |
| **Q4** | 1440×900 航母阶段 2 压测 2.5 s，注入 130+ 实体（135 发子弹和 12 块残骸） | `injectedEntities >= 130`、`minEntities >= 100`、`samples >= 80`、`elapsedMs >= 2000`、`simTicksAdvanced >= max(100, floor(elapsedMs / 1000 × 60 × 0.85))`。`p95RafMs <= 20.0`、`p95WorkMs <= 16.7`、`maxRafMs` 和 `tailGapMs` 均 `<= 35.0`。零丢帧、零丢步，`missedRafFrames`、`droppedSimSteps`、`bufferEvictedSamples`、`droppedSamples` 均为 0 |
| **Q5** | 1440×900 对接前后两组 PNG 像素差 | `check_adj_pre_dock_1440.png` → `check_adj_post_dock_1440.png`（tick 9→10）与 `check_pre_dock_1440.png` → `aegis_docking_1440.png`（tick 0→12）全屏差均 `>= 0.06`。仅相邻帧另测以 tick 10 舰体质心为中心的 380×380 逻辑坐标 ROI，差值 `>= 0.02`。金色焊光像素增量由 V4 判定 |
| **Q6** | 局部模块碰撞盒精确命中与护盾优先吸收 | 瞄准外挂模块弹道 100% 精准扣除外挂模块 HP（核心 0 伤）；有盾时先消耗护盾值 |
