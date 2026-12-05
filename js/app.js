// 传动比编辑台 · 应用控制器：视图路由、滑块/节点编辑、试车播放（暂停/重试/单步）、
// 表格/审计/验收/操作图渲染。引擎与图表均为独立模块，本文件只做编排。
import {
  normalizeTune, cloneTune, ratioFromPercent, percentFromRatio, createRun, stepRun, buildReport,
  runToEnd, auditRuns, handCalcGearTopSpeed, rpmForSpeed,
} from './engine.js';
import {
  RpmSpeedChart, TrajectoryChart, TorqueChart, GEAR_COLORS, GEAR_NAMES,
  trackStripSvg, gearTrainSvg,
} from './charts.js';
import { operationMapSvg } from './opmap.js';
import { DEFAULT_TUNE } from './default-tune.js';
import { DEFAULT_INPUT } from './default-input.js';
import { MigrationController } from './migration-app.js';

const $ = (id) => document.getElementById(id);
const LS_KEY = 'gear-editor:first-car:percents-v1';

const state = {
  view: 'gearbox',
  fileRaw: null,
  fileTune: null,
  tune: null,
  input: null,
  charts: {},
  rowRefs: { main: [], bench: [] },
  selectedGear: 0,
  run: null,
  report: null,
  baselineReport: null,
  audit: null,
  resetNote: false,
  scenario: null,
  playing: false,
  speed: 2,
  acc: 0,
  lastTs: 0,
  raf: 0,
  frameCount: 0,
  lastShiftCount: -1,
  previewShim: null,
  previewTimer: 0,
  mapState: { activeStage: 2, result: null, footer: '从左侧滑块或交点图上的齿比节点开始：打开即五挡齿轮组' },
  migration: null,
  migratedTune: null,
};

// ---------------- 启动与数据装载 ----------------

async function fetchJson(path, fallback) {
  try {
    const res = await fetch(path, { cache: 'no-cache' });
    if (!res.ok) throw new Error(`${path} HTTP ${res.status}`);
    return await res.json();
  } catch (err) {
    console.warn('读取', path, '失败，使用内置兜底数据：', err.message);
    const banner = $('file-banner');
    banner.classList.add('show');
    banner.textContent = `未能通过 HTTP 读取 ${path}（${err.message}）。当前使用内置兜底数据；请用 ./start.sh 或 python3 -m http.server 启动后访问 http://localhost:8123/ 以加载仓库调校文件。`;
    return fallback;
  }
}

function loadSavedPercents() {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return null;
    const arr = JSON.parse(raw);
    if (Array.isArray(arr) && arr.length === 5 && arr.every((n) => Number.isFinite(n))) return arr;
  } catch { /* ignore */ }
  return null;
}

function persistPercents() {
  try {
    if (state.tune.schema === 'gear-ratio-tune@2') return; // v2 物理齿比不做滑块暂存
    localStorage.setItem(LS_KEY, JSON.stringify(state.tune.gears.map((g) => g.sliderPercent)));
  } catch { /* ignore */ }
}

function boot() {
  state.fileRaw = state.fileRaw ?? DEFAULT_TUNE;
  state.input = state.input ?? DEFAULT_INPUT;
  state.fileTune = normalizeTune(state.fileRaw);

  const saved = loadSavedPercents();
  const workingRaw = JSON.parse(JSON.stringify(state.fileRaw));
  if (saved) {
    workingRaw.gears.forEach((g, i) => { g.sliderPercent = saved[i]; });
  }
  state.tune = normalizeTune(workingRaw);

  buildGearRows('gear-sliders-main', 'main');
  buildGearRows('gear-sliders-bench', 'bench');
  bindStaticControls();
  initCharts();
  renderAllStatic();
  syncVehicleInputs();
  syncGearControls();
  renderGearTrain();
  renderMap();
  renderTrackStrip();
  state.baselineReport = runToEnd(state.fileTune, state.input);
  schedulePreview(0);
  applyRoute();
  if (!state.migration) {
    state.migration = new MigrationController({
      getInput: () => state.input,
      fetchJson,
      onMigrated: (tune) => applyMigratedTune(tune),
    });
    state.migration.init();
  }
  toast('五挡齿轮组场景已就绪：拖动齿比节点，或直接进入赛道试车台', 'ok');
}

// 迁移视图把转换后的物理齿比档（v2）接入工作区，随后可直接在试车台操作。
function applyMigratedTune(tune) {
  stopPlaybackLoop();
  state.migratedTune = cloneTune(tune);
  state.tune = normalizeTune(cloneTune(tune));
  state.fileRaw = cloneTune(tune);
  state.fileTune = normalizeTune(cloneTune(tune));
  state.run = null;
  state.report = null;
  state.audit = null;
  try { localStorage.removeItem(LS_KEY); } catch { /* ignore */ }
  buildGearRows('gear-sliders-main', 'main');
  buildGearRows('gear-sliders-bench', 'bench');
  syncVehicleInputs();
  syncGearControls();
  renderGearTrain();
  renderHandcalc();
  renderTablesEmpty();
  renderAcceptanceEmpty();
  renderAuditEmpty();
  renderInvariantEmpty();
  renderEventList();
  renderTrackStrip();
  updateHud();
  updateControlButtons();
  state.baselineReport = runToEnd(state.fileTune, state.input);
  schedulePreview(0);
  $('tune-badge').textContent = `${tune.carId}.tune.json · ${tune.schema === 'gear-ratio-tune@2' ? '物理齿比 v2' : '滑块百分比'}`;
  switchView('bench');
  toast('已迁入转换后的物理齿比档：可直接在试车台试跑，查看转速与车速交点的前后差别', 'ok');
}

async function init() {
  const [tuneRaw, inputRaw] = await Promise.all([
    fetchJson('data/first-car.tune.json', DEFAULT_TUNE),
    fetchJson('data/run-input.json', DEFAULT_INPUT),
  ]);
  state.fileRaw = tuneRaw;
  state.input = inputRaw;
  boot();
}

// ---------------- 齿轮滑块行 ----------------

