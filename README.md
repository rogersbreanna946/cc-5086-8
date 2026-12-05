# 传动比编辑项目 · 五挡齿轮组 + 赛道试车台

一个带**独立图形入口**的五挡传动比编辑工作台：打开 `index.html` 就是「五挡齿轮组编辑」场景；
切换到「赛道试车台」后可以拖动齿比节点、按可复现输入试跑，用**转速—车速交点**核对当前齿比，
用整段加速轨迹、换挡记录和计时分段做验收，并通过倒查审计区分**参数局部变化**与**整车重置**。
第三个视图「🔀 旧档迁移」把**百分比滑块旧档（schema v1）**经内置版本转换器迁成
**物理传动比档（schema v2）**，支持「出厂齿比复原」与「速度曲线反推」两种来源、
极限转速单位误换识别、换径轮胎基准还原，并用同一条固定油门赛道裁决转换是否接受。

纯原生 HTML/CSS/ES Module + Canvas/SVG，零运行时依赖；浏览器与 Node 验证共用同一份引擎
（`js/engine.js`）和同一份转换器（`js/converter.js`），画面看到的数字就是核对脚本算出来的数字。

---

## 1. 如何启动赛道试车台并打开这个场景

### 方式 A：启动脚本（推荐）

```bash
cd /workspace
./start.sh            # Linux / macOS：启动静态服务并尝试打开浏览器
# 自定义端口： PORT=8200 ./start.sh   或   ./start.sh 8200
```

Windows 直接双击 `start.bat`（或在仓库目录执行 `start.bat`）。

脚本默认在 `http://127.0.0.1:8123` 起服务（优先 `python3 -m http.server`，无 Python 时用
`node tools/serve.mjs`），启动后浏览器打开：

| 场景 | 地址 |
| --- | --- |
| **独立图形入口 · 五挡齿轮组编辑（默认）** | <http://localhost:8123/index.html#gearbox> |
| **赛道试车台** | <http://localhost:8123/index.html#bench> |
| **旧档迁移（v1 滑块 → v2 物理齿比）** | <http://localhost:8123/index.html#migration> |
| 赛道试车台独立入口页（自动跳转） | <http://localhost:8123/bench.html> |

也可以手动启动：

```bash
python3 -m http.server 8123      # 在 /workspace 下执行
# 或
npm start                         # 等价于 node tools/serve.mjs --port 8123 --open
```

> 请通过 HTTP 服务打开页面（ES Module 与 `fetch` 调校文件在 `file://` 下会被浏览器拦截）。
> 即使直接双击 `index.html`，页面也会用内置兜底数据运行，并在顶部提示改用服务方式。

页面内右上角「📖 启动与场景指南」按钮随时可以再次查看上述步骤与操作路径。

### 操作路径（与 `reports/operation-map.svg` 操作图一致）

1. **入口**：`start.sh` → 打开即五挡齿轮组（五个齿轮节点 + 五挡滑块）。
2. **移动齿比节点**：拖滑块，或直接拖「转速—车速交点图」上 4200 rpm 锚点处的 G1–G5 节点；
   实际齿比在调校文件注明的区间内按百分比映射。
3. **手算一挡极速**：用轮径 D、末级传动 i₀、断油转速 n，按
   `v₁ = n·π·D / (60·i₁·i₀)` 计算，金色星标自动落在试车轨迹的一挡换挡点。
4. **赛道试车台试跑**：选择「① 基准试跑 / ② 只换末挡 / ③ 末挡提前触顶」，或自定义后点「▶ 试跑」；
   支持 **暂停 / 继续 / 重试 / 单步** 与 1×/2×/4× 播放速度（仿真步长固定 1/120 s，与播放速度无关）。
5. **交点核对与倒查**：实时交点必须落在当前挡齿比线上；完成后自动出残差、换挡记录、各挡分段，
   以及相对文件基线的逐挡倒查。
6. **整段轨迹验收**：查看验收清单与操作图上的「当次结果」图钉位置。

键盘快捷键：`Space` 暂停/继续（或开始试跑），`R` 重试；输入框聚焦时不触发。

---

## 2. 需求与实现对照

