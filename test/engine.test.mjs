import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  normalizeTune, ratioFromPercent, percentFromRatio, rpmForSpeed, speedForRpm,
  handCalcGearTopSpeed, runToEnd, auditRuns, cloneTune,
} from '../js/engine.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const tune = normalizeTune(JSON.parse(readFileSync(resolve(ROOT, 'data/first-car.tune.json'), 'utf8')));
const input = JSON.parse(readFileSync(resolve(ROOT, 'data/run-input.json'), 'utf8'));

test('滑块百分比与实际齿比双向映射', () => {
  assert.ok(Math.abs(ratioFromPercent(0, 2.8, 4.2) - 2.8) < 1e-12);
  assert.ok(Math.abs(ratioFromPercent(100, 2.8, 4.2) - 4.2) < 1e-12);
  assert.ok(Math.abs(percentFromRatio(3.584, 2.8, 4.2) - 56) < 1e-9);
});

test('转速-车速关系互逆且与手算一挡极速一致', () => {
  const h = handCalcGearTopSpeed(tune, 0);
  const back = rpmForSpeed(h.speedMs, tune.gears[0].ratio, tune.vehicle.finalDriveRatio, tune.vehicle.wheelDiameterMm);
  assert.ok(Math.abs(back - tune.vehicle.fuelCutRpm) < 1e-6);
  assert.ok(Math.abs(speedForRpm(back, tune.gears[0].ratio, tune.vehicle.finalDriveRatio, tune.vehicle.wheelDiameterMm) - h.speedMs) < 1e-9);
  assert.ok(h.speedKmh > 50 && h.speedKmh < 80);
});

test('基准五挡跑完全程并产生四次升挡记录', () => {
  const rep = runToEnd(tune, input);
  assert.equal(rep.endReason, 'track-end');
  assert.equal(rep.shifts.length, 4);
  assert.deepEqual(rep.shifts.map((s) => [s.fromGear, s.toGear]), [[1, 2], [2, 3], [3, 4], [4, 5]]);
  assert.ok(rep.invariant.pass);
  assert.ok(rep.acceptance.items.find((i) => i.id === 'intersection').pass);
});

test('重复试跑逐点可复现', () => {
  const a = runToEnd(tune, input);
  const b = runToEnd(tune, input);
  assert.deepEqual(a.samples.map((p) => [p.t, p.x, p.v, p.rpm]), b.samples.map((p) => [p.t, p.x, p.v, p.rpm]));
});

test('只改五挡：审计判定局部变化且前四挡记录不变', () => {
  const base = runToEnd(tune, input);
  const t2 = cloneTune(tune);
  t2.gears[4].sliderPercent = 100;
  t2.gears[4].ratio = ratioFromPercent(100, t2.gears[4].minRatio, t2.gears[4].maxRatio);
  const cur = runToEnd(t2, input);
  const audit = auditRuns(base, cur);
  assert.equal(audit.scope, 'local-final-only');
  for (const row of audit.rows.slice(0, 4)) {
    assert.ok(row.shiftPointSame, `G${row.gear} 换挡点应一致`);
    assert.ok(row.segmentSame, `G${row.gear} 分段应一致`);
  }
  assert.ok(cur.metrics.fifthEarlyRedline !== null);
});

test('一挡齿比极端变化改变换挡落点', () => {
  const long = cloneTune(tune);
  long.gears[0].ratio = ratioFromPercent(0, long.gears[0].minRatio, long.gears[0].maxRatio);
  const short = cloneTune(tune);
  short.gears[0].ratio = ratioFromPercent(100, short.gears[0].minRatio, short.gears[0].maxRatio);
  const rl = runToEnd(long, input);
  const rs = runToEnd(short, input);
  assert.ok(rl.shifts[0].x > rs.shifts[0].x + 20);
  assert.ok(rl.shifts[0].landingRpm > rs.shifts[0].landingRpm + 1500);
});
