// 旧车型滑块调校（gear-ratio-tune@1，滑块百分比）→ 物理齿比（gear-ratio-tune@2）版本转换器。
// 纯逻辑、无 DOM 依赖：浏览器（迁移视图）与 Node（tools/migrate-verify.mjs / 单测）共用同一份实现。
//
// 两种换算来源：
//   factory-restore：按出厂齿比复原 —— ratio = minRatio + pct/100·(maxRatio−minRatio)，与轮径无关；
//   speed-curve：    依据旧车实测速度曲线反推 —— ratio = n·π·D / (60·i0·v)，保留换径后的真实总传动。
// 迁移遇换径轮胎：先用出厂轮径把滑块还原成厂家真实齿比（factory 基准），再应用现行胎径。
import { GEAR_COUNT, clamp, ratioFromPercent, percentFromRatio, speedForRpm, rpmForSpeed } from './engine.js';

export const TUNE_SCHEMA_V1 = 'gear-ratio-tune@1';
export const TUNE_SCHEMA_V2 = 'gear-ratio-tune@2';
export const MIGRATION_SCHEMA = 'gear-ratio-migration@1';

export const CONVERSION_SOURCES = Object.freeze({
  FACTORY: 'factory-restore',
  CURVE: 'speed-curve',
});

const NUM = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);

// ---------- 旧档（v1）完整性校验：缺字段场景在此显式报错，不产出半成品 ----------

export function validateLegacyTune(raw) {
  const errors = [];
  if (!raw || typeof raw !== 'object') {
    return { ok: false, errors: ['旧档不是 JSON 对象'] };
  }
  if (raw.schema !== TUNE_SCHEMA_V1) {
    errors.push(`schema 应为 ${TUNE_SCHEMA_V1}，实际为 ${JSON.stringify(raw.schema)}`);
  }
  if (typeof raw.carId !== 'string' || !raw.carId) errors.push('缺少 carId');
  const v = raw.vehicle;
  if (!v || typeof v !== 'object') {
    errors.push('缺少 vehicle 车辆常量块');
  } else {
    for (const key of ['wheelDiameterMm', 'finalDriveRatio', 'fuelCutRpm', 'shiftRpm', 'idleRpm']) {
      if (!Number.isFinite(NUM(v[key]))) errors.push(`vehicle.${key} 缺失或不是有限数值`);
    }
  }
  if (!Array.isArray(raw.gears) || raw.gears.length !== GEAR_COUNT) {
    errors.push(`gears 必须是含 ${GEAR_COUNT} 个挡位的数组`);
  } else {
    raw.gears.forEach((g, i) => {
      const tag = `第${i + 1}挡`;
      if (!g || typeof g !== 'object') { errors.push(`${tag} 不是对象`); return; }
      if (!Number.isFinite(NUM(g.sliderPercent))) errors.push(`${tag} 缺少 sliderPercent`);
      if (!Number.isFinite(NUM(g.minRatio))) errors.push(`${tag} 缺少 minRatio`);
      if (!Number.isFinite(NUM(g.maxRatio))) errors.push(`${tag} 缺少 maxRatio`);
      if (Number.isFinite(NUM(g.minRatio)) && Number.isFinite(NUM(g.maxRatio)) && !(g.minRatio < g.maxRatio)) {
        errors.push(`${tag} 区间非法：minRatio(${g.minRatio}) < maxRatio(${g.maxRatio}) 不成立`);
      }
      if (Number.isFinite(NUM(g.sliderPercent)) && (g.sliderPercent < 0 || g.sliderPercent > 100)) {
        errors.push(`${tag} sliderPercent=${g.sliderPercent} 越界（0–100）`);
      }
    });
  }
  if (raw.storage && raw.storage.mode !== 'slider-percent') {
    errors.push(`storage.mode 应为 slider-percent，实际为 ${JSON.stringify(raw.storage.mode)}`);
  }
  return { ok: errors.length === 0, errors };
}

// ---------- 速度曲线反推 ----------