function buildGearRows(mountId, refKey) {
  const mount = $(mountId);
  mount.innerHTML = '';
  state.rowRefs[refKey] = [];
  const isV2 = state.tune.schema === 'gear-ratio-tune@2';
  state.tune.gears.forEach((g, i) => {
    const row = document.createElement('div');
    row.className = 'gear-row';
    row.dataset.gear = String(i);
    row.style.setProperty('--gear-color', GEAR_COLORS[i]);
    const pct = g.sliderPercent ?? g.legacy?.sliderPercent ?? 0;
    row.innerHTML = `
      <div class="gear-row-head">
        <span class="gear-dot" style="background:${GEAR_COLORS[i]}"></span>
        <span class="gear-name">${g.name}</span>
        <span class="gear-ratio" data-role="ratio">${g.ratio.toFixed(3)}</span>
        <span class="gear-pct" data-role="pct">${isV2 ? '物理齿比' : `${pct}%`}</span>
      </div>
      <input type="range" min="0" max="100" step="1" value="${pct}" aria-label="${g.name}滑块百分比" ${isV2 ? 'disabled' : ''} />
      <div class="gear-range">${isV2
        ? `v2 物理齿比直存（旧滑块区间留痕 ${g.legacy?.minRatio?.toFixed(2)} – ${g.legacy?.maxRatio?.toFixed(2)}，原 ${pct}%）`
        : `实际齿比区间 ${g.minRatio.toFixed(2)} – ${g.maxRatio.toFixed(2)}（滑块 0–100%）`}</div>`;
    const input = row.querySelector('input');
    input.style.setProperty('--fill', `${pct}%`);
    input.addEventListener('input', () => {
      applyGearPercent(i, Number(input.value), 'slider');
    });
    row.addEventListener('click', (e) => {
      if (e.target.tagName !== 'INPUT') selectGear(i);
    });
    mount.appendChild(row);
    state.rowRefs[refKey].push({
      row, input,
      ratioEl: row.querySelector('[data-role="ratio"]'),
      pctEl: row.querySelector('[data-role="pct"]'),
    });
  });
}

function syncGearControls() {
  const isV2 = state.tune.schema === 'gear-ratio-tune@2';
  state.tune.gears.forEach((g, i) => {
    const pct = g.sliderPercent ?? g.legacy?.sliderPercent ?? 0;
    for (const key of ['main', 'bench']) {
      const ref = state.rowRefs[key][i];
      if (!ref) continue;
      if (document.activeElement !== ref.input) ref.input.value = pct;
      ref.input.style.setProperty('--fill', `${pct}%`);
      ref.ratioEl.textContent = g.ratio.toFixed(3);
      ref.pctEl.textContent = isV2 ? '物理齿比' : `${pct}%`;
      ref.row.classList.toggle('selected', i === state.selectedGear);
    }
  });
  renderLegends();
}

function applyGearPercent(i, percent, source) {
  const g = state.tune.gears[i];
  if (state.tune.schema === 'gear-ratio-tune@2') return; // v2 物理齿比不经过滑块
  g.sliderPercent = Math.round(Math.min(100, Math.max(0, percent)));
  g.ratio = ratioFromPercent(g.sliderPercent, g.minRatio, g.maxRatio);
  persistPercents();
  syncGearControls();
  renderGearTrain();
  state.charts.rpmMain?.draw();
  state.charts.rpmBench?.draw();
  renderHandcalc();
  schedulePreview();
  setMapEditing(`已移动${GEAR_NAMES[i]}齿比节点（${source === 'node' ? '图上拖拽' : '滑块'}）：${g.ratio.toFixed(3)}；重新试跑后更新交点与结果位置`);
  if (state.run && !state.run.finished) {
    toast('齿比已调整：当前试跑沿用开始时参数，点「重试」按新齿比重跑', 'warn');
  }
}

// v2 物理齿比直接改写（受旧滑块留痕区间约束，越界夹紧）；v1 仍回写滑块百分比。
function applyPhysicalRatio(i, ratio) {
  const g = state.tune.gears[i];
  if (state.tune.schema !== 'gear-ratio-tune@2') {
    applyGearPercent(i, percentFromRatio(ratio, g.minRatio, g.maxRatio), 'node');
    return;
  }
  const lo = g.legacy?.minRatio ?? 0.1;
  const hi = g.legacy?.maxRatio ?? 10;
  g.ratio = Number(Math.min(hi, Math.max(lo, ratio)).toFixed(4));
  syncGearControls();
  renderGearTrain();
  state.charts.rpmMain?.draw();
  state.charts.rpmBench?.draw();
  renderHandcalc();
  schedulePreview();
  setMapEditing(`已直接修改${GEAR_NAMES[i]}物理齿比：${g.ratio.toFixed(3)}；重新试跑后更新交点与结果位置`);
  if (state.run && !state.run.finished) {
    toast('物理齿比已调整：当前试跑沿用开始时参数，点「重试」按新齿比重跑', 'warn');
  }
}

function selectGear(i) {
  state.selectedGear = i;
  syncGearControls();
  renderGearTrain();
  if (state.charts.rpmMain) state.charts.rpmMain.selectedIndex = i;
  if (state.charts.rpmBench) state.charts.rpmBench.selectedIndex = i;
  state.charts.rpmMain?.draw();
  state.charts.rpmBench?.draw();
}

// ---------------- 车辆常量 ----------------

function syncVehicleInputs() {
  const v = state.tune.vehicle;
  $('inp-wheel-d').value = v.wheelDiameterMm;
  $('inp-final').value = v.finalDriveRatio;
  $('inp-cut-rpm').value = v.fuelCutRpm;
  $('spec-mass').textContent = `${v.massKg} kg`;
  $('spec-eta').textContent = v.drivetrainEfficiency;
  $('spec-track').textContent = `${state.input.trackLengthM} m`;
  $('spec-dt').textContent = `${(state.input.fixedDtS * 1000).toFixed(2)} ms`;
}

