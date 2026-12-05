// 五挡传动比编辑 · 核心仿真引擎（纯逻辑，无 DOM 依赖）
// 浏览器 ESM 与 Node 验证脚本共用同一份实现，保证画面与核对脚本结果一致。

export const GEAR_COUNT = 5;
export const ENGINE_SCHEMA = 'gear-engine@1';

const G = 9.81;

export function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

export function lerp(a, b, t) {
  return a + (b - a) * t;
}

// ---------- 滑块百分比 <-> 实际齿比 ----------

export function ratioFromPercent(percent, minRatio, maxRatio) {
  const p = clamp(Number(percent) || 0, 0, 100);
  return minRatio + (p / 100) * (maxRatio - minRatio);
}

export function percentFromRatio(ratio, minRatio, maxRatio) {
  return clamp(((ratio - minRatio) / (maxRatio - minRatio)) * 100, 0, 100);
}

// 由调校文件构造运行时参数。
// v1（gear-ratio-tune@1）：滑块百分比补算每挡实际齿比；
// v2（gear-ratio-tune@2）：物理齿比为唯一存储量，直接读取 gears[].ratio，旧滑块区间仅作留痕。
export function normalizeTune(raw) {
  const tune = structuredCloneSafe(raw);
  if (tune.schema === 'gear-ratio-tune@2') {
    tune.gears = tune.gears.map((g) => {
      const ratio = typeof g.ratio === 'number' && Number.isFinite(g.ratio) && g.ratio > 0
        ? g.ratio
        : (g.legacy ? ratioFromPercent(g.legacy.sliderPercent, g.legacy.minRatio, g.legacy.maxRatio) : NaN);
      return { ...g, ratio };
    });
    return tune;
  }
  tune.gears = tune.gears.map((g) => {
    const ratio =
      typeof g.ratio === 'number' && Math.abs(ratioFromPercent(g.sliderPercent, g.minRatio, g.maxRatio) - g.ratio) < 1e-6
        ? g.ratio
        : ratioFromPercent(g.sliderPercent, g.minRatio, g.maxRatio);
    return { ...g, ratio };
  });
  return tune;
}

function structuredCloneSafe(obj) {
  return JSON.parse(JSON.stringify(obj));
}

export function cloneTune(tune) {
  return JSON.parse(JSON.stringify(tune));
}

// ---------- 转速 / 车速 / 齿比 关系 ----------
// 车轮转速(rpm) = v(m/s) * 60 / (2πr) = v * 60 / (πD)
// 引擎转速 = 车轮转速 * 各挡齿比 * 末级传动比
export function rpmForSpeed(speedMps, gearRatio, finalDrive, wheelDiameterMm) {
  const D = wheelDiameterMm / 1000;
  return (speedMps * 60 * gearRatio * finalDrive) / (Math.PI * D);
}

export function speedForRpm(rpm, gearRatio, finalDrive, wheelDiameterMm) {
  const D = wheelDiameterMm / 1000;
  return (rpm * Math.PI * D) / (60 * gearRatio * finalDrive);
}

// 手算一挡极速：轮径 D、末级传动 i0、断油转速 nCut
export function handCalcGearTopSpeed(tune, gearIndex = 0, rpm = tune.vehicle.fuelCutRpm) {
  const vMs = speedForRpm(
    rpm,
    tune.gears[gearIndex].ratio,
    tune.vehicle.finalDriveRatio,
    tune.vehicle.wheelDiameterMm
  );
  return {
    gear: gearIndex + 1,
    rpm,
    wheelDiameterMm: tune.vehicle.wheelDiameterMm,
    finalDrive: tune.vehicle.finalDriveRatio,
    gearRatio: tune.gears[gearIndex].ratio,
    totalRatio: tune.gears[gearIndex].ratio * tune.vehicle.finalDriveRatio,
    speedMs: vMs,
    speedKmh: vMs * 3.6,
    formula: `v${gearIndex + 1} = n断油 × π × D / (60 × i${gearIndex + 1} × i0)`,
    substitution: `${rpm} × π × ${(tune.vehicle.wheelDiameterMm / 1000).toFixed(3)} / (60 × ${tune.gears[gearIndex].ratio.toFixed(4)} × ${tune.vehicle.finalDriveRatio})`,
  };
}