// 由一组实测点 (rpm, wheelSpeedKmh) 与现行轮径反解物理齿比。
// i = n·π·D / (60·i0·v)；同一挡多个点取均值并给离散度。
export function ratioFromSpeedPoints(points, wheelDiameterMm, finalDrive) {
  if (!Array.isArray(points) || points.length === 0) {
    return { ok: false, error: '该挡没有实测速度曲线点', ratios: [] };
  }
  const D = wheelDiameterMm / 1000;
  const ratios = [];
  for (const p of points) {
    const rpm = NUM(p?.rpm);
    const kmh = NUM(p?.wheelSpeedKmh);
    if (!Number.isFinite(rpm) || !Number.isFinite(kmh) || kmh <= 0 || rpm <= 0) continue;
    const vMs = kmh / 3.6;
    ratios.push((rpm * Math.PI * D) / (60 * finalDrive * vMs));
  }
  if (!ratios.length) return { ok: false, error: '实测点字段缺失或非正值（rpm/wheelSpeedKmh）', ratios: [] };
  const mean = ratios.reduce((a, b) => a + b, 0) / ratios.length;
  const spread = Math.max(...ratios) - Math.min(...ratios);
  return { ok: true, mean, spread, ratios };
}

// 两组极限转速（正确 rpm 与误换单位的千转存储）分别反解：只有正确的单位解读能让各挡齿比落回出厂区间。
// 速度曲线按其记录的测量胎径反推（换径车的旧曲线测于出厂胎径）。
// 候选解读：as-stored（按原值）与 ×1000（千转还原为 rpm）。
export function detectRpmUnit(legacyTune, speedCurve) {
  const v = legacyTune.vehicle;
  const measureD = Number(speedCurve?.measuredWheelDiameterMm) || v.wheelDiameterMm;
  const gears = legacyTune.gears;
  const hypotheses = [
    { id: 'rpm', label: 'rpm（原值即每分钟转数）', factor: 1 },
    { id: 'kilo-rpm-stored', label: '字段按千转存储，×1000 还原为 rpm', factor: 1000 },
  ];
  const perGear = gears.map((g, i) => {
    const pts = speedCurve?.gears?.find((x) => x.gear === i + 1)?.points ?? [];
    const factoryRatio = ratioFromPercent(g.sliderPercent, g.minRatio, g.maxRatio);
    const row = { gear: i + 1, candidates: {} };
    for (const h of hypotheses) {
      const scaled = pts.map((p) => ({ rpm: NUM(p.rpm) * h.factor, wheelSpeedKmh: NUM(p.wheelSpeedKmh) }));
      const r = ratioFromSpeedPoints(scaled, measureD, v.finalDriveRatio);
      const inRange = r.ok && r.mean >= g.minRatio - 1e-9 && r.mean <= g.maxRatio + 1e-9;
      const relError = r.ok ? Math.abs(r.mean - factoryRatio) / factoryRatio : Infinity;
      row.candidates[h.id] = {
        ok: r.ok,
        ratio: r.ok ? Number(r.mean.toFixed(6)) : null,
        inFactoryRange: inRange,
        // 正确单位反解齿比贴近出厂齿比；误换单位会偏出三个数量级
        relErrorToFactory: r.ok ? Number(relError.toFixed(6)) : null,
      };
    }
    return row;
  });
  const score = (id) => perGear.filter((row) => row.candidates[id]?.inFactoryRange).length;
  const scores = Object.fromEntries(hypotheses.map((h) => [h.id, score(h.id)]));
  // 正确单位：全部五挡落回出厂区间；误换单位：没有任何挡位落回区间
  let unit = 'unknown';
  if (scores.rpm === GEAR_COUNT && scores['kilo-rpm-stored'] === 0) unit = 'rpm';
  else if (scores['kilo-rpm-stored'] === GEAR_COUNT && scores.rpm === 0) unit = 'kilo-rpm-stored';
  return {
    unit,
    scores,
    perGear,
    note:
      unit === 'rpm'
        ? '两组极限转速中仅“原值即 rpm”解读让五挡反解齿比全部落回出厂区间，单位未误换。'
        : unit === 'kilo-rpm-stored'
          ? '仅“×1000 还原”解读落回区间：转速字段按千转存储（7200 记为 7.2），存在单位误换。'
          : '两种解读都无法让全部挡位落回出厂区间，需人工核对速度曲线。',
  };
}

