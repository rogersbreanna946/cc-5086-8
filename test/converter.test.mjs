import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeTune, runToEnd, ratioFromPercent } from '../js/engine.js';
import {
  CONVERSION_SOURCES, TUNE_SCHEMA_V2, validateLegacyTune, migrateTune,
  detectRpmUnit, ratioFromSpeedPoints, adjudgeConversion, maxIntersectionChange,
  verifyFinalGearCut, curveApplicability,
} from '../js/converter.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => JSON.parse(readFileSync(resolve(ROOT, p), 'utf8'));
const input = read('data/run-input.json');
const stock = read('data/legacy/legacy-stock.tune.json');
const resized = read('data/legacy/legacy-resized.tune.json');
const broken = read('data/legacy/legacy-broken.tune.json');
const stockCurve = read('data/legacy/legacy-stock.speed-curve.json');
const resizedCurve = read('data/legacy/legacy-resized.speed-curve.json');
const badUnit = read('data/legacy/legacy-stock.bad-unit-curve.json');
const sparse = read('data/legacy/legacy-stock.sparse-curve.json');

test('完整性校验：正常档通过、缺字段档被拒', () => {
  assert.equal(validateLegacyTune(stock).ok, true);
  assert.equal(validateLegacyTune(resized).ok, true);
  const r = validateLegacyTune(broken);
  assert.equal(r.ok, false);
  assert.ok(r.errors.some((e) => /minRatio/.test(e)));
});

test('出厂复原：v2 物理齿比等于滑块映射值，且与 v1 同输入逐点一致', () => {
  const m = migrateTune(stock, { source: CONVERSION_SOURCES.FACTORY });
  assert.equal(m.ok, true);
  assert.equal(m.tune.schema, TUNE_SCHEMA_V2);
  m.tune.gears.forEach((g, i) => {
    const expect = ratioFromPercent(stock.gears[i].sliderPercent, stock.gears[i].minRatio, stock.gears[i].maxRatio);
    assert.ok(Math.abs(g.ratio - expect) < 1e-12);
  });
  const a = runToEnd(normalizeTune(stock), input);
  const b = runToEnd(normalizeTune(m.tune), input);
  assert.deepEqual(
    a.samples.map((p) => [p.t, p.x, p.v, p.rpm]),
    b.samples.map((p) => [p.t, p.x, p.v, p.rpm]),
  );
});

test('速度曲线反推：齿比贴近出厂基准并记录每挡原始范围与误差', () => {
  const m = migrateTune(stock, { source: CONVERSION_SOURCES.CURVE, speedCurve: stockCurve });
  assert.equal(m.ok, true);
  assert.equal(m.report.summary.curveBasisCount, 5);
  for (const row of m.report.gears) {
    assert.ok(Array.isArray(row.originalRange) && row.originalRange.length === 2);
    assert.ok(Math.abs(row.conversionErrorPct) < 0.5);
    assert.equal(row.withinFactoryRange, true);
  }
});

test('两组极限转速区分单位：正确 rpm 与千存储误换', () => {
  assert.equal(detectRpmUnit(stock, stockCurve).unit, 'rpm');
  assert.equal(detectRpmUnit(stock, badUnit).unit, 'kilo-rpm-stored');
});

test('换径车：两来源给换挡控制器不同落点，且都先还原出厂基准', () => {
  const mf = migrateTune(resized, { source: CONVERSION_SOURCES.FACTORY });
  const mc = migrateTune(resized, { source: CONVERSION_SOURCES.CURVE, speedCurve: resizedCurve });
  assert.equal(mf.tune.migration.wheel.factoryWheelDiameterMm, 620);
  assert.equal(mf.tune.vehicle.wheelDiameterMm, 580);
  const rf = runToEnd(normalizeTune(mf.tune), input);
  const rc = runToEnd(normalizeTune(mc.tune), input);
  assert.notDeepEqual(
    rf.shifts.map((s) => [s.x, s.landingRpm]),
    rc.shifts.map((s) => [s.x, s.landingRpm]),
  );
});

test('赛道裁决：迁移通过、交点不变量保持', () => {
  const before = normalizeTune(stock);
  const after = normalizeTune(migrateTune(stock, { source: CONVERSION_SOURCES.FACTORY }).tune);
  const j = adjudgeConversion(before, after, runToEnd(before, input), runToEnd(after, input));
  assert.equal(j.accepted, true);
  assert.equal(j.invariantAfter.pass, true);
});

test('末挡提前触顶仍满足当前物理齿比', () => {
  const tune = normalizeTune(migrateTune(stock, { source: CONVERSION_SOURCES.FACTORY }).tune);
  tune.gears[4].ratio = 1.05;
  const rep = runToEnd(tune, input);
  const c = verifyFinalGearCut(tune, rep);
  assert.equal(c.hasEarlyCut, true);
  assert.equal(c.pass, true);
  assert.ok(c.rpmResidual < 1);
});

test('同一输入重跑可定位交点变化最大位置（在末挡段）', () => {
  const base = normalizeTune(migrateTune(stock).tune);
  const tuned = normalizeTune(migrateTune(stock).tune);
  tuned.gears[4].ratio = 1.05;
  const worst = maxIntersectionChange(runToEnd(base, input), runToEnd(tuned, input));
  assert.ok(worst && worst.gear === 5 && worst.deltaRpm > 0);
});

test('缺字段档迁移失败不产出半成品；补字段后可重新转换（幂等）', () => {
  const fail = migrateTune(broken);
  assert.equal(fail.ok, false);
  assert.equal(fail.tune, null);
  const repaired = JSON.parse(JSON.stringify(broken));
  repaired.gears[2].minRatio = 1.32;
  const a = migrateTune(repaired);
  const b = migrateTune(repaired);
  assert.equal(a.ok, true);
  assert.deepEqual(a.tune.gears, b.tune.gears);
});

test('稀疏曲线缺点挡位回退出厂齿比', () => {
  const m = migrateTune(stock, { source: CONVERSION_SOURCES.CURVE, speedCurve: sparse });
  assert.equal(m.ok, false);
  const g5 = m.report.gears[4];
  assert.equal(g5.basis, CONVERSION_SOURCES.FACTORY);
  assert.ok(Math.abs(g5.physicalRatio - g5.factoryRatio) < 1e-12);
});

test('适用性检验给出各挡适用边界', () => {
  const rows = curveApplicability(stock, stockCurve, 5);
  assert.equal(rows.length, 5);
  assert.ok(rows.every((r) => r.applicable));
});

test('ratioFromSpeedPoints 拒绝空点与非正值', () => {
  assert.equal(ratioFromSpeedPoints([], 620, 3.9).ok, false);
  const r = ratioFromSpeedPoints([{ rpm: 7200, wheelSpeedKmh: 60.2 }], 620, 3.9);
  assert.equal(r.ok, true);
  assert.ok(r.mean > 3 && r.mean < 4);
});