export function gearRedlineSpeedTable(tune, rpm = tune.vehicle.shiftRpm) {
  return tune.gears.map((g, i) => {
    const h = handCalcGearTopSpeed(tune, i, rpm);
    return { gear: i + 1, ratio: g.ratio, speedKmh: h.speedKmh, speedMs: h.speedMs };
  });
}

// ---------- 发动机工作区（外特性扭矩曲线，线性插值） ----------

export function torqueAtRpm(tune, rpm) {
  const curve = tune.engineTorqueCurveNm;
  if (rpm <= curve[0][0]) return curve[0][1];
  const last = curve[curve.length - 1];
  if (rpm >= last[0]) return last[1];
  for (let i = 0; i < curve.length - 1; i++) {
    const [r0, t0] = curve[i];
    const [r1, t1] = curve[i + 1];
    if (rpm >= r0 && rpm <= r1) {
      return lerp(t0, t1, (rpm - r0) / (r1 - r0));
    }
  }
  return last[1];
}

export function peakTorque(tune) {
  return Math.max(...tune.engineTorqueCurveNm.map((p) => p[1]));
}

// ---------- 踏板输入（关键帧线性插值，完全确定） ----------

export function pedalAt(input, t) {
  const kfs = input.pedal.keyframes;
  if (t <= kfs[0].t) return kfs[0].pedal;
  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i];
    const b = kfs[i + 1];
    if (t >= a.t && t <= b.t) {
      const u = b.t === a.t ? 0 : (t - a.t) / (b.t - a.t);
      return lerp(a.pedal, b.pedal, u);
    }
  }
  return kfs[kfs.length - 1].pedal;
}

// ---------- 运行状态与游戏逻辑推进 ----------

export function createRun(tune, input, options = {}) {
  const v = tune.vehicle;
  return {
    tuneId: tune.carId,
    inputName: input.name,
    dt: input.fixedDtS,
    t: 0,
    x: 0,
    v: input.startSpeedMps ?? 0,
    gear: (input.shift.initGear ?? 1) - 1, // 0-based
    rpm: v.idleRpm,
    throttle: 0,
    phase: 'running', // running | shifting | finished
    shiftTimer: 0,
    shiftingFrom: null,
    shiftingTo: null,
    fuelCutActive: false,
    fuelCutHit: false,
    finished: false,
    endReason: null,
    samples: [],
    shifts: [],
    redlineEvents: [],
    markerCrossings: (input.routeMarkersM ?? [0])[0] === 0 ? [{ markerM: 0, t: 0, vKmh: 0 }] : [],
    _nextMarkerIndex: (input.routeMarkersM ?? [0])[0] === 0 ? 1 : 0,
    options,
  };
}

function pushSample(run, extra = {}) {
  const tune = run._tune;
  const g = run.gear;
  const ratio = tune.gears[g].ratio;
  const gearedRpm = rpmForSpeed(run.v, ratio, tune.vehicle.finalDriveRatio, tune.vehicle.wheelDiameterMm);
  const locked = gearedRpm >= tune.vehicle.idleRpm;
  run.samples.push({
    t: Number(run.t.toFixed(6)),
    x: Number(run.x.toFixed(4)),
    v: Number(run.v.toFixed(6)),
    rpm: Number(run.rpm.toFixed(2)),
    gearedRpm: Number(gearedRpm.toFixed(2)),
    gear: g + 1,
    throttle: Number(run.throttle.toFixed(3)),
    phase: run.phase,
    clutchSlip: !locked,
    fuelCut: run.fuelCutActive,
    ...extra,
  });
}