// ---------- 主转换：v1 滑块档 → v2 物理齿比档 ----------

export function migrateTune(legacyRaw, options = {}) {
  const validation = validateLegacyTune(legacyRaw);
  if (!validation.ok) {
    return { ok: false, errors: validation.errors, tune: null, report: null };
  }
  const source = options.source === CONVERSION_SOURCES.CURVE ? CONVERSION_SOURCES.CURVE : CONVERSION_SOURCES.FACTORY;
  const speedCurve = options.speedCurve ?? null;
  const legacy = JSON.parse(JSON.stringify(legacyRaw));
  const veh = legacy.vehicle;

  // 轮径基准：换径车先还原出厂滑块基准（factoryWheelDiameterMm），再套用现行胎径。
  const factoryWheelDiameterMm = NUM(legacy.factoryWheelDiameterMm) || veh.wheelDiameterMm;
  const currentWheelDiameterMm = veh.wheelDiameterMm;
  const wheelResized = Math.abs(factoryWheelDiameterMm - currentWheelDiameterMm) > 1e-9;
  // 速度曲线的测量胎径：换径车的旧曲线测于出厂胎径；缺省退回现行胎径。
  const measuredWheelDiameterMm = Number(speedCurve?.measuredWheelDiameterMm) || currentWheelDiameterMm;

  let unitCheck = null;
  if (speedCurve) unitCheck = detectRpmUnit(legacy, speedCurve);

  const gearRows = [];
  const errors = [];
  const newGears = legacy.gears.map((g, i) => {
    const factoryRatio = ratioFromPercent(g.sliderPercent, g.minRatio, g.maxRatio);
    let ratio = factoryRatio;
    let conversionError = 0;
    let curveSpread = null;
    let curvePoints = 0;
    let basis = CONVERSION_SOURCES.FACTORY;

    if (source === CONVERSION_SOURCES.CURVE) {
      const pts = speedCurve?.gears?.find((x) => x.gear === i + 1)?.points;
      const derived = ratioFromSpeedPoints(pts, measuredWheelDiameterMm, veh.finalDriveRatio);
      if (!derived.ok) {
        errors.push(`${g.name ?? `第${i + 1}挡`} 速度曲线反推失败：${derived.error}；该挡回退出厂齿比`);
        ratio = factoryRatio;
        basis = CONVERSION_SOURCES.FACTORY;
      } else {
        ratio = derived.mean;
        basis = CONVERSION_SOURCES.CURVE;
        curveSpread = Number(derived.spread.toFixed(6));
        curvePoints = derived.ratios.length;
        conversionError = ratio - factoryRatio;
      }
    }

    // 换算误差（相对厂家真实齿比基准），曲线模式还给出是否仍落在出厂区间。
    const relErrorPct = factoryRatio !== 0 ? (conversionError / factoryRatio) * 100 : 0;
    const withinFactoryRange = ratio >= g.minRatio - 1e-9 && ratio <= g.maxRatio + 1e-9;
    gearRows.push({
      gear: i + 1,
      name: g.name ?? `第${i + 1}挡`,
      sliderPercent: g.sliderPercent,
      originalMinRatio: g.minRatio,
      originalMaxRatio: g.maxRatio,
      originalRange: [g.minRatio, g.maxRatio],
      factoryRatio: Number(factoryRatio.toFixed(6)),
      physicalRatio: Number(ratio.toFixed(6)),
      basis,
      conversionError: Number(conversionError.toFixed(6)),
      conversionErrorPct: Number(relErrorPct.toFixed(4)),
      withinFactoryRange,
      curveSpread,
      curvePoints,
      // 旧滑块换算回的百分比（仅作迁移留痕，v2 不再以它为存储量）
      equivalentPercent: Number(percentFromRatio(factoryRatio, g.minRatio, g.maxRatio).toFixed(4)),
    });

    return {
      gear: i + 1,
      name: g.name ?? `第${i + 1}挡`,
      ratio: Number(ratio.toFixed(6)),
      // v2 只存物理齿比；旧滑块区间降为迁移留痕，不再参与运行时映射
      legacy: {
        storageMode: 'slider-percent@1',
        sliderPercent: g.sliderPercent,
        minRatio: g.minRatio,
        maxRatio: g.maxRatio,
        factoryRatio: Number(factoryRatio.toFixed(6)),
        rangeNote: g.rangeNote ?? null,
      },
    };
  });

  const tune = {
    schema: TUNE_SCHEMA_V2,
    carId: legacy.carId,
    carName: legacy.carName ?? legacy.carId,
    description: `由 ${TUNE_SCHEMA_V1} 经版本转换器迁移：物理齿比为唯一存储量（来源 ${source}）。`,
    storage: {
      mode: 'physical-ratio',
      formula: '运行时直接读取 gears[].ratio；不再做滑块百分比映射',
    },
    vehicle: { ...legacy.vehicle },
    engineTorqueCurveNm: legacy.engineTorqueCurveNm,
    torqueBandRpm: legacy.torqueBandRpm,
    shiftLandingBandRpm: legacy.shiftLandingBandRpm,
    gears: newGears,
    acceptance: legacy.acceptance ? { ...legacy.acceptance } : undefined,
    migration: {
      schema: MIGRATION_SCHEMA,
      convertedFrom: TUNE_SCHEMA_V1,
      source,
      convertedAt: new Date().toISOString(),
      wheel: {
        factoryWheelDiameterMm,
        currentWheelDiameterMm,
        measuredWheelDiameterMm,
        resized: wheelResized,
        policy: '换径车先按出厂轮径把滑块还原为厂家真实齿比，再把现行胎径写入 vehicle.wheelDiameterMm；速度曲线按其测量胎径反推',
      },
      unitCheck,
      gearRows,
      errors,
    },
  };
  if (tune.acceptance === undefined) delete tune.acceptance;

  const report = buildMigrationReport(tune, gearRows, { source, wheelResized, factoryWheelDiameterMm, currentWheelDiameterMm, measuredWheelDiameterMm, unitCheck, errors });
  return { ok: errors.length === 0, errors, tune, report };
}