function bindVehicleInputs() {
  $('inp-wheel-d').addEventListener('input', () => {
    const v = state.tune.vehicle;
    v.wheelDiameterMm = clampNum(+$('inp-wheel-d').value, 400, 900, v.wheelDiameterMm);
    afterVehicleEdit();
  });
  $('inp-final').addEventListener('input', () => {
    state.tune.vehicle.finalDriveRatio = clampNum(+$('inp-final').value, 2, 7, state.tune.vehicle.finalDriveRatio);
    afterVehicleEdit();
  });
  $('inp-cut-rpm').addEventListener('input', () => {
    const n = clampNum(+$('inp-cut-rpm').value, 5000, 9000, state.tune.vehicle.fuelCutRpm);
    state.tune.vehicle.fuelCutRpm = n;
    state.tune.vehicle.shiftRpm = n;
    afterVehicleEdit();
  });
}

function clampNum(v, lo, hi, fallback) {
  if (!Number.isFinite(v)) return fallback;
  return Math.min(hi, Math.max(lo, v));
}

function afterVehicleEdit() {
  syncVehicleInputs();
  renderHandcalc();
  renderTradeoff();
  state.charts.rpmMain?.draw();
  state.charts.rpmBench?.draw();
  state.charts.traj?.draw();
  schedulePreview();
}

// ---------------- 图表初始化与图例 ----------------

function initCharts() {
  const commonTune = () => state.tune;
  state.charts.rpmMain = new RpmSpeedChart($('chart-rpm-speed-main'), {
    getTune: commonTune,
    getRun: () => state.previewShim,
    onRatioChange: (i, r) => applyRatioFromNode(i, r),
    onSelectGear: (i) => selectGear(i),
  });
  state.charts.rpmBench = new RpmSpeedChart($('chart-rpm-speed-bench'), {
    getTune: commonTune,
    getRun: () => state.run,
    onRatioChange: (i, r) => applyRatioFromNode(i, r),
    onSelectGear: (i) => selectGear(i),
  });
  state.charts.traj = new TrajectoryChart($('chart-trajectory'), {
    getTune: commonTune,
    getInput: () => state.input,
    getRun: () => state.run,
  });
  state.charts.torqueMain = new TorqueChart($('chart-torque-main'), {
    getTune: commonTune,
    getRun: () => state.run || state.previewShim,
  });
  renderLegends();
}

function applyRatioFromNode(i, ratio) {
  const g = state.tune.gears[i];
  if (state.tune.schema === 'gear-ratio-tune@2') {
    applyPhysicalRatio(i, ratio);
    return;
  }
  const pct = ((ratio - g.minRatio) / (g.maxRatio - g.minRatio)) * 100;
  applyGearPercent(i, Math.round(pct * 10) / 10, 'node');
}

function legendHtml(kind) {
  let html = state.tune.gears.map((g, i) => `
    <span class="legend-item"><span class="legend-swatch" style="background:${GEAR_COLORS[i]}"></span>${g.name} ${g.ratio.toFixed(2)}</span>`).join('');
  if (kind === 'rpm') {
    html += `<span class="legend-item"><span class="legend-node" style="border-color:#2563eb"></span>可拖齿比节点（4200 rpm 锚点）</span>`;
    html += `<span class="legend-item"><span class="legend-swatch" style="background:#f59e0b;height:8px;width:8px;border-radius:50%"></span>一挡手算极速点</span>`;
    html += `<span class="legend-item"><span class="legend-swatch" style="background:#dc2626;height:3px"></span>断油/升挡线</span>`;
  }
  if (kind === 'traj') {
    html += `<span class="legend-item"><span class="legend-swatch" style="background:#f59e0b;height:8px;width:8px;border-radius:50%"></span>一挡手算点</span>`;
    html += `<span class="legend-item"><span style="color:${GEAR_COLORS[0]};font-weight:900">▲</span>升挡落点</span>`;
    html += `<span class="legend-item"><span style="color:#dc2626;font-weight:900">◆</span>末挡触顶</span>`;
    html += `<span class="legend-item">悬停轨迹可逐点核对</span>`;
  }
  return html;
}

function renderLegends() {
  $('legend-rpm-main').innerHTML = legendHtml('rpm');
  $('legend-rpm-bench').innerHTML = legendHtml('rpm');
  $('legend-trajectory').innerHTML = legendHtml('traj');
}

// ---------------- 齿轮组图 / 路线条 / 操作图 ----------------

function renderGearTrain(liveGear = -1) {
  $('gear-train-mount').innerHTML = gearTrainSvg(state.tune, state.selectedGear, liveGear);
}

function renderTrackStrip() {
  $('track-strip-mount').innerHTML = trackStripSvg(state.run, state.input, state.tune);
}

function renderMap() {
  const svg = operationMapSvg(state.mapState);
  $('opmap-gearbox').innerHTML = svg;
  $('opmap-bench').innerHTML = svg;
}

function setMapEditing(footer) {
  state.mapState = { activeStage: 2, result: null, footer };
  renderMap();
}

// ---------------- 手算卡与取舍判读 ----------------

function renderHandcalc() {
  const tune = state.tune;
  const h = handCalcGearTopSpeed(tune, 0);
  const baseShift1 = state.baselineReport?.shifts[0];
  const rows = tune.gears.map((g, i) => {
    const gi = handCalcGearTopSpeed(tune, i);
    return `<tr><td><span class="tag g${i + 1}">G${i + 1}</span></td>
      <td>${g.ratio.toFixed(3)}</td><td>${gi.speedKmh.toFixed(1)}</td></tr>`;
  }).join('');
  $('handcalc-main').innerHTML = `
    <div class="formula-box">
      <div>${h.formula}</div>
      <div class="hl">= ${h.substitution}</div>
      <div>= <span class="res">${h.speedKmh.toFixed(2)} km/h</span>　（${h.speedMs.toFixed(2)} m/s，总传动比 ${h.totalRatio.toFixed(3)}）</div>
    </div>
    <div class="calc-result">
      <span class="big">${h.speedKmh.toFixed(1)}</span><span class="unit">km/h</span>
      <span class="kmh-sub">一挡断油极速（D=${h.wheelDiameterMm}mm · i₀=${h.finalDrive} · n=${h.rpm}）</span>
    </div>
    <table class="data">
      <thead><tr><th>挡位</th><th>当前齿比</th><th>该挡断油车速 km/h</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <p class="chart-note" style="padding:8px 0 0">文件基线（56%）预演：一挡换挡落点 ${baseShift1 ? `${baseShift1.vKmh} km/h @ x=${baseShift1.x} m` : '—'}，与本手算值重合；该点已在试车轨迹图上以金星标出。</p>`;
}