// 推进一个固定步长；返回本步产生的事件列表
export function stepRun(run, tune, input) {
  if (run.finished) return [];
  run._tune = tune;
  const veh = tune.vehicle;
  const dt = input.fixedDtS;
  const events = [];

  const tBefore = run.t;
  const xBefore = run.x;
  const vBefore = run.v;
  const rpmBefore = run.rpm;
  const gearBefore = run.gear;

  run.throttle = pedalAt(input, run.t);

  // ---- 换挡间隙：游戏逻辑切断驱动，时间继续推进，转速按当前啮合挡位关系显示 ----
  if (run.phase === 'shifting') {
    run.shiftTimer -= dt;
    run.t = tBefore + dt;
    const gapFactor = input.shift.driveTorqueFactorDuringShift ?? 0;
    let ratio = tune.gears[run.gear].ratio;
    run.rpm = Math.max(veh.idleRpm, rpmForSpeed(run.v, ratio, veh.finalDriveRatio, veh.wheelDiameterMm));
    integrateForces(run, tune, input, dt, gapFactor);
    if (run.shiftTimer <= 0) {
      run.gear = run.shiftingTo - 1;
      run.phase = 'running';
      run.shiftTimer = 0;
      events.push({ type: 'shift-complete', gear: run.gear + 1, t: run.t });
    }
    ratio = tune.gears[run.gear].ratio;
    run.rpm = Math.max(veh.idleRpm, rpmForSpeed(run.v, ratio, veh.finalDriveRatio, veh.wheelDiameterMm));
    pushSample(run);
    checkMarkerCrossings(run, input);
    checkRouteEnd(run, input, events);
    return events;
  }

  // ---- 正常行驶：发动机工作区 -> 扭矩 -> 轮端力 -> 动力学 ----
  const ratio = tune.gears[run.gear].ratio;
  run.rpm = Math.max(veh.idleRpm, rpmForSpeed(run.v, ratio, veh.finalDriveRatio, veh.wheelDiameterMm));

  const torqueFactor = run.fuelCutActive ? 0 : run.throttle;
  integrateForces(run, tune, input, dt, torqueFactor);
  run.t = tBefore + dt;

  // 积分后用新车速重算转速，保证交点严格落在当前齿比线上
  const newRatio = tune.gears[run.gear].ratio;
  run.rpm = Math.max(veh.idleRpm, rpmForSpeed(run.v, newRatio, veh.finalDriveRatio, veh.wheelDiameterMm));

  // ---- 升挡判定（游戏逻辑推进五挡齿轮组），阈值穿越做线性插值记录落点 ----
  if (run.gear < GEAR_COUNT - 1 && rpmBefore < veh.shiftRpm && run.rpm >= veh.shiftRpm) {
    const alpha = (veh.shiftRpm - rpmBefore) / Math.max(1e-9, run.rpm - rpmBefore);
    const cross = {
      t: lerp(tBefore, run.t, alpha),
      x: lerp(xBefore, run.x, alpha),
      v: lerp(vBefore, run.v, alpha),
      rpm: veh.shiftRpm,
    };
    const fromGear = run.gear + 1;
    const toGear = fromGear + 1;
    const landingRpm = rpmForSpeed(cross.v, tune.gears[toGear - 1].ratio, veh.finalDriveRatio, veh.wheelDiameterMm);
    const rec = {
      id: run.shifts.length + 1,
      fromGear,
      toGear,
      t: Number(cross.t.toFixed(4)),
      x: Number(cross.x.toFixed(3)),
      v: Number(cross.v.toFixed(5)),
      vKmh: Number((cross.v * 3.6).toFixed(2)),
      rpm: veh.shiftRpm,
      landingRpm: Number(landingRpm.toFixed(1)),
      shiftDurationS: input.shift.shiftDurationS,
    };
    run.shifts.push(rec);
    const redEv = makeRedlineEvent(run, tune, 'upshift-limit', veh.shiftRpm, cross, fromGear);
    run.redlineEvents.push(redEv);
    run.phase = 'shifting';
    run.shiftTimer = input.shift.shiftDurationS;
    run.shiftingFrom = fromGear;
    run.shiftingTo = toGear;
    events.push({ type: 'shift-request', ...rec });
  } else if (run.gear === GEAR_COUNT - 1) {
    // 末挡无挡可升：到达断油转速上限即记录“末挡提前触顶”的路线位置（带恢复迟滞）
    if (!run.fuelCutActive && rpmBefore < veh.fuelCutRpm && run.rpm >= veh.fuelCutRpm) {
      run.fuelCutActive = true;
      if (!run.fuelCutHit) {
        run.fuelCutHit = true;
        const cross = crossingAtThreshold(rpmBefore, run.rpm, veh.fuelCutRpm, tBefore, run.t, xBefore, run.x, vBefore, run.v);
        const ev = makeRedlineEvent(run, tune, 'fuel-cut', veh.fuelCutRpm, cross, GEAR_COUNT);
        run.redlineEvents.push(ev);
        events.push({ type: 'fuel-cut', ...ev });
      }
    } else if (run.fuelCutActive && run.rpm < veh.fuelCutRecoveryRpm) {
      run.fuelCutActive = false;
    }
  }

  pushSample(run);
  checkMarkerCrossings(run, input);
  checkRouteEnd(run, input, events);
  return events;
}