| 需求 | 实现位置 |
| --- | --- |
| 独立图形入口，打开五挡齿轮组就能开始 | `index.html#gearbox`（默认视图）、`start.sh`、`bench.html` |
| 改一挡齿比改变换挡落点；极速 vs 扭矩带取舍；整段轨迹验收 | 齿轮组页「取舍判读」实时面板；试车台轨迹图、验收清单；`tools/verify.mjs` 的 g1 长/短齿场景 |
| 只换末挡，倒查此前各挡换挡记录与计时分段，区分局部变化与整车重置 | 场景② + `engine.auditRuns` + 试车台「倒查审计」卡；「♲ 整车重置」按钮恢复文件并重建全部记录 |
| 试车台移动齿比节点后试跑，转速/车速交点反映实际变化 | `js/charts.js` `RpmSpeedChart` 可拖拽节点；`js/app.js` 播放循环；交点图与 HUD 实时联动 |
| 引擎工作区与挡位范围共同决定加速；记录转速触顶的路线位置 | `TorqueChart` 扭矩曲线/扭矩带；`redlineEvents`；路线条与轨迹图三角/红旗标记；事件列表 |
| 另测「末挡提前到达转速上限」 | 场景③（五挡滑块 100%，齿比 1.05）；验收项 `fifth-early-cut`；报告记录 `x=1471.9 m`（1800 m 赛道，剩 328 m） |
| 预期「轮速和引擎转速满足当前齿比」 | 每步按公式重算转速；`checkIntersectionInvariant` + `verify.mjs` 独立复算，最大残差 ≈ 0.005 rpm |
| 取轮径、末级传动、断油转速手算一挡极速并在轨迹标点 | `handCalcGearTopSpeed()`；齿轮组页公式卡；轨迹图金星（默认 60.20 km/h，与一挡换挡点偏差 0.001%） |
| 游戏逻辑推进五挡，展示本轮交点；编辑可暂停和重试 | `createRun/stepRun` 状态机（行驶→升挡间隙→下一挡）；播放控制条 |
| 五挡齿轮组有可复现输入核对交点 | `data/run-input.json`（种子 20261203、固定步长、全油门关键帧）；重复试跑逐点一致；`verify.mjs` 校验 |
| 写明启动方式 + 一幅操作图标注当次结果位置 | 本 README、页内指南模态、`js/opmap.js` 实时操作图、`reports/operation-map.svg`（脚本生成并标注场景③位置） |
| 首辆车调校文件按滑块百分比存储，随档注明实际齿比区间 | `data/first-car.tune.json`；页面「保存调校」导出同 schema 文件；滑块下方显示区间 |
| 旧滑块档迁物理齿比，两种来源 + 轮径独立核对 + 赛道裁决 | `#migration` 视图、`js/converter.js`、`data/legacy/` 夹具；详见第 5A 节 |

### 核对结果（`node tools/verify.mjs`，27/27 通过）

- 调校文件 5 个挡位的百分比→齿比映射全部与文件 `ratio` 一致；
- 基准重复试跑 4779 个样本逐点一致；
- 交点不变量独立复算最大残差 **0.005 rpm**（样本保留两位小数所致，容差 1 rpm）；
- 一挡手算 **60.20 km/h** 与换挡落点 60.2 km/h @ x=19.918 m 重合（偏差 0.001%）；
- 一挡 0% vs 100%：换挡落点 77.06 km/h @ 42.4 m vs 51.37 km/h @ 12.3 m，
  二挡接入转速 6043 vs 4029 rpm —— 取舍可见；
- 只改五挡（70%）：审计判定 `local-final-only`，G1–G4 换挡触发点与分段计时 **逐值相同**，
  仅 G4→G5 接入转速（5282→5596）与五挡段变化；
- 末挡 100%：五挡在 **x=1471.9 m / t=34.38 s / 205.48 km/h / 7200 rpm** 提前触顶，
  距终点 328.1 m，触顶车速与五挡手算值 205.5 km/h 一致。

---

## 3. 调校文件：`data/first-car.tune.json`

首辆车「首辆车 · 五挡测试车」的调校**以滑块百分比（0–100）为唯一存储量**，
实际齿比按每挡注明的区间线性映射：

```
ratio = minRatio + (sliderPercent / 100) × (maxRatio − minRatio)
```

| 挡位 | 默认百分比 | 可映射实际齿比区间 | 默认齿比 |
| --- | --- | --- | --- |
| 一挡 G1 | 56% | 2.80（长齿/极速向）– 4.20（短齿/加速向） | 3.584 |
| 二挡 G2 | 50% | 1.90 – 2.80 | 2.350 |
| 三挡 G3 | 50% | 1.32 – 2.00 | 1.660 |
| 四挡 G4 | 50% | 0.92 – 1.45 | 1.185 |
| 五挡 G5（末挡） | 58% | 0.62（长齿/保极速）– 1.05（短齿/易提前触顶） | 0.8694 |