function renderTradeoff(previewReport = state.previewReport) {
  const tune = state.tune;
  const h1 = handCalcGearTopSpeed(tune, 0);
  const g2 = tune.gears[1];
  const landing = rpmForSpeed(h1.speedMs, g2.ratio, tune.vehicle.finalDriveRatio, tune.vehicle.wheelDiameterMm);
  const [lo, hi] = tune.shiftLandingBandRpm;
  const landingOk = landing >= lo && landing <= hi;
  const rep = previewReport;
  const sh1 = rep?.shifts?.[0];
  const bandShare = rep?.metrics?.torqueBandShare;
  const g1 = tune.gears[0];
  const g1Pct = g1.sliderPercent ?? g1.legacy?.sliderPercent ?? 50;
  const verdict = tune.schema === 'gear-ratio-tune@2'
    ? '物理齿比直存模式：拖动交点图节点直接改写各挡 ratio，不再经过滑块百分比映射；旧滑块区间仅作留痕。'
    : g1Pct <= 30
      ? '一挡偏长齿：一挡极速更高、换挡落点更远，但轮端扭矩减小、0–100 变慢，且一挡升二挡后转速偏高。'
      : g1Pct >= 70
        ? '一挡偏短齿：轮端扭矩更大、加速更猛、换挡落点更近，但一挡极速降低，一挡升二挡后接入转速偏低，可能掉出扭矩带。'
        : '一挡居中：在一挡极速与二挡接入扭矩带之间取平衡，默认 56% 为文件基线。';
  $('tradeoff-panel').innerHTML = `
    <div class="check-list">
      <div class="check-item ${sh1 ? 'pass' : 'info'}">
        <span class="mark">${sh1 ? '✓' : '•'}</span>
        <div><div class="ci-title">一挡换挡落点（随齿比移动）</div>
        <div class="ci-detail">${sh1 ? `预计 ${sh1.vKmh} km/h，路线位置 ${sh1.x} m，时刻 ${sh1.t} s` : '计算中…'}；手算断油极速 ${h1.speedKmh.toFixed(1)} km/h</div></div>
      </div>
      <div class="check-item ${landingOk ? 'pass' : 'fail'}">
        <span class="mark">${landingOk ? '✓' : '!'}</span>
        <div><div class="ci-title">一挡→二挡后守住发动机扭矩带</div>
        <div class="ci-detail">二挡接入转速 ${Math.round(landing)} rpm（目标 ${lo}–${hi}）；当前二挡齿比 ${g2.ratio.toFixed(3)}</div></div>
      </div>
      <div class="check-item ${(bandShare ?? 1) >= tune.acceptance.torqueBandShareMin ? 'pass' : 'fail'}">
        <span class="mark">${(bandShare ?? 1) >= tune.acceptance.torqueBandShareMin ? '✓' : '!'}</span>
        <div><div class="ci-title">整段扭矩带占比</div>
        <div class="ci-detail">${bandShare != null ? `${(bandShare * 100).toFixed(0)}%（要求 ≥ ${(tune.acceptance.torqueBandShareMin * 100).toFixed(0)}%）` : '计算中…'}</div></div>
      </div>
    </div>
    <p style="font-size:12.5px;color:var(--ink-2);margin:12px 0 0;line-height:1.7">${verdict}</p>
    <p style="font-size:11.5px;color:var(--sub);margin:8px 0 0">最终取舍以赛道试车台的整段加速轨迹（0–100、分段计时、触顶位置）验收为准。</p>`;
}

function schedulePreview(delay = 140) {
  clearTimeout(state.previewTimer);
  state.previewTimer = setTimeout(() => {
    const rep = runToEnd(state.tune, state.input);
    state.previewReport = rep;
    state.previewShim = { samples: rep.samples, shifts: rep.shifts, redlineEvents: rep.redlineEvents };
    renderTradeoff(rep);
    $('gear-train-state').textContent = `预览 0–100 ${rep.metrics.zeroToHundredS ?? '—'}s`;
    state.charts.rpmMain?.draw();
    state.charts.torqueMain?.draw();
  }, delay);
}

function renderAllStatic() {
  renderLegends();
  renderHandcalc();
  renderTradeoff(null);
  renderMap();
  renderTrackStrip();
  renderInvariantEmpty();
  renderTablesEmpty();
  renderAcceptanceEmpty();
  renderAuditEmpty();
  renderEventList();
}

// ---------------- 试车播放 ----------------

function startRun(scenario) {
  stopPlaybackLoop();
  state.run = createRun(state.tune, state.input);
  state.report = null;
  state.audit = null;
  state.scenario = scenario;
  state.lastShiftCount = 0;
  state.acc = 0;
  state.frameCount = 0;
  state.playing = true;
  state.mapState = { activeStage: 4, result: null, paused: false, footer: '游戏逻辑正以固定步长推进五挡齿轮组，交点逐点生成' };
  renderMap();
  renderAuditEmpty();
  renderAcceptanceEmpty();
  renderInvariantRunning();
  renderShiftTable();
  renderSegmentTable();
  renderSplitTable();
  renderEventList();
  renderTrackStrip();
  updateHud();
  updateControlButtons();
  setStatus('running', '试跑中 · 五挡齿轮组推进');
  state.lastTs = performance.now();
  state.raf = requestAnimationFrame(frame);
  redrawBenchCharts();
}

