// 项目验收脚本：node tools/verify.mjs
// 用 data/ 下的调校文件与可复现输入，经 js/engine.js 跑全部规定场景，
// 输出 reports/verify-report.json、reports/latest-result.json、reports/operation-map.svg。
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import {
  normalizeTune, cloneTune, ratioFromPercent, runToEnd, auditRuns,
  rpmForSpeed, handCalcGearTopSpeed,
} from '../js/engine.js';
import { operationMapSvg } from '../js/opmap.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (p) => JSON.parse(readFileSync(resolve(ROOT, p), 'utf8'));

const tuneRaw = readJson('data/first-car.tune.json');
const input = readJson('data/run-input.json');
const tune = normalizeTune(tuneRaw);
const inputHash = createHash('sha256').update(readFileSync(resolve(ROOT, 'data/run-input.json'))).digest('hex').slice(0, 16);
const tuneHash = createHash('sha256').update(readFileSync(resolve(ROOT, 'data/first-car.tune.json'))).digest('hex').slice(0, 16);

const failures = [];
const checks = [];
function check(name, cond, detail = '') {
  checks.push({ name, pass: !!cond, detail: String(detail) });
  if (!cond) failures.push(`${name}: ${detail}`);
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

// 1) 调校文件：滑块百分比映射的实际齿比必须与文件内 ratio 一致，区间合法
for (const g of tune.gears) {
  const mapped = ratioFromPercent(g.sliderPercent, g.minRatio, g.maxRatio);
  check(
    `调校文件 ${g.name} 百分比映射`,
    Math.abs(mapped - g.ratio) < 1e-9 && g.minRatio < g.maxRatio &&
      g.sliderPercent >= 0 && g.sliderPercent <= 100,
    `pct=${g.sliderPercent} -> ${mapped.toFixed(4)}（文件 ratio=${g.ratio}，区间 ${g.minRatio}–${g.maxRatio}）`
  );
}

function scenario(label, mutate) {
  const t = cloneTune(tune);
  if (mutate) mutate(t);
  const report = runToEnd(t, input);
  return { label, tune: t, report };
}

// 2) 基准：首辆车文件调校 + 可复现输入
const base = scenario('基准试跑（首辆车文件调校）');
const baseRep = base.report;

// 3) 可复现：同输入同调校两次结果逐点一致
const base2 = runToEnd(cloneTune(tune), input);
const sig = (r) => JSON.stringify(r.samples.map((p) => [p.t, p.x, p.v, p.rpm, p.gear, p.phase]));
check('可复现输入重复试跑逐点一致', sig(baseRep) === sig(base2), `样本数 ${baseRep.samples.length}`);
check('输入文件带固定种子与固定步长', input.seed === 20261203 && input.fixedDtS > 0, `seed=${input.seed} dt=${input.fixedDtS} hash=${inputHash}`);

// 4) 交点不变量：独立用报告样本 + 调校快照重算
function independentInvariant(rep) {
  let maxErr = 0;
  let locked = 0;
  for (const p of rep.samples) {
    const g = rep.tuneSnapshot.gears[p.gear - 1];
    const expected = rpmForSpeed(p.v, g.ratio, rep.tuneSnapshot.vehicle.finalDriveRatio, rep.tuneSnapshot.vehicle.wheelDiameterMm);
    if (expected >= rep.tuneSnapshot.vehicle.idleRpm - 1e-6) {
      maxErr = Math.max(maxErr, Math.abs(p.rpm - expected));
      locked += 1;
    }
  }
  return { maxErr, locked };
}
const invBase = independentInvariant(baseRep);
check('基准轮速-转速满足当前齿比', invBase.maxErr < 1.0, `独立复算最大残差 ${invBase.maxErr.toFixed(6)} rpm / ${invBase.locked} 锁定样本`);
check('引擎内置不变量通过', baseRep.invariant.pass, JSON.stringify(baseRep.invariant));

// 5) 手算一挡极速并与一挡换挡落点互标
const h1 = handCalcGearTopSpeed(tune, 0);
const s1 = baseRep.shifts[0];
check('一挡手算极速公式数值', Math.abs(h1.speedKmh - 60.2) < 0.6, `${h1.formula} = ${h1.speedKmh.toFixed(2)} km/h`);
check(
  '一挡手算点与换挡落点重合',
  s1 && Math.abs(s1.vKmh - h1.speedKmh) / h1.speedKmh < 0.01,
  `手算 ${h1.speedKmh.toFixed(2)} km/h @ ${h1.rpm}rpm；换挡 ${s1.vKmh} km/h @ x=${s1.x} m，偏差 ${baseRep.handCalcFirst.deltaPct}%`
);
check('一挡转速触顶路线位置已记录', !!baseRep.metrics.firstGearRedlineXM && baseRep.metrics.firstGearRedlineXM > 0, `x=${baseRep.metrics.firstGearRedlineXM} m`);

// 6) 改一挡齿比 -> 换挡落点改变 + 二挡接入转速（扭矩带取舍）
const g1Long = scenario('一挡滑块 0%（长齿）', (t) => {
  t.gears[0].sliderPercent = 0;
  t.gears[0].ratio = ratioFromPercent(0, t.gears[0].minRatio, t.gears[0].maxRatio);
});
const g1Short = scenario('一挡滑块 100%（短齿）', (t) => {
  t.gears[0].sliderPercent = 100;
  t.gears[0].ratio = ratioFromPercent(100, t.gears[0].minRatio, t.gears[0].maxRatio);
});
const shLong = g1Long.report.shifts[0];
const shShort = g1Short.report.shifts[0];
check('改一挡齿比改变换挡落点车速', Math.abs(shLong.vKmh - shShort.vKmh) > 20, `长齿 ${shLong.vKmh} km/h vs 短齿 ${shShort.vKmh} km/h`);
check('改一挡齿比改变换挡路线位置', Math.abs(shLong.x - shShort.x) > 20, `长齿落点 x=${shLong.x} m vs 短齿 x=${shShort.x} m`);
check(
  '一挡取舍联动二挡接入扭矩带',
  shLong.landingRpm > shShort.landingRpm && shLong.landingRpm > 6000 && shShort.landingRpm < 4200,
  `长齿后二挡接入 ${shLong.landingRpm} rpm（偏高）；短齿后 ${shShort.landingRpm} rpm（偏低）；默认 ${s1.landingRpm} rpm`
);

// 7) 只换末挡（70%）-> 倒查前四挡记录与分段
const g5Local = scenario('只换末挡滑块 70%', (t) => {
  t.gears[4].sliderPercent = 70;
  t.gears[4].ratio = ratioFromPercent(70, t.gears[4].minRatio, t.gears[4].maxRatio);
});
const auditLocal = auditRuns(baseRep, g5Local.report);
check('局部末挡审计判定', auditLocal.scope === 'local-final-only', auditLocal.verdict);
check('前四挡换挡触发点逐值一致', auditLocal.rows.slice(0, 4).every((r) => r.shiftPointSame), auditLocal.rows.map((r) => `G${r.gear}:${r.status}`).join(' '));
check('前四挡分段计时/距离一致', auditLocal.rows.slice(0, 4).every((r) => r.segmentSame), `分段差值 ${auditLocal.rows.slice(0, 4).map((r) => `${r.segmentTimingDeltaS}s/${r.segmentDistanceDeltaM}m`).join(', ')}`);
check('G4->5 触发点不变但五挡接入转速变化', auditLocal.rows[3].shiftPointSame && !auditLocal.rows[3].landingSame,
  `接入 ${auditLocal.rows[3].baseShift.landingRpm} -> ${auditLocal.rows[3].currentShift.landingRpm} rpm`);
const invLocal = independentInvariant(g5Local.report);
check('局部末挡轮速-转速仍满足齿比', invLocal.maxErr < 1.0, `最大残差 ${invLocal.maxErr.toFixed(6)} rpm`);

// 8) 专项：末挡提前到达转速上限（末挡滑块 100%）
const g5Early = scenario('末挡滑块 100%（提前触顶）', (t) => {
  t.gears[4].sliderPercent = 100;
  t.gears[4].ratio = ratioFromPercent(100, t.gears[4].minRatio, t.gears[4].maxRatio);
});
const early = g5Early.report.metrics.fifthEarlyRedline;
check('末挡提前触顶事件被记录', !!early, early ? `x=${early.xM} m, t=${early.tS}s, v=${early.speedKmh} km/h, rpm=${early.rpm}` : '未记录');
check('提前触顶位置在赛道中段之前且距终点有余量', !!early && early.xM < input.trackLengthM - 200 && early.remainingM > 200,
  early ? `x=${early.xM} / ${input.trackLengthM} m，剩余 ${early.remainingM} m` : '');
check('触顶时车速满足当前五挡齿比', (() => {
  const expectedV = handCalcGearTopSpeed(g5Early.tune, 4, 7200).speedKmh;
  return early && Math.abs(early.speedKmh - expectedV) < 0.6;
})(), `实测 ${early?.speedKmh} vs 手算 ${handCalcGearTopSpeed(g5Early.tune, 4, 7200).speedKmh.toFixed(1)} km/h`);
const auditEarly = auditRuns(baseRep, g5Early.report);
check('提前触顶场景仍为局部末挡变化', auditEarly.scope === 'local-final-only', auditEarly.scope);
const invEarly = independentInvariant(g5Early.report);
check('提前触顶场景交点不变量通过', invEarly.maxErr < 1.0, `最大残差 ${invEarly.maxErr.toFixed(6)} rpm`);

// 9) 基准验收项
const hardItems = baseRep.acceptance.items.filter((i) => ['intersection', 'first-handcalc', 'top-speed', 'zero-hundred'].includes(i.id));
check('基准整段轨迹硬性验收全过', hardItems.every((i) => i.pass), hardItems.map((i) => `${i.id}=${i.pass}`).join(','));
check('基准扭矩带占比达标', baseRep.acceptance.items.find((i) => i.id === 'torque-band').pass, baseRep.metrics.torqueBandShare);

// ---------- 产物 ----------
mkdirSync(resolve(ROOT, 'reports'), { recursive: true });

const summary = {
  generatedAt: new Date().toISOString(),
  inputHash, tuneHash,
  checks: { total: checks.length, passed: checks.filter((c) => c.pass).length, failed: failures.length },
  scenarios: {
    baseline: summarize(baseRep),
    g1Long: summarize(g1Long.report),
    g1Short: summarize(g1Short.report),
    g5Local70: summarize(g5Local.report),
    g5Early100: summarize(g5Early.report),
  },
  auditLocal: { scope: auditLocal.scope, verdict: auditLocal.verdict, rows: auditLocal.rows },
  auditEarly: { scope: auditEarly.scope, verdict: auditEarly.verdict, rows: auditEarly.rows },
  failures,
};

function summarize(r) {
  return {
    endReason: r.endReason,
    durationS: r.durationS,
    finalDistanceM: r.metrics.finalDistanceM,
    zeroToHundredS: r.metrics.zeroToHundredS,
    zeroToTwoHundredS: r.metrics.zeroToTwoHundredS,
    topSpeedKmh: r.metrics.topSpeedKmh,
    torqueBandShare: r.metrics.torqueBandShare,
    handCalcFirstKmh: Number(r.handCalcFirst.speedKmh.toFixed(2)),
    firstShift: r.shifts[0] ? { t: r.shifts[0].t, x: r.shifts[0].x, vKmh: r.shifts[0].vKmh } : null,
    shifts: r.shifts.map((s) => ({ from: s.fromGear, to: s.toGear, t: s.t, x: s.x, vKmh: s.vKmh, landingRpm: s.landingRpm })),
    redlineEvents: r.redlineEvents,
    markerSplits: r.markerSplits,
    segments: r.segments,
    invariant: r.invariant,
    acceptance: r.acceptance.items,
  };
}

writeFileSync(resolve(ROOT, 'reports/verify-report.json'), JSON.stringify(summary, null, 2), 'utf8');

const pinState = {
  activeStage: 6,
  result: 'early-cut',
  annotation: {
    xM: early.xM, speedKmh: early.speedKmh, rpm: early.rpm, remainingM: early.remainingM,
  },
  footer: `当次验证：场景③“末挡提前到达转速上限” · 事件位置 x=${early.xM} m · 输入 ${inputHash} · 调校 ${tuneHash}`,
};
writeFileSync(resolve(ROOT, 'reports/operation-map.svg'), `<?xml version="1.0" encoding="UTF-8"?>\n${operationMapSvg(pinState)}`, 'utf8');

writeFileSync(resolve(ROOT, 'reports/latest-result.json'), JSON.stringify({
  generatedAt: new Date().toISOString(),
  headline: '末挡提前到达转速上限（场景③，由 verify.mjs 用游戏逻辑引擎复现）',
  mapState: pinState,
  earlyRedline: early,
  auditScope: auditEarly.scope,
  reports: ['reports/verify-report.json', 'reports/operation-map.svg'],
}, null, 2), 'utf8');

console.log(`\n报告已写入 reports/verify-report.json`);
console.log(`操作图已写入 reports/operation-map.svg（图钉落在“末挡提前触顶”节点 x=${early.xM} m）`);
console.log(`核对结果：${summary.checks.passed}/${summary.checks.total} 通过`);
if (failures.length) {
  console.error('\n存在失败项：\n - ' + failures.join('\n - '));
  process.exit(1);
}
console.log('全部核对通过。');