文件同时保存车辆常量（轮径 620 mm、末级传动 3.90、断油/升挡 7200 rpm、质量、风阻等）、
发动机外特性扭矩曲线、扭矩带 `[3000, 6000] rpm`、换挡接入目标带 `[3200, 6200] rpm`
和验收阈值。页面上拖动滑块会写入浏览器 localStorage 作为临时暂存；
点「⬇ 保存调校」下载同 schema 的 `first-car.tune.json`；「↺ 载入文件」恢复仓库原件。
「♲ 整车重置」则把五挡参数与全部运行记录一起恢复到文件基线。

> **两套 schema 共存**：v1（`gear-ratio-tune@1`，本节所述滑块百分比）与
> v2（`gear-ratio-tune@2`，每挡直存物理齿比 `ratio`，旧区间收进 `gears[].legacy`）。
> `engine.normalizeTune` 同时识别两者——v2 直接读 `ratio`，仅当 `ratio` 非法时才回退滑块映射，
> 因此齿比相同时两份档在赛道上逐点等价。v2 档由第 5A 节的版本转换器产出，
> 在编辑台里滑块禁用、标签显示「物理齿比」，另存为 `<carId>.tune.v2.json`。

## 4. 可复现输入：`data/run-input.json`

- 固定仿真步长 `dt = 1/120 s`（播放倍速只影响墙钟推进，不影响结果）；
- 随机种子 `20261203`，引擎不含任何随机数；
- 踏板为关键帧线性插值（本轮为 t=0 起全油门 1.0）；
- 1800 m 直线试车台，标记点 0/100/200/400/600/800/1000/1200/1400/1600/1800 m；
- 游戏自动五挡：到达 7200 rpm 升挡，换挡间隙 0.16 s 切断驱动；五挡无挡可升，
  到 7200 rpm 触发断油（6950 rpm 恢复迟滞）。

输入文件的 SHA-256 前缀与调校文件哈希会写入 `reports/verify-report.json`，便于核对轮次。

## 5. 模型与公式（游戏逻辑，非完整整车动力学）

- 转速关系（核心验收不变量）：
  `n_engine = v(m/s) × 60 × i_挡 × i_0 / (π × D)`；
  反向即 `v = n × πD / (60 × i_挡 × i_0)`（手算一挡/各挡断油车速用此式）。
- 动力学：轮端驱动力 `F = T(n) × i_挡 × i_0 × η / r`，
  阻力 `F = m·g·Crr + ½ρ·CdA·v²`，半隐式积分；
  起步离合器滑摩用 `n_engine = max(怠速, 车轮换算转速)` 近似，滑摩样本单独计数，
  不计入交点残差核对。
- 换挡/触顶的阈值穿越在相邻步之间做线性插值，因此换挡记录的时刻/位置/车速与手算点严格对齐。

## 5A. 旧档迁移：v1 滑块档 → v2 物理齿比档（版本转换器）

「🔀 旧档迁移」视图（`#migration`）与 `js/converter.js` 实现了一个纯函数、可重复、不修改原件的
版本转换器，把 `gear-ratio-tune@1`（每挡只存滑块百分比 + 区间）转成
`gear-ratio-tune@2`（每挡直存物理齿比 `ratio`，旧滑块区间收进 `gears[].legacy` 留痕），
并随档写入 `migration` 迁移记录（schema `gear-ratio-migration@1`）。

### 两种换算来源

- **出厂齿比复原 `factory-restore`**：直接由旧滑块百分比与该挡出厂区间复原
  `ratio = minRatio + pct/100·(maxRatio−minRatio)`，与轮径无关，是权威参照。
- **速度曲线反推 `speed-curve`**：用旧车实测「转速—车速」样本，按核心不变量反解
  `i = n·π·D / (60·i₀·v)`，取多点均值并记录离散度；反解失败/缺点的挡位回退出厂齿比并在报告标注。

### 关键规则与对应实现