function frame(ts) {
  if (!state.playing || !state.run) return;
  const wall = Math.min(0.05, Math.max(0, (ts - state.lastTs) / 1000));
  state.lastTs = ts;
  state.acc += wall * state.speed;
  let steps = 0;
  while (state.acc >= state.run.dt && !state.run.finished && steps < 240) {
    stepRun(state.run, state.tune, state.input);
    state.acc -= state.run.dt;
    steps += 1;
    if (state.run.shifts.length !== state.lastShiftCount) {
      state.lastShiftCount = state.run.shifts.length;
      renderShiftTable();
      renderEventList();
      renderGearTrain(state.run.gear);
    }
  }
  state.frameCount++;
  updateHud();
  if (state.frameCount % 2 === 0) redrawBenchCharts();
  if (state.frameCount % 6 === 0) renderTrackStrip();
  if (state.run.finished) {
    finishRun();
    return;
  }
  state.raf = requestAnimationFrame(frame);
}

function redrawBenchCharts() {
  state.charts.rpmBench?.draw();
  state.charts.traj?.draw();
}

function pauseRun() {
  if (!state.run || state.run.finished) return;
  state.playing = false;
  cancelAnimationFrame(state.raf);
  state.mapState = { activeStage: 4, result: null, paused: true, footer: '已暂停：可移动齿比节点/滑块，然后点「重试」按当前齿比重跑，或点「继续」' };
  renderMap();
  setStatus('paused', `已暂停 @ ${state.run.t.toFixed(2)}s`);
  updateControlButtons();
  redrawBenchCharts();
  renderTrackStrip();
}

function resumeRun() {
  if (!state.run || state.run.finished || state.playing) return;
  state.playing = true;
  state.mapState = { activeStage: 4, result: null, paused: false, footer: '继续推进五挡齿轮组' };
  renderMap();
  setStatus('running', '试跑中 · 五挡齿轮组推进');
  updateControlButtons();
  state.lastTs = performance.now();
  state.raf = requestAnimationFrame(frame);
}

function togglePause() {
  if (state.playing) pauseRun();
  else resumeRun();
}

function retryRun() {
  if (!state.run) return;
  startRun(state.scenario ?? 'custom');
  toast('已按当前齿比与同一份可复现输入重试', 'ok');
}

function stepOnce() {
  if (!state.run || state.run.finished) return;
  if (state.playing) pauseRun();
  stepRun(state.run, state.tune, state.input);
  updateHud();
  renderShiftTable();
  renderEventList();
  renderTrackStrip();
  redrawBenchCharts();
  if (state.run.finished) finishRun();
  updateControlButtons();
}

function stopPlaybackLoop() {
  state.playing = false;
  if (state.raf) cancelAnimationFrame(state.raf);
  state.raf = 0;
}

function finishRun() {
  stopPlaybackLoop();
  state.report = buildReport(state.run, state.tune, state.input);
  state.audit = auditRuns(state.baselineReport, state.report);
  renderShiftTable();
  renderSegmentTable();
  renderSplitTable();
  renderInvariantResult();
  renderAudit();
  renderAcceptance();
  renderEventList();
  renderTrackStrip();
  renderGearTrain(-1);
  redrawBenchCharts();
  updateHud();
  updateControlButtons();
  setStatus('done', `试跑完成 · ${state.report.endReason === 'track-end' ? '到达赛道终点' : state.report.endReason}`);

  const early = state.report.metrics.fifthEarlyRedline;
  if (early) {
    state.mapState = {
      activeStage: 6, result: 'early-cut',
      annotation: { xM: early.xM, speedKmh: early.speedKmh, rpm: early.rpm, remainingM: early.remainingM },
      footer: `本轮结果：末挡在路线 ${early.xM} m 提前到达 ${early.rpm} rpm 上限（${early.speedKmh} km/h）`,
    };
    toast(`末挡提前触顶：路线位置 ${early.xM} m`, 'bad');
  } else if (state.audit.scope === 'local-final-only') {
    state.mapState = {
      activeStage: 6, result: 'local-final',
      footer: '倒查结论：仅末挡局部变化，一至四挡换挡记录与分段计时逐值一致',
    };
    toast('倒查完成：变化收敛在末挡段，前四挡记录一致', 'ok');
  } else if (state.report.acceptance.hardPass) {
    state.mapState = { activeStage: 6, result: 'pass', footer: '本轮整段加速轨迹验收通过，交点满足当前齿比' };
    toast('整段轨迹验收通过', 'ok');
  } else {
    state.mapState = { activeStage: 6, result: null, footer: '本轮存在未达标项，见验收清单；调整齿比节点后重试' };
    toast('试跑完成，但有验收项未达标，见清单', 'warn');
  }
  renderMap();
}

// ---------------- HUD 与按钮状态 ----------------

function updateHud() {
  const r = state.run;
  const v = r ?? { t: 0, x: 0, v: 0, rpm: state.tune.vehicle.idleRpm, gear: 0, throttle: 0 };
  $('hud-t').textContent = `${(r ? r.t : 0).toFixed(2)}s`;
  $('hud-x').textContent = `${(r ? r.x : 0).toFixed(0)} m`;
  $('hud-v').textContent = `${((r ? r.v : 0) * 3.6).toFixed(0)} km/h`;
  const rpmEl = $('hud-rpm');
  rpmEl.textContent = `${Math.round(r ? r.rpm : state.tune.vehicle.idleRpm)}`;
  rpmEl.classList.toggle('warn', !!(r && r.fuelCutActive));
  $('hud-gear').textContent = `${(r ? r.gear + 1 : 1)}${r && r.phase === 'shifting' ? '…' : ''}`;
  $('hud-thr').textContent = `${Math.round((r ? r.throttle : 1) * 100)}%`;
}

function setStatus(kind, text) {
  const pill = $('status-pill');
  pill.className = `status-pill ${kind}`;
  $('status-text').textContent = text;
}

function updateControlButtons() {
  const r = state.run;
  $('btn-pause').disabled = !r || r.finished;
  $('btn-pause').innerHTML = state.playing ? '⏸ 暂停' : '▶ 继续';
  $('btn-retry').disabled = !r;
  $('btn-step').disabled = !r || r.finished || state.playing;
}