function integrateForces(run, tune, input, dt, throttleFactor) {
  const veh = tune.vehicle;
  const wheelRadius = veh.wheelDiameterMm / 2000; // mm -> m, 直径/2
  const ratio = tune.gears[run.gear].ratio;
  const engineTorque = torqueAtRpm(tune, run.rpm);
  const driveForce = (engineTorque * throttleFactor * ratio * veh.finalDriveRatio * veh.drivetrainEfficiency) / wheelRadius;
  const rollResistance = veh.rollingResistanceCoefficient * tune.vehicle.massKg * G;
  const aeroDrag = 0.5 * veh.airDensityKgM3 * veh.aerodynamicDragAreaM2 * run.v * run.v;
  const resistance = rollResistance + aeroDrag;
  const accel = (driveForce - resistance) / veh.massKg;
  const vNew = Math.max(0, run.v + accel * dt);
  run.x += ((run.v + vNew) / 2) * dt;
  run.v = vNew;
}

function crossingAtThreshold(rpm0, rpm1, threshold, t0, t1, x0, x1, v0, v1) {
  const alpha = clamp((threshold - rpm0) / Math.max(1e-9, rpm1 - rpm0), 0, 1);
  return {
    t: lerp(t0, t1, alpha),
    x: lerp(x0, x1, alpha),
    v: lerp(v0, v1, alpha),
    rpm: threshold,
  };
}

function makeRedlineEvent(run, tune, kind, rpm, cross, gear = run.gear + 1) {
  return {
    kind,
    gear,
    rpm: Number(rpm.toFixed(0)),
    t: Number(cross.t.toFixed(4)),
    x: Number(cross.x.toFixed(3)),
    v: Number(cross.v.toFixed(5)),
    vKmh: Number((cross.v * 3.6).toFixed(2)),
  };
}

function checkMarkerCrossings(run, input) {
  const markers = input.routeMarkersM ?? [0];
  while (run._nextMarkerIndex < markers.length && run.x >= markers[run._nextMarkerIndex]) {
    const m = markers[run._nextMarkerIndex];
    // 用最后两个样本线性插值得到过标时刻/车速
    const n = run.samples.length;
    let crossT = run.t;
    let crossV = run.v;
    if (n >= 2) {
      const a = run.samples[n - 2];
      const b = run.samples[n - 1];
      if (b.x !== a.x && m >= a.x && m <= b.x) {
        const u = (m - a.x) / (b.x - a.x);
        crossT = lerp(a.t, b.t, u);
        crossV = lerp(a.v, b.v, u);
      }
    }
    run.markerCrossings.push({
      markerM: m,
      t: Number(crossT.toFixed(4)),
      vKmh: Number((crossV * 3.6).toFixed(2)),
    });
    run._nextMarkerIndex += 1;
  }
}

function checkRouteEnd(run, input, events) {
  if (run.finished) return;
  if (run.x >= input.trackLengthM) {
    run.finished = true;
    run.endReason = 'track-end';
    events.push({ type: 'finish', reason: run.endReason, t: run.t, x: run.x });
  } else if (run.t >= input.maxTimeS) {
    run.finished = true;
    run.endReason = 'time-limit';
    events.push({ type: 'finish', reason: run.endReason, t: run.t, x: run.x });
  }
}

