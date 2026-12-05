// 旧档迁移视图编排：选择 v1 滑块旧档与速度曲线，执行两种来源的物理齿比转换，
// 展示单位检查、每挡原始范围/换算误差，并用同一驾驶输入重跑迁移前后两份调校做交点对比。
import { normalizeTune, cloneTune, runToEnd, handCalcGearTopSpeed } from './engine.js';
import {
  CONVERSION_SOURCES, validateLegacyTune, migrateTune, detectRpmUnit,
  adjudgeConversion, maxIntersectionChange,
} from './converter.js';
import { MigrationCompareChart, GEAR_COLORS } from './charts.js';

const $ = (id) => document.getElementById(id);

// 可选旧档与配套速度曲线（均为仓库内置夹具，HTTP 与 file:// 都能读取）
const TUNE_OPTIONS = [
  { file: 'data/legacy/legacy-stock.tune.json', label: '老车甲 · 原厂轮径 620mm（正常旧档）', curve: 'data/legacy/legacy-stock.speed-curve.json' },
  { file: 'data/legacy/legacy-resized.tune.json', label: '老车乙 · 换径车（出厂 620 → 现行 580mm）', curve: 'data/legacy/legacy-resized.speed-curve.json' },
  { file: 'data/legacy/legacy-broken.tune.json', label: '老车丙 · 故意缺字段（中断回归场景）', curve: 'data/legacy/legacy-stock.speed-curve.json' },
];
const CURVE_OPTIONS = [
  { file: 'data/legacy/legacy-stock.speed-curve.json', label: '老车甲实测曲线（正确 rpm）' },
  { file: 'data/legacy/legacy-resized.speed-curve.json', label: '老车乙实测曲线（测于出厂胎径）' },
  { file: 'data/legacy/legacy-stock.bad-unit-curve.json', label: '老车甲误换单位曲线（千转存储）' },
  { file: 'data/legacy/legacy-stock.sparse-curve.json', label: '老车甲稀疏曲线（五挡缺点）' },
  { file: '__none__', label: '不使用速度曲线（仅出厂复原）' },
];

export class MigrationController {
  constructor({ getInput, onMigrated, fetchJson }) {
    this.getInput = getInput;
    this.onMigrated = onMigrated;
    this.fetchJson = fetchJson;
    this.tunes = new Map();
    this.curves = new Map();
    this.chart = null;
    this.lastResult = null; // { before, after, beforeReport, afterReport, worst, judge }
  }

  async init() {
    for (const opt of TUNE_OPTIONS) this.tunes.set(opt.file, await this.fetchJson(opt.file, null));
    for (const opt of CURVE_OPTIONS) {
      if (opt.file === '__none__') continue;
      this.curves.set(opt.file, await this.fetchJson(opt.file, null));
    }
    this._fillSelect('mig-tune-select', TUNE_OPTIONS.map((o) => ({ value: o.file, label: o.label })));
    this._fillSelect('mig-curve-select', CURVE_OPTIONS.map((o) => ({ value: o.file, label: o.label })));
    // 默认曲线跟随所选旧档
    $('mig-tune-select').addEventListener('change', () => this._syncDefaultCurve());
    $('mig-tune-select').addEventListener('change', () => this.renderLegacySummary());
    $('mig-curve-select').addEventListener('change', () => this.renderUnitCheck());
    document.querySelectorAll('input[name="mig-source"]').forEach((r) => r.addEventListener('change', () => this.renderLegacySummary()));
    $('btn-migrate-run').addEventListener('click', () => this.runMigration());
    $('btn-migrate-retry').addEventListener('click', () => this.runMigration());
    $('btn-migrate-to-bench').addEventListener('click', () => this.sendToBench());
    this.chart = new MigrationCompareChart($('chart-migration'), {
      getBefore: () => this.lastResult?.before ?? null,
      getAfter: () => this.lastResult?.after ?? null,
      getWorst: () => this.lastResult?.worst ?? null,
    });
    this._syncDefaultCurve();
    this.renderLegacySummary();
    this.renderUnitCheck();
  }

  _fillSelect(id, opts) {
    const el = $(id);
    el.innerHTML = opts.map((o) => `<option value="${o.file ?? o.value}">${o.label}</option>`).join('');
  }

  _syncDefaultCurve() {
    const tuneFile = $('mig-tune-select').value;
    const def = TUNE_OPTIONS.find((o) => o.file === tuneFile)?.curve;
    if (def) $('mig-curve-select').value = def;
    this.renderUnitCheck();
  }

  _selectedSource() {
    return document.querySelector('input[name="mig-source"]:checked')?.value ?? CONVERSION_SOURCES.FACTORY;
  }

  _currentLegacy() {
    return this.tunes.get($('mig-tune-select').value) ?? null;
  }

  _currentCurve() {
    const f = $('mig-curve-select').value;
    return f === '__none__' ? null : (this.curves.get(f) ?? null);
  }