| 迁移需求 | 实现 |
| --- | --- |
| 各挡极速由轮径独立核对 | `adjudgeConversion` 逐挡用 `v=n·πD/(60·i·i₀)` 重算断油极速，给出迁移前后轮速差% |
| 换径轮胎：先还原原厂滑块基准，再应用现行胎径 | 转换在出厂胎径下复原滑块基准；v2 写入现行 `vehicle.wheelDiameterMm`，报告记录 出厂→现行→测量 三个胎径 |
| 同一预设换径后两来源给换挡控制器不同落点 | 换径车曲线测于**出厂胎径**、用现行胎径反解，两来源 v2 各挡断油极速不同（浏览器冒烟实测 G5 232.2 vs 232.1 km/h） |
| 两组极限转速区分误换单位 | `detectRpmUnit` 比较 rpm（×1）与千转存储（×1000）两种假设，五挡反解比全部落回出厂区间者为正确解读 |
| 固定油门赛道裁决接受/拒绝 | 同一条 `run-input` 重跑迁移前后两份调校；交点不变量通过且最大断油轮速差 ≤ 容差（默认 2%）才接受 |
| 检验实测极速约束换算的适用范围 | `curveApplicability` 以出厂齿比为参照逐挡给相对误差与「适用」标记（默认 5% 阈值） |
| 记录每挡原始范围与换算误差 | 迁移报告每挡含 `originalRange / factoryRatio / physicalRatio / conversionError(Pct) / withinFactoryRange` |
| 缺字段中断后可从原件重新转换 | `validateLegacyTune` 在产出任何结果前拦截；转换纯函数、原件不变，修复后点「从原件重新转换」即可 |
| 同一输入找交点变化最大地点 | `maxIntersectionChange` 按同挡、同 x（≤0.05 m）配对，返回 Δrpm 最大的赛道位置 |
| 末挡提前触顶仍验证轮速—转速满足当前齿比 | `verifyFinalGearCut` 定位 G5 断油事件，手算车速与转速反算残差 <1%/<1 rpm 才通过，结果写入报告 |
| 转换器写进传动比编辑 | 迁移成功后「🏁 迁入并打开试车台」把 v2 档载入编辑台：滑块禁用、标签改「物理齿比」，可直接试跑 |

### 内置夹具（`data/legacy/`，由 `tools/gen-legacy-fixtures.mjs` 确定性生成）

- `legacy-stock.tune.json`：正常旧档，原厂轮径 620 mm；
- `legacy-resized.tune.json`：换径车（出厂 620 → 现行 580 mm）；
- `legacy-broken.tune.json`：故意删除 `gears[2].minRatio`，用于中断/恢复回归；
- 配套 `*.speed-curve.json`（正确 rpm）、`*.bad-unit-curve.json`（千转存储误换）、
  `*.sparse-curve.json`（五挡缺点，验证回退）。

### 迁移核对与测试

- `node tools/migrate-verify.mjs`：**52/52 通过**，含 4770 组 v1==v2 等价抽样、曲线反推最大误差
  ≈0.02%、适用范围、稀疏回退、单位识别、换径落点差异、赛道裁决、每挡读回、末挡提前触顶、
  幂等与「破坏后修复再转」；产物写入 `reports/migration/`。
- `npm test`：`test/converter.test.mjs`（12 项）+ `test/engine.test.mjs`（6 项），共 18 项。
- `npm run migrate:ui-smoke`：Playwright 真实浏览器跑迁移视图全流程，**23/23 通过**，
  覆盖两种来源 badge、单位正确/误换面板、五挡误差表、缺字段中断后从原件恢复、换径落点差异、
  迁入试车台试跑（交点残差 0.005 rpm、4 次升挡），无 pageerror / console error / 失败请求。

## 6. 目录结构与命令