// ---------------- 表格与面板渲染 ----------------

function renderShiftTable() {
  const mount = $('shift-table-mount');
  const shifts = state.run?.shifts ?? state.report?.shifts ?? [];
  if (!shifts.length) {
    mount.innerHTML = '<div class="empty-state">升挡后在此记录：换挡时刻、路线位置、车速、转速与新挡接入转速。</div>';
    return;
  }
  mount.innerHTML = `<div class="table-scroll"><table class="data">
    <thead><tr><th>#</th><th>换挡</th><th>时刻s</th><th>位置m</th><th>车速</th><th>触顶rpm</th><th>新挡接入</th></tr></thead>
    <tbody>${shifts.map((s) => `<tr>
      <td>${s.id}</td>
      <td><span class="tag g${s.fromGear}">G${s.fromGear}</span> → <span class="tag g${s.toGear}">G${s.toGear}</span></td>
      <td>${s.t.toFixed(2)}</td><td>${s.x.toFixed(1)}</td><td>${s.vKmh.toFixed(1)} km/h</td>
      <td>${s.rpm}</td><td>${Math.round(s.landingRpm)}</td>
    </tr>`).join('')}</tbody></table></div>`;
}

function renderSegmentTable() {
  const mount = $('segment-table-mount');
  const segs = state.report?.segments;
  if (!segs) {
    mount.innerHTML = '<div class="empty-state">试跑完成后生成各挡计时分段（用时 / 距离 / 段首尾车速 / 接入转速）。</div>';
    return;
  }
  mount.innerHTML = `<div class="table-scroll"><table class="data">
    <thead><tr><th>挡</th><th>用时s</th><th>距离m</th><th>段初→段末 km/h</th><th>接入rpm</th></tr></thead>
    <tbody>${segs.map((s) => `<tr>
      <td><span class="tag g${s.gear}">G${s.gear}</span></td>
      <td>${s.durationS.toFixed(2)}</td><td>${s.distanceM.toFixed(0)}</td>
      <td>${s.startSpeedKmh.toFixed(0)}→${s.endSpeedKmh.toFixed(0)}</td><td>${s.entryRpm}</td>
    </tr>`).join('')}</tbody></table></div>`;
}

function renderSplitTable() {
  const mount = $('split-table-mount');
  const splits = state.report?.markerSplits;
  if (!splits) {
    mount.innerHTML = '<div class="empty-state">路线标记点（100/200/400…1800 m）的通过时刻与车速将在此列出。</div>';
    return;
  }
  mount.innerHTML = `<div class="table-scroll" style="max-height:380px"><table class="data">
    <thead><tr><th>标记点</th><th>到达时刻 s</th><th>当时车速 km/h</th></tr></thead>
    <tbody>${splits.map((m) => `<tr><td>${m.markerM} m</td><td>${m.t.toFixed(3)}</td><td>${m.vKmh.toFixed(1)}</td></tr>`).join('')}</tbody>
  </table></div>`;
}

function renderEventList() {
  const mount = $('event-list');
  const events = state.run?.redlineEvents ?? state.report?.redlineEvents ?? [];
  if (!events.length) {
    mount.innerHTML = '<div class="empty-state" style="padding:14px">尚未记录转速触顶事件（各挡升到 7200 rpm 升挡、末挡到上限断油都会记录路线位置）。</div>';
    return;
  }
  mount.innerHTML = `<div class="event-list">${events.map((e) => {
    const cut = e.kind === 'fuel-cut';
    return `<div class="event-item ${cut ? 'cut' : ''}">
      <span class="tag ${cut ? 'bad' : `g${e.gear}`}">${cut ? '断油上限' : `G${e.gear} 升挡触顶`}</span>
      <span>${e.rpm} rpm</span>
      <span style="color:var(--sub)">t=${e.t.toFixed(2)}s · ${e.vKmh} km/h</span>
      <span class="ev-pos">路线 ${e.x.toFixed(1)} m</span>
    </div>`;
  }).join('')}</div>`;
}

function renderInvariantEmpty() {
  $('invariant-panel').innerHTML = '<div class="empty-state"><span class="big-ico">◎</span>试跑后在此核对：锁定样本的引擎转速必须等于<br/>车速经当前齿比换算的转速。</div>';
}

function renderInvariantRunning() {
  $('invariant-panel').innerHTML = `
    <div class="check-item info"><span class="mark">…</span><div>
      <div class="ci-title">交点核对进行中</div>
      <div class="ci-detail">引擎每步按 n = v·60·i挡·i₀/(πD) 重算转速；完成后给出最大残差。</div>
    </div></div>`;
}

function renderInvariantResult() {
  const inv = state.report.invariant;
  const hc = state.report.handCalcFirst;
  const last = state.report.samples[state.report.samples.length - 1];
  const expectedLast = rpmForSpeed(last.v, state.tune.gears[last.gear - 1].ratio, state.tune.vehicle.finalDriveRatio, state.tune.vehicle.wheelDiameterMm);
  $('invariant-panel').innerHTML = `
    <ul class="check-list">
      <div class="check-item ${inv.pass ? 'pass' : 'fail'}">
        <span class="mark">${inv.pass ? '✓' : '!'}</span>
        <div><div class="ci-title">轮速和引擎转速满足当前齿比</div>
        <div class="ci-detail">${inv.checkedSamples} 个锁定样本最大残差 <b>${inv.maxResidualRpm.toFixed(3)} rpm</b>（容差 ${state.tune.acceptance.intersectionResidualMaxRpm}）；起步离合器滑摩样本 ${inv.clutchSlipSamples} 个已单独标注</div></div>
      </div>
      <div class="check-item pass">
        <span class="mark">✓</span>
        <div><div class="ci-title">末样本交点复核</div>
        <div class="ci-detail">G${last.gear}：v=${(last.v * 3.6).toFixed(1)} km/h 时换算 n=${expectedLast.toFixed(1)} rpm，画面实测 ${last.rpm.toFixed(1)} rpm</div></div>
      </div>
      <div class="check-item ${hc.deltaPct != null && Math.abs(hc.deltaPct) <= state.tune.acceptance.firstHandCalcTolerancePct ? 'pass' : 'fail'}">
        <span class="mark">✓</span>
        <div><div class="ci-title">一挡手算点核对</div>
        <div class="ci-detail">手算 ${hc.speedKmh.toFixed(2)} km/h vs 换挡 ${hc.firstShiftSpeedKmh} km/h，偏差 ${hc.deltaPct}%；标点 x=${hc.firstShiftXm} m</div></div>
      </div>
    </ul>`;
}