  renderLegacySummary() {
    const legacy = this._currentLegacy();
    const v = legacy?.vehicle;
    const source = this._selectedSource();
    if (!legacy || !v) { $('mig-legacy-summary').textContent = '旧档载入失败。'; return; }
    const factoryD = legacy.factoryWheelDiameterMm ?? v.wheelDiameterMm;
    const resized = factoryD !== v.wheelDiameterMm;
    $('mig-legacy-summary').innerHTML = `
      <div><b>${legacy.carName ?? legacy.carId}</b>（${legacy.schema}）</div>
      <div>现行胎径 D=<b>${v.wheelDiameterMm}</b>mm ｜ 出厂胎径 ${factoryDiameterHtml(factoryD, v.wheelDiameterMm)}</div>
      <div>末级 i₀=${v.finalDriveRatio} ｜ 断油 n=${v.fuelCutRpm} rpm</div>
      <div>换算来源：<b>${source === CONVERSION_SOURCES.FACTORY ? '出厂齿比复原' : '速度曲线反推'}</b>${resized ? ' ｜ <span style="color:var(--warn)">检测到换径，先还原原厂滑块基准</span>' : ''}</div>`;
  }

  renderUnitCheck() {
    const legacy = this._currentLegacy();
    const curve = this._currentCurve();
    const panel = $('mig-unit-panel');
    if (!legacy) { panel.innerHTML = '<div class="empty-state">旧档载入失败。</div>'; return; }
    if (!curve) { panel.innerHTML = '<div class="empty-state">当前未选择速度曲线；出厂复原模式不需要单位检查。</div>'; return; }
    const r = detectRpmUnit(legacy, curve);
    const verdictClass = r.unit === 'rpm' ? 'ok' : r.unit === 'kilo-rpm-stored' ? 'bad' : 'warn';
    const verdictText = r.unit === 'rpm' ? '单位正确（rpm）' : r.unit === 'kilo-rpm-stored' ? '检出误换单位（千转存储）' : '单位存疑';
    const rows = r.perGear.map((row) => `
      <div class="unit-row">
        <span class="tag g${row.gear}">G${row.gear}</span>
        <span>原值解读 <b>${fmt(row.candidates.rpm.ratio)}</b> ${row.candidates.rpm.inFactoryRange ? '<span class="tag ok">落区间</span>' : '<span class="tag bad">出区间</span>'}</span>
        <span style="margin-left:auto">×1000 解读 <b>${fmt(row.candidates['kilo-rpm-stored'].ratio)}</b> ${row.candidates['kilo-rpm-stored'].inFactoryRange ? '<span class="tag ok">落区间</span>' : '<span class="tag bad">出区间</span>'}</span>
      </div>`).join('');
    panel.innerHTML = `
      <div class="unit-row"><span class="unit-verdict" style="color:var(--${verdictClass === 'ok' ? 'ok' : verdictClass === 'bad' ? 'bad' : 'warn'})">${verdictText}</span><span style="color:var(--sub);font-size:11.5px;margin-left:auto">${r.note}</span></div>
      ${rows}`;
  }

  runMigration() {
    const legacy = this._currentLegacy();
    const curve = this._currentCurve();
    const source = this._selectedSource();
    const errEl = $('mig-error');
    errEl.hidden = true;

    const validation = validateLegacyTune(legacy);
    if (!validation.ok) {
      errEl.hidden = false;
      errEl.textContent = `旧档校验失败，转换中断（原件未被修改，可修复后从原件重新转换）：\n - ${validation.errors.join('\n - ')}`;
      $('mig-schema-badge').textContent = '已中断';
      $('mig-schema-badge').className = 'tag bad';
      this.lastResult = null;
      this._emptyTable();
      $('mig-compare-panel').innerHTML = '<div class="empty-state">转换被中断：请补全旧档字段后点「从原件重新转换」。</div>';
      this.chart.draw();
      return;
    }

    const result = migrateTune(legacy, { source, speedCurve: curve });
    if (!result.ok && result.tune === null) {
      errEl.hidden = false;
      errEl.textContent = `转换中断：\n - ${result.errors.join('\n - ')}`;
      return;
    }
    if (result.errors.length) {
      errEl.hidden = false;
      errEl.textContent = `部分挡位回退出厂齿比：\n - ${result.errors.join('\n - ')}`;
    }

    const input = this.getInput();
    const before = normalizeTune(cloneTune(legacy));
    const after = normalizeTune(cloneTune(result.tune));
    const beforeReport = runToEnd(before, input);
    const afterReport = runToEnd(after, input);
    const worst = maxIntersectionChange(beforeReport, afterReport);
    const judge = adjudgeConversion(before, after, beforeReport, afterReport);
    this.lastResult = { before, after, beforeReport, afterReport, worst, judge, migration: result };

    this.renderGearTable(result);
    this.renderCompare(judge, worst, result);
    this.chart.draw();
    $('mig-schema-badge').textContent = `${result.tune.schema} · ${source === CONVERSION_SOURCES.FACTORY ? '出厂复原' : '曲线反推'}`;
    $('mig-schema-badge').className = 'tag ok';
  }

