// 旧车型滑块 → 物理齿比迁移的验收脚本：node tools/migrate-verify.mjs
// 覆盖：
//  1. 出厂齿比复原（factory-restore）与速度曲线反推（speed-curve）两种来源；
//  2. 每挡原始区间、换算误差与适用性边界；
//  3. 换径车：先还原原厂滑块基准再套现行胎径，两种来源给换挡控制器不同落点；
//  4. 两组极限转速区分误换单位；
//  5. 固定油门虚拟赛道裁决（换挡前后轮速 + 齿比来源）；
//  6. 从旧调校进入试车，读回每挡终速与断油点；末挡提前触顶仍满足当前齿比；
//  7. 同一驾驶输入重跑，沿赛道找转速—车速交点变化最大的位置；
//  8. 缺字段中断场景与正常旧档回归：中断后可从原件重新转换（幂等）。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import {
  normalizeTune, cloneTune, runToEnd, handCalcGearTopSpeed, rpmForSpeed,
} from '../js/engine.js';
import {
  TUNE_SCHEMA_V1, TUNE_SCHEMA_V2, CONVERSION_SOURCES,
  validateLegacyTune, migrateTune, detectRpmUnit, adjudgeConversion,
  maxIntersectionChange, curveApplicability, verifyFinalGearCut,
} from '../js/converter.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (p) => JSON.parse(readFileSync(resolve(ROOT, p), 'utf8'));
const input = readJson('data/run-input.json');