```
/workspace
├── index.html               # 独立图形入口（齿轮组编辑 + 试车台，hash 路由）
├── bench.html               # 赛道试车台直达入口（跳转 index.html#bench）
├── start.sh / start.bat    # 启动脚本
├── package.json
├── css/styles.css
├── js/
│   ├── engine.js            # 纯逻辑：公式、五挡状态机、报告、审计、验收（浏览器/Node 共用，兼容 v1/v2）
│   ├── converter.js         # 版本转换器：v1 滑块档 → v2 物理齿比档、单位识别、赛道裁决、适用范围
│   ├── migration-app.js     # 旧档迁移视图编排（选档/选曲线/转换/对比/迁入试车台）
│   ├── charts.js            # Canvas 交点图/轨迹图/扭矩图/迁移对比图 + SVG 齿轮组/路线条
│   ├── opmap.js             # 操作流程图 SVG（页面与 reports 产物共用）
│   ├── app.js               # 编排：编辑、播放、表格、审计、操作图
│   ├── default-tune.js     # 由调校 JSON 派生的 file:// 兜底数据
│   └── default-input.js     # 由输入 JSON 派生的兜底数据
├── data/
│   ├── first-car.tune.json # 首辆车调校（滑块百分比 + 各挡区间，schema v1）
│   ├── run-input.json      # 可复现试车输入
│   └── legacy/             # 迁移夹具：正常/换径/缺字段旧档 + 正确/误单位/稀疏速度曲线
├── tools/
│   ├── serve.mjs            # 零依赖静态服务器
│   ├── verify.mjs           # 27 项核对 + 生成 reports/
│   ├── gen-legacy-fixtures.mjs  # 确定性生成 data/legacy 迁移夹具
│   ├── migrate-verify.mjs   # 52 项迁移核对 + 生成 reports/migration/
│   ├── ui-smoke.mjs         # Playwright 浏览器端到端冒烟 + 截图
│   └── migrate-ui-smoke.mjs # Playwright 迁移视图端到端冒烟（23 项）
├── test/
│   ├── engine.test.mjs      # node:test 引擎单元测试（6 项）
│   └── converter.test.mjs   # node:test 转换器单元测试（12 项）
├── reports/                  # 由 verify / ui-smoke / migrate-verify 生成
│   ├── verify-report.json   # 全部场景的指标/记录/审计
│   ├── latest-result.json   # 当次结果与操作图状态
│   ├── operation-map.svg    # 标注当次结果位置的操作图（仓库产物图）
│   ├── operation-map-preview.png
│   ├── ui-smoke-result.json # 浏览器冒烟断言结果
│   ├── migrate-ui-smoke-result.json # 迁移视图冒烟断言结果
│   ├── migration/           # 迁移核对产物（裁决/单位/适用范围/末挡触顶/四份 v2 档）
│   └── ui-*.png             # 各场景浏览器实测截图
```

```bash
node tools/verify.mjs       # 重新核对物理引擎并生成 reports/operation-map.svg 等产物
npm test                    # node:test 单元测试（引擎 6 + 转换器 12 = 18 项）
npm run serve               # 仅启动静态服务
npm run migrate:fixtures    # 重新确定性生成 data/legacy 迁移夹具
npm run migrate:verify      # 52 项迁移核对，产物写入 reports/migration/
npm run ui:smoke            # Playwright 真实浏览器端到端冒烟（59 项断言、截图到 reports/ui-*.png）
npm run migrate:ui-smoke    # Playwright 迁移视图端到端冒烟（23 项断言、截图到 reports/ui-mig-*.png）
```

`npm run ui:smoke` 需要先安装 Playwright 与 Chromium（`npm i --no-save playwright && npx playwright install chromium`；
若系统缺少图形库，可按 Playwright 提示安装依赖，或在无 root 环境把 deb 库解包到本地并用
`LD_LIBRARY_PATH` 指向其 `usr/lib/<arch>-linux-gnu`）。脚本默认访问 `http://127.0.0.1:8123`，
可用 `UI_BASE` 覆盖；运行结果写入 `reports/ui-smoke-result.json`。本仓库交付前已在
Debian 12 / arm64 + 无头 Chromium 中实测 **59/59 断言通过，无 pageerror / console error / 失败请求**，
覆盖：齿轮组入口与渲染、画布节点拖拽与滑块映射、双实例同步与持久化、指南模态、三个场景全流程、
换挡/分段/路线计时表、倒查审计三种图钉分支、验收清单、交点残差、暂停/单步/继续/重试、
调校 JSON 下载、整车重置横幅、bench.html 直达。

## 7. 操作图怎么看

`reports/operation-map.svg` 与页面底部「操作图」是同一份布局：上方 6 个流程节点
（入口 → 移节点 → 手算标点 → 试车 → 核对倒查 → 轨迹验收），下方 4 个结果节点；
图钉「当次结果」会落在：

- **一挡手算点**（编辑/手算阶段）；
- **末挡提前触顶**（场景③，带路线位置数值，静态产物即此状态：x=1471.9 m）；
- **仅末挡局部变化**（场景②倒查通过）；
- **验收通过**（基准/自定义达标轮次）。

在页面中操作时，图钉与高亮会随播放/暂停/编辑实时移动。