  renderGearTable(result) {
    const tbody = $('mig-gear-tbody');
    tbody.innerHTML = result.report.gears.map((r) => `
      <tr>
        <td><span class="tag g${r.gear}">G${r.gear}</span></td>
        <td>${r.originalMinRatio.toFixed(2)}–${r.originalMaxRatio.toFixed(2)}</td>
        <td>${r.factoryRatio.toFixed(4)}</td>
        <td><b>${r.physicalRatio.toFixed(4)}</b></td>
        <td>${r.basis === CONVERSION_SOURCES.FACTORY ? '<span class="tag muted">出厂</span>' : '<span class="tag violet">曲线</span>'}</td>
        <td style="color:${Math.abs(r.conversionErrorPct) > 0.5 ? 'var(--bad)' : 'var(--ink-2)'}">${r.conversionErrorPct.toFixed(4)}%</td>
        <td>${r.withinFactoryRange ? '<span class="tag ok">是</span>' : '<span class="tag bad">否</span>'}</td>
      </tr>`).join('');
    const s = result.report.summary;
    $('mig-summary-line').innerHTML = `
      <span class="pill ${s.allPhysicalRatiosInFactoryRange ? 'ok' : 'bad'}">${s.allPhysicalRatiosInFactoryRange ? '全部落回出厂区间' : '有齿比越界'}</span>
      <span class="pill ${s.maxRelErrorPct < 0.5 ? 'ok' : 'warn'}">最大换算误差 ${s.maxRelErrorPct}%</span>
      <span class="pill muted">曲线来源 ${s.curveBasisCount} 挡 / 出厂来源 ${s.factoryBasisCount} 挡</span>
      <span style="display:block;margin-top:8px;color:var(--sub)">轮径：出厂 ${result.report.wheel.factoryWheelDiameterMm}mm → 现行 ${result.report.wheel.currentWheelDiameterMm}mm${result.report.wheel.resized ? '（换径）' : ''}；测量胎径 ${result.report.wheel.measuredWheelDiameterMm}mm</span>`;
  }

  renderCompare(judge, worst, result) {
    const tops = this.lastResult.after.gears.map((g, i) => handCalcGearTopSpeed(this.lastResult.after, i).speedKmh.toFixed(1));
    const panel = $('mig-compare-panel');
    panel.innerHTML = `
      <div class="compare-metric">
        <span class="cm">赛道裁决：<b style="color:var(--${judge.accepted ? 'ok' : 'bad'})">${judge.accepted ? '接受转换' : '拒绝'}</b></span>
        <span class="cm">断油轮速最大差：<b>${judge.maxRedlineSpeedDeltaPct}%</b>（容差 ${judge.wheelTolerancePct}%）</span>
        <span class="cm">交点不变量：<b style="color:var(--${judge.invariantAfter.pass ? 'ok' : 'bad'})">残差 ${judge.invariantAfter.maxResidualRpm} rpm</b></span>
        <span class="cm">最大交点变化：<b>x=${worst ? worst.xM.toFixed(1) : '—'}m G${worst ? worst.gear : '—'} Δn=${worst ? worst.deltaRpm.toFixed(0) : '—'}rpm</b></span>
      </div>
      <div class="mig-kv" style="padding:4px 2px 8px">
        <span class="k">迁移后各挡断油极速 km/h</span>
        <span>${tops.map((v, i) => `<span style="color:${GEAR_COLORS[i]};font-weight:800;margin-right:10px">G${i + 1} ${v}</span>`).join('')}</span>
      </div>
      <p class="chart-note" style="padding:0">${judge.reason}</p>`;
    $('legend-migration').innerHTML = `
      <span class="legend-item"><span class="legend-swatch" style="background:#94a3b8;height:3px"></span>迁移前滑块基准（灰虚线）</span>
      <span class="legend-item"><span class="legend-swatch" style="background:#2563eb;height:4px"></span>迁移后物理齿比（彩色实线）</span>
      <span class="legend-item"><span style="color:#7c3aed;font-weight:900">●</span>交点变化最大位置</span>`;
  }

  _emptyTable() {
    $('mig-gear-tbody').innerHTML = '<tr><td colspan="7" class="txt" style="text-align:center;color:var(--sub);padding:18px">转换中断，无结果。</td></tr>';
    $('mig-summary-line').textContent = '';
  }

  sendToBench() {
    if (!this.lastResult) {
      alert('请先成功执行一次转换，再迁入试车台。');
      return;
    }
    this.onMigrated(this.lastResult.after, this.lastResult.migration.tune);
  }
}

function fmt(v) {
  return v == null ? '—' : Number(v).toFixed(4);
}
function factoryDiameterHtml(factoryD, currentD) {
  return factoryD === currentD ? `${factoryD}mm（未换胎）` : `<b style="color:var(--warn)">${factoryD}mm</b>`;
}