// 一次性跑完整段（验证脚本 / 基线报告 / 图表预演）
export function runToEnd(tune, input, options = {}) {
  const run = createRun(tune, input, options);
  let guard = 0;
  const maxSteps = Math.ceil(input.maxTimeS / input.fixedDtS) + 1000;
  while (!run.finished && guard < maxSteps) {
    stepRun(run, tune, input);
    guard += 1;
  }
  if (!run.finished) {
    run.finished = true;
    run.endReason = 'step-guard';
  }
  return buildReport(run, tune, input);
}

// ---------- 报告：换挡记录 / 计时分段 / 指标 / 验收 ----------

export function buildReport(run, tune, input) {
  const segments = buildSegments(run);
  const metrics = computeMetrics(run, tune, input, segments);
  const invariant = checkIntersectionInvariant(run, tune);
  const hand1 = handCalcGearTopSpeed(tune, 0);
  const firstShift = run.shifts[0] ?? null;
  const acceptance = evaluateAcceptance(tune, run, metrics, invariant, hand1, firstShift);
  return {
    schema: 'gear-run-report@1',
    id: `run-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`,
    createdAt: new Date().toISOString(),
    carId: tune.carId,
    inputName: input.name,
    inputSeed: input.seed,
    endReason: run.endReason,
    durationS: Number(run.t.toFixed(3)),
    trackLengthM: input.trackLengthM,
    tuneSnapshot: {
      carId: tune.carId,
      vehicle: tune.vehicle,
      gears: tune.gears.map((g) => ({
        gear: g.gear,
        name: g.name,
        sliderPercent: g.sliderPercent,
        minRatio: g.minRatio,
        maxRatio: g.maxRatio,
        ratio: g.ratio,
      })),
    },
    shifts: run.shifts.map((s) => ({ ...s })),
    redlineEvents: run.redlineEvents.map((e) => ({ ...e })),
    markerSplits: run.markerCrossings.map((m) => ({ ...m })),
    segments,
    metrics,
    invariant,
    handCalcFirst: {
      ...hand1,
      firstShiftSpeedKmh: firstShift ? firstShift.vKmh : null,
      firstShiftXm: firstShift ? firstShift.x : null,
      deltaPct:
        firstShift && hand1.speedKmh > 0
          ? Number((((firstShift.vKmh - hand1.speedKmh) / hand1.speedKmh) * 100).toFixed(3))
          : null,
    },
    acceptance,
    samples: run.samples,
  };
}

function buildSegments(run) {
  const segs = [];
  for (let g = 0; g < GEAR_COUNT; g++) {
    const inShift = run.shifts.find((s) => s.fromGear === g + 1);
    // 段起点：一挡从 t=0；其余挡从进入该挡的换挡记录（用换挡时刻+换挡时长近似接入时刻）
    const prevShift = g === 0 ? null : run.shifts.find((s) => s.toGear === g + 1);
    const startT = g === 0 ? 0 : prevShift.t + prevShift.shiftDurationS;
    const endT = inShift ? inShift.t : run.t;
    const startX = g === 0 ? 0 : prevShift ? prevShift.x : 0;
    const endX = inShift ? inShift.x : run.x;
    const samples = run.samples.filter((s) => s.gear === g + 1 && s.t >= startT - 1e-6 && s.t <= endT + 1e-6);
    const startV = samples.length ? samples[0].v * 3.6 : 0;
    const endV = samples.length ? samples[samples.length - 1].v * 3.6 : 0;
    const entryRpm = prevShift ? prevShift.landingRpm : run._tune.vehicle.idleRpm;
    segs.push({
      gear: g + 1,
      name: `${g + 1}挡`,
      startT: Number(startT.toFixed(3)),
      endT: Number(endT.toFixed(3)),
      durationS: Number(Math.max(0, endT - startT).toFixed(3)),
      startX: Number(startX.toFixed(1)),
      endX: Number(endX.toFixed(1)),
      distanceM: Number(Math.max(0, endX - startX).toFixed(1)),
      startSpeedKmh: Number(startV.toFixed(1)),
      endSpeedKmh: Number(endV.toFixed(1)),
      entryRpm: Number(entryRpm.toFixed(0)),
      exitRpm: inShift ? inShift.rpm : Math.round(run.rpm),
      outShiftId: inShift ? inShift.id : null,
    });
  }
  return segs;
}