function buildMigrationReport(tune, gearRows, ctx) {
  const maxAbsError = Math.max(...gearRows.map((r) => Math.abs(r.conversionError)));
  const maxRelErrorPct = Math.max(...gearRows.map((r) => Math.abs(r.conversionErrorPct)));
  const allInRange = gearRows.every((r) => r.withinFactoryRange);
  return {
    schema: MIGRATION_SCHEMA,
    carId: tune.carId,
    source: ctx.source,
    wheel: {
      factoryWheelDiameterMm: ctx.factoryWheelDiameterMm,
      currentWheelDiameterMm: ctx.currentWheelDiameterMm,
      measuredWheelDiameterMm: ctx.measuredWheelDiameterMm,
      resized: ctx.wheelResized,
    },
    unitCheck: ctx.unitCheck,
    gears: gearRows,
    summary: {
      gearCount: gearRows.length,
      maxAbsError: Number(maxAbsError.toFixed(6)),
      maxRelErrorPct: Number(maxRelErrorPct.toFixed(4)),
      allPhysicalRatiosInFactoryRange: allInRange,
      curveBasisCount: gearRows.filter((r) => r.basis === CONVERSION_SOURCES.CURVE).length,
      factoryBasisCount: gearRows.filter((r) => r.basis === CONVERSION_SOURCES.FACTORY).length,
    },
    errors: ctx.errors,
  };
}

// ---------- 固定油门虚拟赛道裁决：用换挡前后轮速与齿比来源判断是否接受转换 ----------