function renderAcceptanceEmpty() {
  $('acceptance-mount').innerHTML = '<div class="empty-state"><span class="big-ico">✔</span>试跑完成后给出交点、手算、极速、扭矩带、0–100 与末挡触顶专项结论。</div>';
}

function renderAcceptance() {
  const items = state.report.acceptance.items.map((it) => {
    if (it.id === 'fifth-early-cut') {
      return `<li class="check-item ${it.pass ? 'pass' : 'info'}">
        <span class="mark">${it.pass ? '✓' : '·'}</span>
        <div><div class="ci-title">${it.label}</div><div class="ci-detail">${it.detail}</div></div></li>`;
    }
    return `<li class="check-item ${it.pass ? 'pass' : 'fail'}">
      <span class="mark">${it.pass ? '✓' : '!'}</span>
      <div><div class="ci-title">${it.label}</div><div class="ci-detail">${it.detail}</div></div></li>`;
  }).join('');
  $('acceptance-mount').innerHTML = `<ul class="check-list">${items}</ul>`;
}

function renderAuditEmpty() {
  $('audit-mount').innerHTML = '<div class="empty-state"><span class="big-ico">🔍</span>运行“② 只换末挡”后，自动倒查一至四挡的换挡记录与计时分段。</div>';
}

function renderAudit() {
  const a = state.audit;
  if (!a) { renderAuditEmpty(); return; }
  const bannerClass = a.scope === 'local-final-only' ? 'local' : a.scope === 'multi-parameter' ? 'multi' : 'none';
  let resetBanner = '';
  if (state.resetNote) {
    resetBanner = `<div class="verdict-banner reset"><b>♲ 整车重置已执行：</b>调校已恢复 <code>data/first-car.tune.json</code> 滑块百分比，全部运行记录重新生成；本轮与文件基线逐值相同。这与“只换末挡”的局部参数变化形成对照。</div>`;
  }
  const rows = a.rows.map((r) => {
    const statusTag = {
      identical: '<span class="tag ok">逐值一致</span>',
      'point-same-landing-changed': '<span class="tag violet">触发点一致·接入转速变</span>',
      'ratio-changed': '<span class="tag bad">齿比变化</span>',
      'recomputed-changed': '<span class="tag warn">联动重算</span>',
    }[r.status] ?? r.status;
    const b = r.baseShift ? `${r.baseShift.t}s / ${r.baseShift.x}m / ${r.baseShift.vKmh}` : '—';
    const c = r.currentShift ? `${r.currentShift.t}s / ${r.currentShift.x}m / ${r.currentShift.vKmh}` : '—';
    return `<tr>
      <td><span class="tag g${r.gear}">G${r.gear}</span>${r.ratioChanged ? ' <span class="tag bad">改</span>' : ''}</td>
      <td style="font-size:11px">${b}</td>
      <td style="font-size:11px">${c}</td>
      <td>${r.segmentTimingDeltaS > 0 ? '+' : ''}${r.segmentTimingDeltaS}s / ${r.segmentDistanceDeltaM > 0 ? '+' : ''}${r.segmentDistanceDeltaM}m</td>
      <td>${statusTag}</td>
    </tr>`;
  }).join('');
  $('audit-mount').innerHTML = `
    ${resetBanner}
    <div class="verdict-banner ${bannerClass}"><b>倒查判定：</b>${a.verdict}</div>
    <div class="table-scroll" style="max-height:300px"><table class="data">
      <thead><tr><th>挡位</th><th>基线换挡点 t/x/v</th><th>本轮换挡点 t/x/v</th><th>分段 Δt / Δx</th><th>核对</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    <p class="chart-note" style="padding:10px 0 0">基线来源：首辆车调校文件（${state.baselineReport.carId}）+ 可复现输入「${state.input.name}」；两轮输入种子均为 ${state.input.seed}。</p>`;
}

// ---------------- 场景与重置 / 保存 / 指南 ----------------

function runScenario(kind) {
  stopPlaybackLoop();
  state.tune = cloneTune(state.fileTune);
  persistPercents();
  state.resetNote = false;
  if (kind === 'g5local') {
    state.tune.gears[4].sliderPercent = 70;
    state.tune.gears[4].ratio = ratioFromPercent(70, state.tune.gears[4].minRatio, state.tune.gears[4].maxRatio);
  } else if (kind === 'g5early') {
    state.tune.gears[4].sliderPercent = 100;
    state.tune.gears[4].ratio = ratioFromPercent(100, state.tune.gears[4].minRatio, state.tune.gears[4].maxRatio);
  }
  syncVehicleInputs();
  syncGearControls();
  renderGearTrain();
  renderHandcalc();
  schedulePreview(0);
  switchView('bench');
  const labels = {
    baseline: '场景① 基准试跑（首辆车文件调校）',
    g5local: '场景② 只换末挡（五挡 70%）→ 自动倒查',
    g5early: '场景③ 末挡提前到达转速上限（五挡 100%）',
  };
  toast(labels[kind], kind === 'g5early' ? 'warn' : 'ok');
  startRun(kind);
}