function computeMetrics(run, tune, input, segments) {
  const s = run.samples;
  const speeds = s.map((p) => p.v);
  const topSpeedMs = speeds.length ? Math.max(...speeds) : 0;
  const timeToSpeed = (targetKmh) => {
    const target = targetKmh / 3.6;
    for (let i = 1; i < s.length; i++) {
      if (s[i - 1].v < target && s[i].v >= target) {
        const u = (target - s[i - 1].v) / Math.max(1e-9, s[i].v - s[i - 1].v);
        return Number(lerp(s[i - 1].t, s[i].t, u).toFixed(3));
      }
    }
    return null;
  };
  const [bandLo, bandHi] = tune.torqueBandRpm;
  const bandSamples = s.filter((p) => p.rpm >= bandLo && p.rpm <= bandHi);
  const bandShare = s.length ? bandSamples.length / s.length : 0;
  const fifthHand = handCalcGearTopSpeed(tune, 4);
  const earlyFifth = run.redlineEvents.find((e) => e.kind === 'fuel-cut' && e.gear === 5) ?? null;
  const firstRedline = run.redlineEvents.find((e) => e.gear === 1) ?? null;
  return {
    topSpeedKmh: Number((topSpeedMs * 3.6).toFixed(1)),
    zeroToHundredS: timeToSpeed(100),
    zeroToTwoHundredS: timeToSpeed(200),
    quarterM400TimeS: (run.markerCrossings.find((m) => m.markerM === 400)?.t) ?? null,
    finalDistanceM: Number(run.x.toFixed(1)),
    torqueBandShare: Number(bandShare.toFixed(3)),
    torqueBandRpm: tune.torqueBandRpm,
    fifthTopSpeedHandCalcKmh: Number(fifthHand.speedKmh.toFixed(1)),
    firstGearRedlineXM: firstRedline ? firstRedline.x : null,
    fifthEarlyRedline: earlyFifth
      ? { xM: earlyFifth.x, tS: earlyFifth.t, speedKmh: earlyFifth.vKmh, rpm: earlyFifth.rpm, remainingM: Number((input.trackLengthM - earlyFifth.x).toFixed(1)) }
      : null,
    shiftCount: run.shifts.length,
  };
}

// 核对：所有离合器锁定样本，引擎转速必须等于 车速经当前齿比换算的转速
export function checkIntersectionInvariant(run, tune) {
  let maxError = 0;
  let checked = 0;
  let slips = 0;
  for (const p of run.samples) {
    const ratio = tune.gears[p.gear - 1].ratio;
    const expected = rpmForSpeed(p.v, ratio, tune.vehicle.finalDriveRatio, tune.vehicle.wheelDiameterMm);
    if (expected >= tune.vehicle.idleRpm - 1e-6) {
      const err = Math.abs(p.rpm - expected);
      if (err > maxError) maxError = err;
      checked += 1;
    } else {
      slips += 1;
    }
  }
  return { maxResidualRpm: Number(maxError.toFixed(6)), checkedSamples: checked, clutchSlipSamples: slips, pass: maxError < 1.0 };
}