// 给定迁移前后两份 tune（同一份可复现输入），比对各挡断油轮速与换挡落点。
export function adjudgeConversion(beforeTune, afterTune, beforeReport, afterReport, options = {}) {
  const wheelTolerancePct = options.wheelTolerancePct ?? 2.0;
  const rows = [];
  for (let i = 0; i < GEAR_COUNT; i++) {
    // 各挡极速由轮径独立核对：v_top(i) = n断油·πD / (60·i·i0)
    const beforeTop = speedForRpm(
      beforeTune.vehicle.fuelCutRpm,
      beforeTune.gears[i].ratio,
      beforeTune.vehicle.finalDriveRatio,
      beforeTune.vehicle.wheelDiameterMm,
    ) * 3.6;
    const afterTop = speedForRpm(
      afterTune.vehicle.fuelCutRpm,
      afterTune.gears[i].ratio,
      afterTune.vehicle.finalDriveRatio,
      afterTune.vehicle.wheelDiameterMm,
    ) * 3.6;
    const bShift = beforeReport.shifts.find((s) => s.fromGear === i + 1) ?? null;
    const aShift = afterReport.shifts.find((s) => s.fromGear === i + 1) ?? null;
    const wheelSpeedDeltaPct = beforeTop !== 0 ? ((afterTop - beforeTop) / beforeTop) * 100 : 0;
    rows.push({
      gear: i + 1,
      beforeRatio: beforeTune.gears[i].ratio,
      afterRatio: afterTune.gears[i].ratio,
      beforeRedlineKmh: Number(beforeTop.toFixed(3)),
      afterRedlineKmh: Number(afterTop.toFixed(3)),
      redlineSpeedDeltaPct: Number(wheelSpeedDeltaPct.toFixed(4)),
      beforeShift: bShift ? { x: bShift.x, vKmh: bShift.vKmh, landingRpm: bShift.landingRpm } : null,
      afterShift: aShift ? { x: aShift.x, vKmh: aShift.vKmh, landingRpm: aShift.landingRpm } : null,
      landingChanged: bShift && aShift ? Math.abs(bShift.landingRpm - aShift.landingRpm) > 1e-9 : false,
    });
  }
  const invariantAfter = afterReport.invariant;
  const invariantBefore = beforeReport.invariant;
  const accepted = invariantAfter.pass && Math.max(...rows.map((r) => Math.abs(r.redlineSpeedDeltaPct))) <= wheelTolerancePct;
  return {
    schema: 'gear-conversion-adjudgement@1',
    source: afterTune.migration?.source ?? 'unknown',
    wheelTolerancePct,
    rows,
    maxRedlineSpeedDeltaPct: Number(Math.max(...rows.map((r) => Math.abs(r.redlineSpeedDeltaPct))).toFixed(4)),
    invariantBefore: { pass: invariantBefore.pass, maxResidualRpm: invariantBefore.maxResidualRpm },
    invariantAfter: { pass: invariantAfter.pass, maxResidualRpm: invariantAfter.maxResidualRpm },
    accepted,
    reason: accepted
      ? '固定油门赛道上换挡前后轮速差在容差内，且迁移后轮速—引擎转速仍满足当前物理齿比。'
      : '存在断油轮速差超容差或交点不变量失败的挡位，拒绝本次转换。',
  };
}

// 同一条驾驶输入重跑两份调校，沿赛道找转速—车速交点变化最大的位置（同 x、同挡比 rpm 差）。
export function maxIntersectionChange(beforeReport, afterReport) {
  const byKey = (rep) => {
    const map = new Map();
    for (const p of rep.samples) map.set(`${p.gear}@${p.x.toFixed(3)}`, p);
    return map;
  };
  const a = byKey(beforeReport);
  let worst = null;
  for (const pb of beforeReport.samples) {
    const pa = a.get(`${pb.gear}@${pb.x.toFixed(3)}`);
    const pc = afterReport.samples.find((q) => q.gear === pb.gear && Math.abs(q.x - pb.x) < 0.05);
    if (!pa || !pc) continue;
    const dRpm = Math.abs(pc.rpm - pb.rpm);
    const dV = Math.abs(pc.v - pb.v) * 3.6;
    if (!worst || dRpm > worst.deltaRpm) {
      worst = {
        xM: Number(pb.x.toFixed(3)),
        tS: Number(pb.t.toFixed(3)),
        gear: pb.gear,
        beforeRpm: pb.rpm,
        afterRpm: pc.rpm,
        deltaRpm: Number(dRpm.toFixed(3)),
        beforeSpeedKmh: Number((pb.v * 3.6).toFixed(3)),
        afterSpeedKmh: Number((pc.v * 3.6).toFixed(3)),
        deltaSpeedKmh: Number(dV.toFixed(3)),
      };
    }
  }
  return worst;
}