const failures = [];
const checks = [];
function check(name, cond, detail = '') {
  checks.push({ name, pass: !!cond, detail: String(detail) });
  if (!cond) failures.push(`${name}: ${detail}`);
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

const stockLegacy = readJson('data/legacy/legacy-stock.tune.json');
const resizedLegacy = readJson('data/legacy/legacy-resized.tune.json');
const brokenLegacy = readJson('data/legacy/legacy-broken.tune.json');
const stockCurve = readJson('data/legacy/legacy-stock.speed-curve.json');
const resizedCurve = readJson('data/legacy/legacy-resized.speed-curve.json');
const badUnitCurve = readJson('data/legacy/legacy-stock.bad-unit-curve.json');
const sparseCurve = readJson('data/legacy/legacy-stock.sparse-curve.json');

mkdirSync(resolve(ROOT, 'reports/migration'), { recursive: true });
const artifacts = [];
function writeArtifact(name, obj) {
  const p = `reports/migration/${name}`;
  writeFileSync(resolve(ROOT, p), JSON.stringify(obj, null, 2), 'utf8');
  artifacts.push(p);
}

// ---------- 1. 旧档完整性校验：正常档通过、缺字段档被拒 ----------
const okStock = validateLegacyTune(stockLegacy);
const okResized = validateLegacyTune(resizedLegacy);
const badBroken = validateLegacyTune(brokenLegacy);
check('正常旧档（原厂轮径）通过完整性校验', okStock.ok, okStock.errors.join('；'));
check('正常旧档（换径车）通过完整性校验', okResized.ok, okResized.errors.join('；'));
check('缺字段旧档被完整性校验拒绝', !badBroken.ok && /minRatio/.test(badBroken.errors.join()), badBroken.errors.join('；'));

// 缺字段档直接迁移必须失败且不产出 tune（中断后原件仍可重新转换）
const brokenAttempt = migrateTune(brokenLegacy, { source: CONVERSION_SOURCES.FACTORY });
check('缺字段档迁移整体失败且不产出半成品', brokenAttempt.ok === false && brokenAttempt.tune === null, brokenAttempt.errors.join('；'));

// ---------- 2. 原厂轮径旧车：出厂复原迁移到 v2 ----------
const stockFactory = migrateTune(stockLegacy, { source: CONVERSION_SOURCES.FACTORY });
check('原厂车出厂复原迁移成功', stockFactory.ok, stockFactory.errors.join('；'));
check('迁移产物 schema 为 gear-ratio-tune@2', stockFactory.tune.schema === TUNE_SCHEMA_V2);
check('v2 存储模式为 physical-ratio', stockFactory.tune.storage.mode === 'physical-ratio');
check('v2 保留五挡且物理齿比为正数', stockFactory.tune.gears.length === 5 && stockFactory.tune.gears.every((g) => g.ratio > 0));
check('v2 旧滑块区间仅作 legacy 留痕', stockFactory.tune.gears.every((g) => g.legacy && g.legacy.storageMode === 'slider-percent@1'));

// 每挡原始范围 + 换算误差（factory 模式误差应为 0）
for (const row of stockFactory.report.gears) {
  check(
    `G${row.gear} 记录原始滑块区间与出厂齿比`,
    row.originalMinRatio === stockLegacy.gears[row.gear - 1].minRatio &&
      row.originalMaxRatio === stockLegacy.gears[row.gear - 1].maxRatio &&
      Math.abs(row.factoryRatio - stockLegacy.gears[row.gear - 1].ratio) < 1e-9,
    `区间 ${row.originalMinRatio}–${row.originalMaxRatio}，factory=${row.factoryRatio}，物理=${row.physicalRatio}`,
  );
  check(`G${row.gear} 出厂复原换算误差为 0`, Math.abs(row.conversionError) < 1e-12, `Δ=${row.conversionError}`);
}

// v2 与 v1 在同轮径下跑同一输入，逐点一致（物理齿比迁移不改变行为）
const v1Norm = normalizeTune(stockLegacy);
const v2Norm = normalizeTune(stockFactory.tune);
const repV1 = runToEnd(v1Norm, input);
const repV2 = runToEnd(v2Norm, input);
const sig = (r) => JSON.stringify(r.samples.map((p) => [p.t, p.x, p.v, p.rpm, p.gear]));
check('v2 物理齿比与 v1 滑块档同输入逐点一致', sig(repV1) === sig(repV2), `样本 ${repV1.samples.length}`);
check('v2 交点不变量通过', repV2.invariant.pass, JSON.stringify(repV2.invariant));

// ---------- 3. 速度曲线反推迁移 + 换算误差 + 适用性 ----------
const stockCurveMig = migrateTune(stockLegacy, { source: CONVERSION_SOURCES.CURVE, speedCurve: stockCurve });
check('原厂车速度曲线反推迁移成功', stockCurveMig.ok, stockCurveMig.errors.join('；'));
const maxRel = stockCurveMig.report.summary.maxRelErrorPct;
check('曲线反推五挡齿比相对出厂基准最大偏差 < 0.5%', maxRel < 0.5, `maxRel=${maxRel}%`);
check('曲线反推全部齿比仍落回出厂区间', stockCurveMig.report.summary.allPhysicalRatiosInFactoryRange);
check('五挡全部以速度曲线为换算来源', stockCurveMig.report.summary.curveBasisCount === 5);

const applicability = curveApplicability(stockLegacy, stockCurve, 5);
const inTol = applicability.filter((a) => a.withinTolerance).length;
check('适用性检验：各挡实测极速约束下五挡均在 5% 适用带内', inTol === 5, applicability.map((a) => `G${a.gear}:${a.relativeErrorPct}%`).join(' '));
writeArtifact('curve-applicability.json', applicability);

// 稀疏曲线（五挡无点）：该挡回退出厂齿比并在报告留错
const sparseMig = migrateTune(stockLegacy, { source: CONVERSION_SOURCES.CURVE, speedCurve: sparseCurve });
check('缺点挡位回退出厂齿比且迁移标记未完全成功', sparseMig.ok === false && sparseMig.errors.some((e) => /五挡|第5挡/.test(e)), sparseMig.errors.join('；'));
const sparseG5 = sparseMig.report.gears[4];
check('回退挡仍给出可用物理齿比（=出厂齿比）', Math.abs(sparseG5.physicalRatio - sparseG5.factoryRatio) < 1e-12);

// ---------- 4. 两组极限转速区分误换单位 ----------
const unitOk = detectRpmUnit(stockLegacy, stockCurve);
const unitBad = detectRpmUnit(stockLegacy, badUnitCurve);
check('正确 rpm 单位被识别', unitOk.unit === 'rpm', `scores=${JSON.stringify(unitOk.scores)}`);
check('误换单位（千转存储）被识别', unitBad.unit === 'kilo-rpm-stored', `scores=${JSON.stringify(unitBad.scores)}`);
check('误换单位下按原值解读无任何挡位落回出厂区间', unitBad.scores.rpm === 0);
check('误换单位下 ×1000 还原让五挡全部落回出厂区间', unitBad.scores['kilo-rpm-stored'] === 5);
writeArtifact('unit-check.json', { correct: unitOk, misUnit: unitBad });

// ---------- 5. 换径车：先还原原厂基准，再应用现行胎径；两来源落点不同 ----------
const resizedFactory = migrateTune(resizedLegacy, { source: CONVERSION_SOURCES.FACTORY });
const resizedCurveMig = migrateTune(resizedLegacy, { source: CONVERSION_SOURCES.CURVE, speedCurve: resizedCurve });
check('换径车迁移记录轮径变化', resizedFactory.tune.migration.wheel.resized === true,
  `factory=${resizedFactory.tune.migration.wheel.factoryWheelDiameterMm} current=${resizedFactory.tune.migration.wheel.currentWheelDiameterMm}`);
check('换径车保留出厂轮径留痕并套用现行胎径',
  resizedFactory.tune.migration.wheel.factoryWheelDiameterMm === 620 &&
  resizedFactory.tune.vehicle.wheelDiameterMm === 580);

// 两来源物理齿比：factory 保留厂家齿比；curve 反推保留换径后真实总传动（夹具下≈原厂齿比）
const rf = resizedFactory.tune.gears.map((g) => g.ratio);
const rc = resizedCurveMig.tune.gears.map((g) => g.ratio);
check('两来源都产出五挡物理齿比', rf.length === 5 && rc.length === 5);

// 关键：同外观预设换径后，两来源给换挡控制器不同落点
const repResizedFactory = runToEnd(normalizeTune(resizedFactory.tune), input);
const repResizedCurve = runToEnd(normalizeTune(resizedCurveMig.tune), input);
// 构造一个“错把现行胎径直接套到滑块、不还原基准”的对照（等价于忽略 factoryWheelDiameter）
const resizedNoRestore = migrateTune({ ...resizedLegacy, factoryWheelDiameterMm: resizedLegacy.vehicle.wheelDiameterMm }, { source: CONVERSION_SOURCES.FACTORY });
const repNoRestore = runToEnd(normalizeTune(resizedNoRestore.tune), input);
const landingDiff = Math.abs(repResizedFactory.shifts[0].landingRpm - repResizedCurve.shifts[0].landingRpm) +
  Math.abs(repResizedFactory.shifts[0].x - repResizedCurve.shifts[0].x);
check('换径车两来源换挡落点存在可观测差异', landingDiff > 1e-9,
  `factory 落点 x=${repResizedFactory.shifts[0].x}m/${repResizedFactory.shifts[0].landingRpm}rpm vs curve x=${repResizedCurve.shifts[0].x}m/${repResizedCurve.shifts[0].landingRpm}rpm`);

// ---------- 6. 固定油门虚拟赛道裁决 ----------
const judgeStock = adjudgeConversion(v1Norm, v2Norm, repV1, repV2);
check('原厂车迁移通过赛道裁决（轮速差容差 + 交点不变量）', judgeStock.accepted,
  `maxΔ=${judgeStock.maxRedlineSpeedDeltaPct}%，invAfter=${JSON.stringify(judgeStock.invariantAfter)}`);
const judgeResized = adjudgeConversion(normalizeTune(resizedLegacy), normalizeTune(resizedFactory.tune),
  runToEnd(normalizeTune(resizedLegacy), input), repResizedFactory);
check('换径车出厂复原迁移通过赛道裁决', judgeResized.accepted,
  `maxΔ=${judgeResized.maxRedlineSpeedDeltaPct}%`);
writeArtifact('adjudgement-stock.json', judgeStock);
writeArtifact('adjudgement-resized.json', judgeResized);

// ---------- 7. 从旧调校进入试车，读回每挡终速与断油点 ----------
const gearTops = handCalcRedlineTable(v2Norm);
for (const gt of gearTops) {
  if (gt.gear < 5) {
    // G1–G4：段末即该挡断油升挡点，应与手算断油极速吻合
    const seg = repV2.segments[gt.gear - 1];
    check(`G${gt.gear} 试车读回段末车速与断油极速吻合`,
      Math.abs(seg.endSpeedKmh - gt.speedKmh) <= Math.max(0.6, gt.speedKmh * 0.012),
      `段末 ${seg.endSpeedKmh} vs 断油极速 ${gt.speedKmh.toFixed(2)} km/h`);
  } else {
    // G5：赛道终点前未触顶，段末车速受赛道长度约束；这里独立核对断油极速公式与读回值
    const hand5 = handCalcGearTopSpeed(v2Norm, 4);
    const rpmBack = rpmForSpeed(hand5.speedMs, v2Norm.gears[4].ratio, v2Norm.vehicle.finalDriveRatio, v2Norm.vehicle.wheelDiameterMm);
    check('G5 断油极速由轮径独立核对且转速互逆',
      Math.abs(rpmBack - v2Norm.vehicle.fuelCutRpm) < 1e-6 && hand5.speedKmh > repV2.segments[4].endSpeedKmh,
      `手算断油极速 ${hand5.speedKmh.toFixed(2)} km/h（> 赛道终点读回 ${repV2.segments[4].endSpeedKmh}），反算 rpm=${rpmBack.toFixed(1)}`);
  }
}
check('基准迁移车产生 4 次升挡断油事件 + 末挡未提前触顶',
  repV2.redlineEvents.filter((e) => e.kind === 'upshift-limit').length === 4 &&
  repV2.metrics.fifthEarlyRedline === null);

// ---------- 8. 末挡提前触顶场景：仍验证轮速与引擎转速满足当前齿比 ----------
const earlyTune = cloneTune(v2Norm);
earlyTune.gears[4].ratio = 1.05; // v2 直接改物理齿比，无需滑块
const repEarly = runToEnd(earlyTune, input);
const cutCheck = verifyFinalGearCut(earlyTune, repEarly);
check('末挡提前触顶事件被记录', repEarly.metrics.fifthEarlyRedline !== null,
  repEarly.metrics.fifthEarlyRedline ? `x=${repEarly.metrics.fifthEarlyRedline.xM}m` : '未触顶');
check('提前触顶时轮速与引擎转速满足当前五挡齿比', cutCheck.pass, cutCheck.detail);
check('提前触顶交点不变量通过', repEarly.invariant.pass, JSON.stringify(repEarly.invariant));
writeArtifact('final-gear-cut.json', cutCheck);

// ---------- 9. 同一驾驶输入重跑，找交点变化最大位置 ----------
const worst = maxIntersectionChange(repV2, repEarly);
check('能定位转速—车速交点变化最大的赛道位置', !!worst && worst.xM >= 0 && worst.xM <= input.trackLengthM,
  worst ? `x=${worst.xM}m G${worst.gear} Δrpm=${worst.deltaRpm}` : '未定位');
check('最大交点变化发生在末挡段（受五挡齿比改动影响）', worst && worst.gear === 5, `gear=${worst?.gear}`);
writeArtifact('max-intersection-change.json', worst);

// ---------- 10. 中断后从原件重新转换（幂等）：正常档与缺字段档回归 ----------
const re1 = migrateTune(stockLegacy, { source: CONVERSION_SOURCES.FACTORY });
const re2 = migrateTune(stockLegacy, { source: CONVERSION_SOURCES.FACTORY });
check('重复迁移结果逐值一致（幂等，可从原件重新转换）',
  JSON.stringify(re1.tune.gears) === JSON.stringify(re2.tune.gears) &&
  JSON.stringify(re1.report.gears) === JSON.stringify(re2.report.gears));
// 缺字段档无论迁移多少次都失败，原件未被修改
const reBroken = migrateTune(brokenLegacy, { source: CONVERSION_SOURCES.FACTORY });
check('缺字段档重复迁移仍被拒绝，原件保持可重新转换', reBroken.ok === false && validateLegacyTune(brokenLegacy).ok === false);
// 修复原件（补回 minRatio）后可立即成功转换，证明中断可逆
const repaired = JSON.parse(JSON.stringify(brokenLegacy));
repaired.gears[2].minRatio = 1.32;
const repairedAttempt = migrateTune(repaired, { source: CONVERSION_SOURCES.FACTORY });
check('补回缺失字段后原件可成功迁移', repairedAttempt.ok === true && repairedAttempt.tune.schema === TUNE_SCHEMA_V2);

// ---------- 产物 ----------
writeArtifact('migrated-stock-factory.tune.json', stockFactory.tune);
writeArtifact('migrated-stock-curve.tune.json', stockCurveMig.tune);
writeArtifact('migrated-resized-factory.tune.json', resizedFactory.tune);
writeArtifact('migrated-resized-curve.tune.json', resizedCurveMig.tune);
writeArtifact('migration-report.json', {
  generatedAt: new Date().toISOString(),
  inputHash: createHash('sha256').update(readFileSync(resolve(ROOT, 'data/run-input.json'))).digest('hex').slice(0, 16),
  checks: { total: checks.length, passed: checks.filter((c) => c.pass).length, failed: failures.length },
  stockFactory: stockFactory.report,
  stockCurve: stockCurveMig.report,
  resizedFactory: resizedFactory.report,
  resizedCurve: resizedCurveMig.report,
  failures,
});

console.log(`\n迁移产物：\n - ${artifacts.join('\n - ')}`);
console.log(`核对结果：${checks.filter((c) => c.pass).length}/${checks.length} 通过`);
if (failures.length) {
  console.error('\n存在失败项：\n - ' + failures.join('\n - '));
  process.exit(1);
}
console.log('全部迁移核对通过。');

function handCalcRedlineTable(tune) {
  return tune.gears.map((g, i) => {
    const h = handCalcGearTopSpeed(tune, i);
    return { gear: i + 1, ratio: g.ratio, speedKmh: h.speedKmh };
  });
}