function evaluateAcceptance(tune, run, metrics, invariant, hand1, firstShift) {
  const a = tune.acceptance;
  const items = [];
  const add = (id, label, pass, detail) => items.push({ id, label, pass: !!pass, detail });

  add(
    'intersection',
    '轮速—引擎转速满足当前齿比',
    invariant.pass,
    `锁定样本 ${invariant.checkedSamples} 个，最大残差 ${invariant.maxResidualRpm} rpm（容差 ${a.intersectionResidualMaxRpm}）；起步滑摩样本 ${invariant.clutchSlipSamples} 个单独标注`
  );

  const handOk =
    firstShift && hand1.speedKmh > 0
      ? Math.abs(firstShift.vKmh - hand1.speedKmh) / hand1.speedKmh <= a.firstHandCalcTolerancePct / 100
      : false;
  const handDeltaPct = firstShift && hand1.speedKmh > 0
    ? (((firstShift.vKmh - hand1.speedKmh) / hand1.speedKmh) * 100).toFixed(2)
    : null;
  add(
    'first-handcalc',
    '一挡断油极速手算点与换挡落点重合',
    handOk,
    firstShift
      ? `手算 ${hand1.speedKmh.toFixed(1)} km/h，一挡换挡实测 ${firstShift.vKmh} km/h，偏差 ${handDeltaPct}%（容差 ${tune.acceptance.firstHandCalcTolerancePct}%）；落点路线位置 ${firstShift.x} m`
      : '本轮未发生一挡换挡'
  );

  add(
    'top-speed',
    '末挡齿比守住极速目标',
    metrics.fifthTopSpeedHandCalcKmh >= a.topSpeedMinKmh,
    `五挡断油理论极速 ${metrics.fifthTopSpeedHandCalcKmh} km/h，目标 ≥ ${a.topSpeedMinKmh} km/h`
  );

  const landingBand = tune.shiftLandingBandRpm ?? [3200, 6200];
  const badLandings = run.shifts.filter((s) => s.landingRpm < landingBand[0] || s.landingRpm > landingBand[1]);
  add(
    'torque-band',
    '换挡落点留在发动机扭矩带',
    badLandings.length === 0 && metrics.torqueBandShare >= a.torqueBandShareMin,
    `转速在 ${tune.torqueBandRpm[0]}–${tune.torqueBandRpm[1]} rpm 区间占比 ${(metrics.torqueBandShare * 100).toFixed(0)}%（要求 ≥ ${(a.torqueBandShareMin * 100).toFixed(0)}%）；接入落点 ${run.shifts.map((s) => `${s.toGear}挡 ${Math.round(s.landingRpm)}`).join(' / ')} rpm${badLandings.length ? `；越界 ${badLandings.length} 次` : ''}`
  );

  add(
    'zero-hundred',
    '整段加速轨迹：0–100 km/h 达标',
    metrics.zeroToHundredS !== null && metrics.zeroToHundredS <= a.zeroToHundredMaxS,
    metrics.zeroToHundredS !== null ? `0–100 km/h 用时 ${metrics.zeroToHundredS} s（目标 ≤ ${a.zeroToHundredMaxS} s）` : '未达到 100 km/h'
  );

  const early = metrics.fifthEarlyRedline;
  add(
    'fifth-early-cut',
    '末挡提前到达转速上限（专项观测）',
    early !== null,
    early
      ? `五挡在路线 ${early.xM} m 处触及 ${early.rpm} rpm 断油上限，当时 ${early.speedKmh} km/h，距试车台终点还有 ${early.remainingM} m`
      : '本轮五挡未提前触顶（可使用“末挡提前触顶”场景复现）'
  );

  const hardPass = items.filter((i) => i.id !== 'fifth-early-cut').every((i) => i.pass);
  return { items, hardPass, allPass: items.every((i) => i.pass) };
}

// ---------- 倒查审计：局部改末挡 vs 整车重置 ----------