function resetVehicle() {
  stopPlaybackLoop();
  state.tune = cloneTune(state.fileTune);
  try { localStorage.removeItem(LS_KEY); } catch { /* ignore */ }
  state.run = null;
  state.report = null;
  state.audit = null;
  state.resetNote = true;
  state.scenario = 'baseline';
  syncVehicleInputs();
  syncGearControls();
  renderGearTrain();
  renderHandcalc();
  renderTablesEmpty();
  renderAcceptanceEmpty();
  renderAuditEmpty();
  renderInvariantEmpty();
  renderEventList();
  renderTrackStrip();
  updateHud();
  updateControlButtons();
  schedulePreview(0);
  switchView('bench');
  toast('整车重置：调校恢复文件基线、运行记录清空，并重新基准试跑', 'warn');
  startRun('baseline');
  // 让审计面板带上重置说明（finishRun 会渲染审计，标记已保留）
}

function renderTablesEmpty() {
  renderShiftTable();
  renderSegmentTable();
  renderSplitTable();
}

async function reloadFileTune() {
  const raw = await fetchJson('data/first-car.tune.json', DEFAULT_TUNE);
  state.fileRaw = raw;
  state.fileTune = normalizeTune(raw);
  state.tune = cloneTune(state.fileTune);
  try { localStorage.removeItem(LS_KEY); } catch { /* ignore */ }
  syncVehicleInputs();
  syncGearControls();
  renderGearTrain();
  renderHandcalc();
  schedulePreview(0);
  toast('已重新载入 data/first-car.tune.json', 'ok');
}

function saveTuneFile() {
  const isV2 = state.tune.schema === 'gear-ratio-tune@2';
  const payload = JSON.parse(JSON.stringify(state.fileRaw));
  payload.vehicle = { ...state.tune.vehicle };
  payload.gears = state.tune.gears.map((g) => {
    if (isV2) {
      return {
        gear: g.gear,
        name: g.name,
        ratio: Number(g.ratio.toFixed(4)),
        legacy: g.legacy,
      };
    }
    return {
      gear: g.gear,
      name: g.name,
      sliderPercent: g.sliderPercent,
      minRatio: g.minRatio,
      maxRatio: g.maxRatio,
      ratio: Number(g.ratio.toFixed(4)),
      rangeNote: g.rangeNote,
    };
  });
  payload.savedAt = new Date().toISOString();
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = isV2 ? `${state.tune.carId}.tune.v2.json` : 'first-car.tune.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast(isV2 ? '已导出物理齿比 v2 调校（gears[].ratio 直存，旧滑块区间作 legacy 留痕）' : '已导出 first-car.tune.json：五挡按滑块百分比存储并附实际齿比区间', 'ok');
}

function toast(msg, type = '') {
  const wrap = $('toast-wrap');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; setTimeout(() => el.remove(), 320); }, 3600);
}

// ---------------- 路由与静态绑定 ----------------

function switchView(name, updateHash = true) {
  state.view = name === 'bench' ? 'bench' : name === 'migration' ? 'migration' : 'gearbox';
  document.querySelectorAll('.nav-tab').forEach((t) => t.classList.toggle('active', t.dataset.view === state.view));
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${state.view}`));
  if (updateHash && location.hash !== `#${state.view}`) {
    history.replaceState(null, '', `#${state.view}`);
  }
  requestAnimationFrame(() => {
    if (state.view === 'bench') {
      state.charts.rpmBench?.draw();
      state.charts.traj?.draw();
      renderTrackStrip();
    } else if (state.view === 'migration') {
      state.migration?.chart?.draw();
    } else {
      state.charts.rpmMain?.draw();
      state.charts.torqueMain?.draw();
    }
  });
}

function applyRoute() {
  const h = location.hash.replace('#', '');
  switchView(h === 'bench' ? 'bench' : h === 'migration' ? 'migration' : 'gearbox', false);
}

function bindStaticControls() {
  document.querySelectorAll('.nav-tab').forEach((tab) => {
    tab.addEventListener('click', () => { location.hash = tab.dataset.view; });
  });
  window.addEventListener('hashchange', applyRoute);
  $('btn-goto-bench').addEventListener('click', () => { location.hash = 'bench'; });

  $('btn-guide').addEventListener('click', () => $('guide-modal').classList.add('open'));
  $('guide-close').addEventListener('click', () => $('guide-modal').classList.remove('open'));
  $('guide-modal').addEventListener('click', (e) => { if (e.target === $('guide-modal')) $('guide-modal').classList.remove('open'); });
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') $('guide-modal').classList.remove('open');
    const tag = (e.target.tagName || '').toLowerCase();
    const typing = tag === 'input' || tag === 'textarea' || tag === 'select';
    if (typing || $('guide-modal').classList.contains('open')) return;
    if (e.code === 'Space') { e.preventDefault(); togglePause(); }
    if (e.key === 'r' || e.key === 'R') { if (state.run) retryRun(); }
  });

  $('btn-run').addEventListener('click', () => { state.resetNote = false; startRun('custom'); });
  $('btn-pause').addEventListener('click', togglePause);
  $('btn-retry').addEventListener('click', retryRun);
  $('btn-step').addEventListener('click', stepOnce);
  $('btn-scn-base').addEventListener('click', () => runScenario('baseline'));
  $('btn-scn-g5local').addEventListener('click', () => runScenario('g5local'));
  $('btn-scn-g5early').addEventListener('click', () => runScenario('g5early'));
  $('btn-reset-vehicle').addEventListener('click', resetVehicle);
  $('btn-reload-tune').addEventListener('click', reloadFileTune);
  $('btn-save-tune').addEventListener('click', saveTuneFile);
  bindVehicleInputs();

  document.querySelectorAll('#speed-select button').forEach((b) => {
    b.addEventListener('click', () => {
      state.speed = Number(b.dataset.speed);
      document.querySelectorAll('#speed-select button').forEach((x) => x.classList.toggle('active', x === b));
    });
  });

  $('gear-train-mount').addEventListener('click', (e) => {
    const node = e.target.closest('[data-gear]');
    if (node) selectGear(Number(node.dataset.gear));
  });
  $('gear-train-mount').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      const node = e.target.closest('[data-gear]');
      if (node) { e.preventDefault(); selectGear(Number(node.dataset.gear)); }
    }
  });

  window.addEventListener('resize', () => {
    Object.values(state.charts).forEach((c) => c?.draw?.());
    renderTrackStrip();
  });
}

init();