// 适用性检验：以厂家真实齿比为参照，各挡实测极速约束下，曲线反推齿比相对出厂基准的偏差与适用边界。
export function curveApplicability(legacyTune, speedCurve, tolerancePct = 5) {
  const v = legacyTune.vehicle;
  const factoryD = (NUM(legacyTune.factoryWheelDiameterMm) || v.wheelDiameterMm) / 1000;
  const measureD = Number(speedCurve?.measuredWheelDiameterMm) || v.wheelDiameterMm;
  return legacyTune.gears.map((g, i) => {
    const pts = speedCurve?.gears?.find((x) => x.gear === i + 1)?.points ?? [];
    const redlinePoint = pts.find((p) => Math.abs(NUM(p.rpm) - v.fuelCutRpm) < 1) ?? pts[pts.length - 1];
    const factoryRatio = ratioFromPercent(g.sliderPercent, g.minRatio, g.maxRatio);
    const derived = ratioFromSpeedPoints(pts, measureD, v.finalDriveRatio);
    // 用出厂轮径核算厂家基准下该挡实测极速，作为独立核对量
    const factoryTopKmh = speedForRpm(v.fuelCutRpm, factoryRatio, v.finalDriveRatio, factoryD * 1000) * 3.6;
    const relPct = derived.ok ? ((derived.mean - factoryRatio) / factoryRatio) * 100 : NaN;
    return {
      gear: i + 1,
      factoryRatio: Number(factoryRatio.toFixed(6)),
      curveRatio: derived.ok ? Number(derived.mean.toFixed(6)) : null,
      factoryRedlineTopKmh: Number(factoryTopKmh.toFixed(3)),
      measuredRedlineKmh: redlinePoint ? Number(NUM(redlinePoint.wheelSpeedKmh).toFixed(3)) : null,
      relativeErrorPct: Number(relPct.toFixed(4)),
      withinTolerance: Number.isFinite(relPct) && Math.abs(relPct) <= tolerancePct,
      tolerancePct,
      applicable: derived.ok && Math.abs(relPct) <= tolerancePct,
    };
  });
}

// 末挡提前触顶时仍须满足当前齿比：核对断油事件车速与手算末挡极速。
export function verifyFinalGearCut(tune, report) {
  const ev = report.redlineEvents.find((e) => e.kind === 'fuel-cut' && e.gear === GEAR_COUNT) ?? null;
  const hand = speedForRpm(
    tune.vehicle.fuelCutRpm,
    tune.gears[GEAR_COUNT - 1].ratio,
    tune.vehicle.finalDriveRatio,
    tune.vehicle.wheelDiameterMm,
  ) * 3.6;
  if (!ev) {
    return { hasEarlyCut: false, pass: true, detail: '本轮末挡未提前触顶，无需专项核对。' };
  }
  const delta = Math.abs(ev.vKmh - hand);
  const relPct = hand !== 0 ? (delta / hand) * 100 : 0;
  // 同时复算该点引擎转速，确认 n = v·60·i·i0/(πD)
  const rpmCheck = rpmForSpeed(ev.vKmh / 3.6, tune.gears[GEAR_COUNT - 1].ratio, tune.vehicle.finalDriveRatio, tune.vehicle.wheelDiameterMm);
  return {
    hasEarlyCut: true,
    xM: ev.x,
    tS: ev.t,
    measuredSpeedKmh: ev.vKmh,
    handCalcSpeedKmh: Number(hand.toFixed(3)),
    deltaKmh: Number(delta.toFixed(4)),
    relativeErrorPct: Number(relPct.toFixed(4)),
    recomputedRpm: Number(rpmCheck.toFixed(3)),
    eventRpm: ev.rpm,
    rpmResidual: Number(Math.abs(rpmCheck - ev.rpm).toFixed(4)),
    pass: relPct < 1 && Math.abs(rpmCheck - ev.rpm) < 1,
    detail: `末挡在 x=${ev.x} m 触顶：实测 ${ev.vKmh} km/h，手算 ${hand.toFixed(2)} km/h；复算转速 ${rpmCheck.toFixed(1)} rpm（事件 ${ev.rpm}）。`,
  };
}

export function clampPercent(v) {
  return clamp(Number(v) || 0, 0, 100);
}