export function auditRuns(baseline, current) {
  const baseRatio = new Map(baseline.tuneSnapshot.gears.map((g) => [g.gear, g.ratio]));
  const curRatio = new Map(current.tuneSnapshot.gears.map((g) => [g.gear, g.ratio]));
  const changedGears = [];
  const ratioRows = current.tuneSnapshot.gears.map((g) => {
    const base = baseRatio.get(g.gear);
    const changed = Math.abs(base - g.ratio) > 1e-9;
    if (changed) changedGears.push(g.gear);
    return { gear: g.gear, name: g.name, baseRatio: base, currentRatio: g.ratio, changed, delta: Number((g.ratio - base).toFixed(5)) };
  });

  const rows = [];
  for (let g = 1; g <= GEAR_COUNT; g++) {
    const bShift = baseline.shifts.find((s) => s.fromGear === g) ?? null;
    const cShift = current.shifts.find((s) => s.fromGear === g) ?? null;
    const bSeg = baseline.segments[g - 1];
    const cSeg = current.segments[g - 1];
    // 换挡触发点（何时/何地/何速到达转速上限）只由当前挡及之前的参数决定
    const shiftPointSame =
      !!bShift && !!cShift &&
      bShift.t === cShift.t && bShift.x === cShift.x && bShift.v === cShift.v && bShift.rpm === cShift.rpm;
    // 新挡接入转速由目标挡齿比决定，改末挡时 G4->5 的接入转速允许变化
    const landingSame = !!bShift && !!cShift && bShift.landingRpm === cShift.landingRpm;
    const segSame = bSeg.durationS === cSeg.durationS && bSeg.distanceM === cSeg.distanceM;
    // 第五挡没有“驶出换挡”记录：该行核对末挡段本身（齿比变化或分段一致性）
    const finalRowNoOutgoing = g === GEAR_COUNT && !bShift && !cShift;
    const status = finalRowNoOutgoing
      ? (ratioRows[g - 1].changed ? 'ratio-changed' : segSame ? 'identical' : 'recomputed-changed')
      : !ratioRows[g - 1].changed && shiftPointSame && segSame
        ? (landingSame ? 'identical' : 'point-same-landing-changed')
        : ratioRows[g - 1].changed ? 'ratio-changed' : 'recomputed-changed';
    rows.push({
      gear: g,
      ratioChanged: ratioRows[g - 1].changed,
      baseShift: bShift ? { t: bShift.t, x: bShift.x, vKmh: bShift.vKmh, landingRpm: bShift.landingRpm } : null,
      currentShift: cShift ? { t: cShift.t, x: cShift.x, vKmh: cShift.vKmh, landingRpm: cShift.landingRpm } : null,
      shiftPointSame,
      landingSame,
      segmentTimingDeltaS: Number((cSeg.durationS - bSeg.durationS).toFixed(3)),
      segmentDistanceDeltaM: Number((cSeg.distanceM - bSeg.distanceM).toFixed(1)),
      segmentSame: segSame,
      status,
    });
  }

  // 一至四挡的退出换挡记录与分段计时：只受 g1..g4 影响
  const priorGearsSame = rows.slice(0, 4).every((r) => r.shiftPointSame && r.segmentSame && !r.ratioChanged);
  const onlyFinalChanged = changedGears.length === 1 && changedGears[0] === 5;
  let scope;
  let verdict;
  if (changedGears.length === 0) {
    scope = 'none';
    verdict = '两轮调校完全一致：所有换挡记录与计时分段逐值相同（可复现输入下的重复试跑）。';
  } else if (onlyFinalChanged && priorGearsSame) {
    scope = 'local-final-only';
    verdict = '仅末挡齿比发生局部变化：一至四挡的换挡时刻、路线位置、触发车速与分段计时逐值不变；G4→5 触发点不变，只有五挡接入转速与五挡段轨迹改变。差异收敛在末挡，不是整车重置。';
  } else if (changedGears.length > 0 && changedGears.every((g) => g === 5) && priorGearsSame) {
    scope = 'local-final-only';
    verdict = '仅末挡齿比变化，一至四挡换挡记录与分段计时保持一致。';
  } else {
    scope = 'multi-parameter';
    verdict = `有 ${changedGears.length} 个挡位齿比变化（${changedGears.join('、')} 挡），此前各挡换挡记录出现联动差异：属于多参数改动；“整车重置”会把调校与全部运行记录一起恢复到首辆车文件基线，而局部编辑只替换受影响的挡段。`;
  }

  return {
    schema: 'gear-audit@1',
    baselineId: baseline.id,
    currentId: current.id,
    inputSame: baseline.inputName === current.inputName && baseline.inputSeed === current.inputSeed,
    changedGears,
    ratioRows,
    rows,
    scope,
    verdict,
  };
}

export function formatKmh(v) {
  return `${(v * 3.6).toFixed(1)} km/h`;
}
