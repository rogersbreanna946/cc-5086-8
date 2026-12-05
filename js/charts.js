// Canvas 图表与 SVG 图形：转速-车速交点图（可拖齿比节点）、加速轨迹图、引擎工作区、路线条、齿轮组。
import { speedForRpm, handCalcGearTopSpeed, torqueAtRpm } from './engine.js';

export const GEAR_COLORS = ['#ef4444', '#f97316', '#ca8a04', '#16a34a', '#0891b2'];
export const GEAR_NAMES = ['一挡', '二挡', '三挡', '四挡', '五挡'];
const NODE_ANCHOR_RPM = 4200;

function setupCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  const w = Math.max(120, rect.width || canvas.clientWidth || 300);
  const h = Math.max(120, rect.height || canvas.clientHeight || 260);
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

function niceCeil(v, step) {
  return Math.ceil(v / step) * step;
}

function drawStar(ctx, cx, cy, rOuter, rInner, points = 5) {
  ctx.beginPath();
  for (let i = 0; i < points * 2; i++) {
    const r = i % 2 === 0 ? rOuter : rInner;
    const a = -Math.PI / 2 + (i * Math.PI) / points;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function triangle(ctx, cx, cy, r, rot = 0) {
  ctx.beginPath();
  for (let i = 0; i < 3; i++) {
    const a = rot - Math.PI / 2 + (i * 2 * Math.PI) / 3;
    const x = cx + Math.cos(a) * r;
    const y = cy + Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

// ================= 转速—车速交点图 =================

export class RpmSpeedChart {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.getTune = opts.getTune;
    this.getRun = opts.getRun || (() => null);
    this.onRatioChange = opts.onRatioChange || (() => {});
    this.onSelectGear = opts.onSelectGear || (() => {});
    this.selectedIndex = 0;
    this.dragIndex = -1;
    this.hoverIndex = -1;
    this.pad = { l: 58, r: 20, t: 18, b: 36 };
    this._bind();
    this.ro = new ResizeObserver(() => this.draw());
    this.ro.observe(canvas);
  }

  _bind() {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => this._down(e));
    c.addEventListener('pointermove', (e) => this._move(e));
    window.addEventListener('pointerup', () => { this.dragIndex = -1; c.style.cursor = 'default'; });
    c.addEventListener('pointerleave', () => { this.hoverIndex = -1; this.draw(); });
  }

  _pos(e) {
    const rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  _scales() {
    const tune = this.getTune();
    const { w, h } = setupCanvas(this.canvas);
    const p = this.pad;
    const pw = w - p.l - p.r;
    const ph = h - p.t - p.b;
    const cut = tune.vehicle.fuelCutRpm;
    let xMax = 260;
    for (const g of tune.gears) {
      const kmh = speedForRpm(cut, g.ratio, tune.vehicle.finalDriveRatio, tune.vehicle.wheelDiameterMm) * 3.6;
      xMax = Math.max(xMax, kmh * 1.08);
    }
    xMax = niceCeil(xMax, 40);
    const yMax = 8000;
    const px = (xKm) => p.l + (xKm / xMax) * pw;
    const py = (rpm) => p.t + ph - (rpm / yMax) * ph;
    return { w, h, p, pw, ph, xMax, yMax, px, py, tune };
  }

  _nodeData(i, s) {
    const g = s.tune.gears[i];
    const xKm = speedForRpm(NODE_ANCHOR_RPM, g.ratio, s.tune.vehicle.finalDriveRatio, s.tune.vehicle.wheelDiameterMm) * 3.6;
    return { x: s.px(xKm), y: s.py(NODE_ANCHOR_RPM), xKm };
  }

  _hitNode(pos) {
    const s = this._scales();
    let best = -1;
    let bestD = 18;
    for (let i = 0; i < 5; i++) {
      const n = this._nodeData(i, s);
      const d = Math.hypot(pos.x - n.x, pos.y - n.y);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }

  _down(e) {
    const pos = this._pos(e);
    const idx = this._hitNode(pos);
    if (idx >= 0) {
      this.dragIndex = idx;
      this.selectedIndex = idx;
      this.canvas.setPointerCapture?.(e.pointerId);
      this.canvas.style.cursor = 'grabbing';
      this.onSelectGear(idx);
      this.draw();
    }
  }

  _move(e) {
    const pos = this._pos(e);
    if (this.dragIndex >= 0) {
      const s = this._scales();
      const xKm = ((pos.x - s.p.l) / s.pw) * s.xMax;
      const tune = s.tune;
      const g = tune.gears[this.dragIndex];
      // 节点固定在 NODE_ANCHOR_RPM：由 x 反解齿比
      const ratio = (NODE_ANCHOR_RPM * Math.PI * (tune.vehicle.wheelDiameterMm / 1000) * 3.6) /
        (60 * tune.vehicle.finalDriveRatio * Math.max(1, xKm));
      const lo = g.legacy?.minRatio ?? g.minRatio;
      const hi = g.legacy?.maxRatio ?? g.maxRatio;
      const clamped = Math.min(hi, Math.max(lo, ratio));
      this.onRatioChange(this.dragIndex, clamped, 'node');
      this.draw();
      return;
    }
    const idx = this._hitNode(pos);
    if (idx !== this.hoverIndex) { this.hoverIndex = idx; this.canvas.style.cursor = idx >= 0 ? 'grab' : 'crosshair'; this.draw(); }
  }

  draw() {
    const { ctx, w, h } = setupCanvas(this.canvas);
    const s = this._scales();
    const { p, pw, ph, px, py, xMax, yMax, tune } = s;
    ctx.clearRect(0, 0, w, h);
    ctx.font = '11px system-ui, sans-serif';

    // 扭矩带
    const [bLo, bHi] = tune.torqueBandRpm;
    ctx.fillStyle = 'rgba(22,163,74,0.08)';
    ctx.fillRect(p.l, py(bHi), pw, py(bLo) - py(bHi));
    ctx.fillStyle = 'rgba(22,163,74,0.75)';
    ctx.textAlign = 'left';
    ctx.fillText(`扭矩带 ${bLo}–${bHi} rpm`, p.l + 8, py(bHi) + 14);

    // 网格 + 坐标轴
    ctx.strokeStyle = '#e8edf4';
    ctx.lineWidth = 1;
    ctx.fillStyle = '#64748b';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let rpm = 0; rpm <= yMax; rpm += 1000) {
      const y = py(rpm);
      ctx.beginPath(); ctx.moveTo(p.l, y); ctx.lineTo(p.l + pw, y); ctx.stroke();
      ctx.fillText(String(rpm), p.l - 8, y);
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let x = 0; x <= xMax; x += 40) {
      const xx = px(x);
      ctx.strokeStyle = '#eef2f7';
      ctx.beginPath(); ctx.moveTo(xx, p.t); ctx.lineTo(xx, p.t + ph); ctx.stroke();
      ctx.fillStyle = '#64748b';
      ctx.fillText(String(x), xx, p.t + ph + 8);
    }
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(p.l, p.t); ctx.lineTo(p.l, p.t + ph); ctx.lineTo(p.l + pw, p.t + ph); ctx.stroke();
    ctx.fillStyle = '#334155';
    ctx.font = '12px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('车速 v (km/h)', p.l + pw / 2, h - 6);
    ctx.save();
    ctx.translate(15, p.t + ph / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText('引擎转速 n (rpm)', 0, 0);
    ctx.restore();

    // 断油线
    const cut = tune.vehicle.fuelCutRpm;
    ctx.setLineDash([7, 5]);
    ctx.strokeStyle = 'rgba(220,38,38,.75)';
    ctx.lineWidth = 1.6;
    ctx.beginPath(); ctx.moveTo(p.l, py(cut)); ctx.lineTo(p.l + pw, py(cut)); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#dc2626';
    ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
    ctx.font = '700 11px system-ui';
    ctx.fillText(`断油/升挡 ${cut}`, p.l + 6, py(cut) - 3);

    // 五挡齿比关系线 + 断油端点
    tune.gears.forEach((g, i) => {
      const color = GEAR_COLORS[i];
      const xCut = speedForRpm(cut, g.ratio, tune.vehicle.finalDriveRatio, tune.vehicle.wheelDiameterMm) * 3.6;
      const ex = px(Math.min(xCut, xMax));
      const ey = py(cut);
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.92;
      ctx.lineWidth = this.selectedIndex === i ? 3.4 : 2.2;
      ctx.beginPath(); ctx.moveTo(px(0), py(0)); ctx.lineTo(ex, ey); ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.arc(ex, ey, 4.5, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.6; ctx.stroke();
      ctx.fillStyle = color;
      ctx.font = '800 11px system-ui';
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(`G${i + 1}`, ex + 6, ey - 8);
    });

    // 一挡手算星标（与一挡断油端点重合，略放大并加金标）
    const h1 = handCalcGearTopSpeed(tune, 0);
    const sx = px(h1.speedKmh);
    const sy = py(h1.rpm);
    ctx.fillStyle = '#f59e0b';
    ctx.strokeStyle = '#78350f';
    ctx.lineWidth = 1.4;
    drawStar(ctx, sx, sy, 11, 4.6);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#92400e';
    ctx.font = '800 11px system-ui';
    ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
    ctx.fillText(`一挡手算极速 ${h1.speedKmh.toFixed(1)} km/h`, sx + 12, sy + 16);

    // 本轮轨迹与交点
    const run = this.getRun();
    if (run && run.samples.length > 1) {
      ctx.strokeStyle = 'rgba(15,23,42,.22)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      run.samples.forEach((p, i) => {
        const x = px(p.v * 3.6);
        const y = py(p.rpm);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.stroke();

      // 换挡点
      for (const sh of run.shifts) {
        const x = px(sh.vKmh);
        const y = py(sh.rpm);
        ctx.fillStyle = GEAR_COLORS[sh.fromGear - 1];
        triangle(ctx, x, y, 7);
        ctx.fill();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke();
      }
      for (const ev of run.redlineEvents.filter((e) => e.kind === 'fuel-cut')) {
        const x = px(ev.vKmh); const y = py(ev.rpm);
        ctx.save(); ctx.translate(x, y); ctx.rotate(Math.PI / 4);
        ctx.fillStyle = '#dc2626'; ctx.fillRect(-6, -6, 12, 12);
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.strokeRect(-6, -6, 12, 12);
        ctx.restore();
      }

      const last = run.samples[run.samples.length - 1];
      const lx = px(last.v * 3.6);
      const ly = py(last.rpm);
      const pulse = (Date.now() % 1200) / 1200;
      ctx.beginPath(); ctx.arc(lx, ly, 8 + pulse * 14, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(37,99,235,${0.28 * (1 - pulse)})`; ctx.fill();
      ctx.beginPath(); ctx.arc(lx, ly, 7.5, 0, Math.PI * 2);
      ctx.fillStyle = GEAR_COLORS[last.gear - 1]; ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5; ctx.stroke();
      ctx.fillStyle = '#0f172a';
      ctx.font = '800 11.5px system-ui';
      ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
      ctx.fillText(`本轮交点 ${(last.v * 3.6).toFixed(0)} km/h · ${Math.round(last.rpm)} rpm · G${last.gear}`, lx + 11, ly - 10);
    } else {
      ctx.fillStyle = '#94a3b8';
      ctx.font = '12.5px system-ui';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('试跑后，本轮转速—车速交点将沿当前齿比线移动', p.l + pw / 2, p.t + ph * 0.55);
    }

    // 可拖拽齿比节点（锚定 4200 rpm）
    tune.gears.forEach((g, i) => {
      const n = this._nodeData(i, s);
      const color = GEAR_COLORS[i];
      const active = this.dragIndex === i || this.hoverIndex === i || this.selectedIndex === i;
      ctx.beginPath(); ctx.arc(n.x, n.y, active ? 12 : 9.5, 0, Math.PI * 2);
      ctx.fillStyle = '#ffffff'; ctx.fill();
      ctx.lineWidth = active ? 4 : 3; ctx.strokeStyle = color; ctx.stroke();
      ctx.beginPath(); ctx.arc(n.x, n.y, 3, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill();
      ctx.fillStyle = color;
      ctx.font = '900 11px system-ui';
      ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      ctx.fillText(`${i + 1}`, n.x, n.y - 12);
    });
  }
}

// ================= 整段加速轨迹图 =================

export class TrajectoryChart {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.getTune = opts.getTune;
    this.getInput = opts.getInput;
    this.getRun = opts.getRun || (() => null);
    this.hover = -1;
    this._bind();
    this.ro = new ResizeObserver(() => this.draw());
    this.ro.observe(canvas);
  }

  _bind() {
    this.canvas.addEventListener('mousemove', (e) => {
      const run = this.getRun();
      if (!run || !run.samples.length) return;
      const rect = this.canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const s = this._scales();
      const xM = ((mx - s.p.l) / s.pw) * s.xMax;
      let best = 0; let bd = Infinity;
      for (let i = 0; i < run.samples.length; i++) {
        const d = Math.abs(run.samples[i].x - xM);
        if (d < bd) { bd = d; best = i; }
      }
      this.hover = best;
      this.draw();
    });
    this.canvas.addEventListener('mouseleave', () => { this.hover = -1; this.draw(); });
  }

  _scales() {
    const tune = this.getTune();
    const input = this.getInput();
    const { w, h } = setupCanvas(this.canvas);
    const p = { l: 58, r: 20, t: 18, b: 40 };
    const pw = w - p.l - p.r;
    const ph = h - p.t - p.b;
    const xMax = input.trackLengthM;
    let yMax = 240;
    const run = this.getRun();
    if (run) for (const q of run.samples) yMax = Math.max(yMax, q.v * 3.6 * 1.12);
    const fifthCut = speedForRpm(tune.gears[4].ratio, tune.vehicle.finalDriveRatio, tune.vehicle.wheelDiameterMm, tune.vehicle.fuelCutRpm) * 3.6;
    yMax = Math.max(yMax, fifthCut * 1.05);
    yMax = niceCeil(yMax, 40);
    const px = (x) => p.l + (x / xMax) * pw;
    const py = (kmh) => p.t + ph - (kmh / yMax) * ph;
    return { w, h, p, pw, ph, xMax, yMax, px, py };
  }

  draw() {
    const { ctx, w, h } = setupCanvas(this.canvas);
    const s = this._scales();
    const { p, pw, ph, px, py, xMax, yMax } = s;
    const tune = this.getTune();
    const input = this.getInput();
    const run = this.getRun();
    ctx.clearRect(0, 0, w, h);
    ctx.font = '11px system-ui';

    // 网格
    ctx.strokeStyle = '#e8edf4'; ctx.fillStyle = '#64748b'; ctx.lineWidth = 1;
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (let y = 0; y <= yMax; y += 40) {
      const yy = py(y);
      ctx.beginPath(); ctx.moveTo(p.l, yy); ctx.lineTo(p.l + pw, yy); ctx.stroke();
      ctx.fillText(String(y), p.l - 8, yy);
    }
    // 路线标记
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (const m of input.routeMarkersM ?? []) {
      const xx = px(m);
      ctx.strokeStyle = m === xMax ? 'rgba(37,99,235,.55)' : '#e2e8f0';
      ctx.setLineDash(m === xMax ? [6, 4] : [3, 4]);
      ctx.beginPath(); ctx.moveTo(xx, p.t); ctx.lineTo(xx, p.t + ph); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = m === xMax ? '#2563eb' : '#94a3b8';
      ctx.fillText(m === xMax ? `终点 ${m}m` : `${m}`, xx, p.t + ph + 8);
    }
    ctx.strokeStyle = '#94a3b8'; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(p.l, p.t); ctx.lineTo(p.l, p.t + ph); ctx.lineTo(p.l + pw, p.t + ph); ctx.stroke();
    ctx.fillStyle = '#334155'; ctx.font = '12px system-ui';
    ctx.fillText('路线位置 x (m)', p.l + pw / 2, h - 8);
    ctx.save(); ctx.translate(15, p.t + ph / 2); ctx.rotate(-Math.PI / 2);
    ctx.fillText('车速 (km/h)', 0, 0); ctx.restore();

    if (!run || run.samples.length < 2) {
      ctx.fillStyle = '#94a3b8'; ctx.font = '13px system-ui';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('点击「试跑」或规定场景，整段加速轨迹将在此逐点生长', p.l + pw / 2, p.t + ph / 2);
      return;
    }

    // 按挡位着色的轨迹
    ctx.lineWidth = 2.6; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    for (let i = 1; i < run.samples.length; i++) {
      const a = run.samples[i - 1]; const b = run.samples[i];
      ctx.strokeStyle = GEAR_COLORS[b.gear - 1];
      ctx.beginPath();
      ctx.moveTo(px(a.x), py(a.v * 3.6));
      ctx.lineTo(px(b.x), py(b.v * 3.6));
      ctx.stroke();
    }

    // 换挡落点
    for (const sh of run.shifts) {
      const x = px(sh.x); const y = py(sh.vKmh);
      ctx.fillStyle = GEAR_COLORS[sh.fromGear - 1];
      triangle(ctx, x, y, 7); ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.fillStyle = GEAR_COLORS[sh.fromGear - 1];
      ctx.font = '800 10.5px system-ui';
      ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      ctx.fillText(`G${sh.fromGear}↑ ${sh.x.toFixed(0)}m`, x, y - 10);
    }
    // 末挡触顶
    for (const ev of run.redlineEvents.filter((e) => e.kind === 'fuel-cut')) {
      const x = px(ev.x); const y = py(ev.vKmh);
      ctx.fillStyle = '#dc2626';
      ctx.beginPath(); ctx.arc(x, y, 8, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();
      ctx.fillStyle = '#dc2626'; ctx.font = '900 11px system-ui';
      ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
      ctx.fillText(`末挡提前触顶 x=${ev.x.toFixed(0)}m`, x + 10, y - 8);
    }

    // 一挡手算点（金星，标在一挡换挡路线位置与手算速度高度）
    const h1 = handCalcGearTopSpeed(tune, 0);
    const sh1 = run.shifts[0];
    if (sh1) {
      const x = px(sh1.x); const y = py(h1.speedKmh);
      ctx.fillStyle = '#f59e0b'; ctx.strokeStyle = '#78350f'; ctx.lineWidth = 1.6;
      drawStar(ctx, x, y, 12, 5); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#92400e'; ctx.font = '900 11px system-ui';
      ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillText(`一挡手算极速 ${h1.speedKmh.toFixed(1)} km/h`, x + 14, y + 6);
    }

    // 最新点
    const last = run.samples[run.samples.length - 1];
    const lx = px(last.x); const ly = py(last.v * 3.6);
    ctx.beginPath(); ctx.arc(lx, ly, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = GEAR_COLORS[last.gear - 1]; ctx.fill();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();

    // 悬停十字 + 提示
    if (this.hover >= 0 && this.hover < run.samples.length) {
      const q = run.samples[this.hover];
      const hx = px(q.x); const hy = py(q.v * 3.6);
      ctx.strokeStyle = 'rgba(15,23,42,.35)'; ctx.lineWidth = 1; ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(hx, p.t); ctx.lineTo(hx, p.t + ph); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(p.l, hy); ctx.lineTo(p.l + pw, hy); ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath(); ctx.arc(hx, hy, 5, 0, Math.PI * 2); ctx.fillStyle = '#0f172a'; ctx.fill();
      const lines = [
        `t=${q.t.toFixed(2)}s  x=${q.x.toFixed(1)}m`,
        `v=${(q.v * 3.6).toFixed(1)} km/h  n=${q.rpm.toFixed(0)} rpm`,
        `G${q.gear}${q.clutchSlip ? '（起步滑摩）' : ''}${q.fuelCut ? ' · 断油' : ''}`,
      ];
      ctx.font = '11.5px system-ui';
      const bw = 196; const bh = 62;
      let bx = hx + 12; if (bx + bw > w - 4) bx = hx - bw - 12;
      let by = hy - 66; if (by < p.t + 4) by = hy + 12;
      ctx.fillStyle = 'rgba(15,23,42,.92)';
      roundRect(ctx, bx, by, bw, bh, 8); ctx.fill();
      ctx.fillStyle = '#e2e8f0'; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      lines.forEach((ln, i) => ctx.fillText(ln, bx + 10, by + 8 + i * 18));
    }
  }
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

// ================= 引擎工作区扭矩图 =================

export class TorqueChart {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.getTune = opts.getTune;
    this.getRun = opts.getRun || (() => null);
    this.ro = new ResizeObserver(() => this.draw());
    this.ro.observe(canvas);
  }

  draw() {
    const { ctx, w, h } = setupCanvas(this.canvas);
    const tune = this.getTune();
    const run = this.getRun();
    const p = { l: 48, r: 16, t: 14, b: 34 };
    const pw = w - p.l - p.r;
    const ph = h - p.t - p.b;
    const xMin = 700; const xMax = 7800; const yMax = 260;
    const px = (rpm) => p.l + ((rpm - xMin) / (xMax - xMin)) * pw;
    const py = (t) => p.t + ph - (t / yMax) * ph;
    ctx.clearRect(0, 0, w, h);
    ctx.font = '11px system-ui';

    const [bLo, bHi] = tune.torqueBandRpm;
    ctx.fillStyle = 'rgba(22,163,74,.08)';
    ctx.fillRect(px(bLo), p.t, px(bHi) - px(bLo), ph);
    ctx.fillStyle = 'rgba(22,163,74,.8)';
    ctx.textAlign = 'left'; ctx.textBaseline = 'top';
    ctx.fillText('扭矩带', px(bLo) + 6, p.t + 4);

    ctx.strokeStyle = '#e8edf4'; ctx.fillStyle = '#64748b'; ctx.lineWidth = 1;
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (let t = 0; t <= yMax; t += 50) {
      const y = py(t);
      ctx.beginPath(); ctx.moveTo(p.l, y); ctx.lineTo(p.l + pw, y); ctx.stroke();
      ctx.fillText(String(t), p.l - 7, y);
    }
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (let rpm = 1000; rpm <= 7000; rpm += 1000) {
      ctx.fillText(String(rpm), px(rpm), p.t + ph + 8);
    }
    ctx.strokeStyle = '#94a3b8'; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(p.l, p.t); ctx.lineTo(p.l, p.t + ph); ctx.lineTo(p.l + pw, p.t + ph); ctx.stroke();
    ctx.fillStyle = '#334155'; ctx.font = '12px system-ui';
    ctx.fillText('引擎转速 n (rpm)', p.l + pw / 2, h - 6);
    ctx.save(); ctx.translate(13, p.t + ph / 2); ctx.rotate(-Math.PI / 2);
    ctx.fillText('扭矩 (N·m)', 0, 0); ctx.restore();

    const curve = tune.engineTorqueCurveNm;
    const grad = ctx.createLinearGradient(0, p.t, 0, p.t + ph);
    grad.addColorStop(0, 'rgba(37,99,235,.28)');
    grad.addColorStop(1, 'rgba(37,99,235,.02)');
    ctx.beginPath();
    curve.forEach(([rpm, t], i) => { const x = px(rpm), y = py(t); i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y); });
    ctx.lineTo(px(curve[curve.length - 1][0]), py(0));
    ctx.lineTo(px(curve[0][0]), py(0));
    ctx.closePath(); ctx.fillStyle = grad; ctx.fill();

    ctx.beginPath();
    curve.forEach(([rpm, t], i) => { const x = px(rpm), y = py(t); i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y); });
    ctx.strokeStyle = '#2563eb'; ctx.lineWidth = 2.6; ctx.stroke();

    let peak = curve[0];
    for (const pt of curve) if (pt[1] > peak[1]) peak = pt;
    ctx.fillStyle = '#1d4ed8';
    ctx.beginPath(); ctx.arc(px(peak[0]), py(peak[1]), 4, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#1d4ed8'; ctx.font = '700 10.5px system-ui';
    ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
    ctx.fillText(`峰值 ${peak[1]} N·m @ ${peak[0]}`, px(peak[0]) + 8, py(peak[1]) - 4);

    if (run && run.samples.length) {
      const last = run.samples[run.samples.length - 1];
      const tq = torqueAtRpm(tune, last.rpm);
      const x = px(Math.min(xMax, Math.max(xMin, last.rpm)));
      const y = py(tq);
      ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2);
      ctx.fillStyle = GEAR_COLORS[last.gear - 1]; ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5; ctx.stroke();
      ctx.fillStyle = '#0f172a'; ctx.font = '800 11.5px system-ui';
      ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
      ctx.fillText(`工作点 ${Math.round(tq)} N·m`, x + 10, y - 8);
    }
  }
}

// ================= 赛道路线条 SVG =================

export function trackStripSvg(run, input, tune) {
  const W = 1080;
  const H = 132;
  const x0 = 46; const x1 = W - 24;
  const X = (m) => x0 + (m / input.trackLengthM) * (x1 - x0);
  let s = `<svg viewBox="0 0 ${W} ${H}" width="100%" style="display:block" role="img" aria-label="赛道路线与触顶位置">`;
  s += `<rect x="${x0}" y="52" width="${x1 - x0}" height="14" rx="7" fill="#e2e8f0"/>`;
  s += `<rect x="${x0}" y="52" width="${x1 - x0}" height="14" rx="7" fill="url(#stripGrad)"/>`;
  s += `<defs><linearGradient id="stripGrad" x1="0" x2="1"><stop offset="0" stop-color="#94a3b8"/><stop offset="1" stop-color="#2563eb"/></linearGradient></defs>`;
  for (const m of input.routeMarkersM ?? []) {
    const x = X(m);
    s += `<line x1="${x}" y1="46" x2="${x}" y2="72" stroke="${m === input.trackLengthM ? '#2563eb' : '#cbd5e1'}" stroke-width="2"/>`;
    s += `<text x="${x}" y="92" text-anchor="middle" font-size="11" fill="#64748b" font-family="system-ui">${m}m</text>`;
  }
  s += `<text x="${x0}" y="24" font-size="12.5" font-weight="700" fill="#0f172a">试车台直线 ${input.trackLengthM} m</text>`;

  if (run) {
    for (const sh of run.shifts) {
      const x = X(sh.x);
      const c = GEAR_COLORS[sh.fromGear - 1];
      s += `<g><path d="M${x},50 L${x - 7},38 L${x + 7},38 Z" fill="${c}" stroke="#fff" stroke-width="1.5"/>
        <text x="${x}" y="34" text-anchor="middle" font-size="10.5" font-weight="800" fill="${c}" font-family="system-ui">G${sh.fromGear}↑</text></g>`;
    }
    for (const ev of run.redlineEvents.filter((e) => e.kind === 'fuel-cut')) {
      const x = X(ev.x);
      s += `<g><line x1="${x}" y1="40" x2="${x}" y2="104" stroke="#dc2626" stroke-width="2" stroke-dasharray="4 3"/>
        <path d="M${x},104 L${x - 8},118 L${x + 8},118 Z" fill="#dc2626"/>
        <text x="${x}" y="128" text-anchor="middle" font-size="11" font-weight="800" fill="#dc2626" font-family="system-ui">末挡触顶 ${ev.x.toFixed(0)}m</text></g>`;
    }
    const last = run.samples[run.samples.length - 1];
    if (last) {
      const x = X(Math.min(last.x, input.trackLengthM));
      s += `<circle cx="${x}" cy="59" r="8" fill="${GEAR_COLORS[last.gear - 1]}" stroke="#fff" stroke-width="2.5"/>`;
    }
  } else {
    s += `<text x="${(x0 + x1) / 2}" y="64" text-anchor="middle" font-size="12" fill="#94a3b8" font-family="system-ui">试跑后显示换挡与触顶位置</text>`;
  }
  s += `</svg>`;
  return s;
}

// ================= 迁移前/后转速—车速交点对比图 =================
// 同一画布叠加迁移前后两份调校的五挡齿比关系线，并标注断油端点与最大交点变化位置。

export class MigrationCompareChart {
  constructor(canvas, opts = {}) {
    this.canvas = canvas;
    this.getBefore = opts.getBefore || (() => null);
    this.getAfter = opts.getAfter || (() => null);
    this.getWorst = opts.getWorst || (() => null);
    this.ro = new ResizeObserver(() => this.draw());
    this.ro.observe(canvas);
  }

  _scales(before, after) {
    const { ctx, w, h } = setupCanvas(this.canvas);
    const p = { l: 58, r: 20, t: 18, b: 40 };
    const pw = w - p.l - p.r;
    const ph = h - p.t - p.b;
    const tunes = [before, after].filter(Boolean);
    const cut = Math.max(...tunes.map((t) => t.vehicle.fuelCutRpm));
    let xMax = 260;
    for (const t of tunes) {
      for (const g of t.gears) {
        const kmh = speedForRpm(t.vehicle.fuelCutRpm, g.ratio, t.vehicle.finalDriveRatio, t.vehicle.wheelDiameterMm) * 3.6;
        xMax = Math.max(xMax, kmh * 1.08);
      }
    }
    xMax = niceCeil(xMax, 40);
    const yMax = 8000;
    return { ctx, w, h, p, pw, ph, xMax, yMax, px: (xKm) => p.l + (xKm / xMax) * pw, py: (rpm) => p.t + ph - (rpm / yMax) * ph, cut };
  }

  draw() {
    const before = this.getBefore();
    const after = this.getAfter();
    const { ctx, w, h, p, pw, ph, px, py, xMax, yMax, cut } = this._scales(before, after);
    ctx.clearRect(0, 0, w, h);
    ctx.font = '11px system-ui, sans-serif';
    if (!before || !after) {
      ctx.fillStyle = '#94a3b8';
      ctx.font = '13px system-ui';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText('执行转换后，迁移前（灰虚线）与迁移后（彩色实线）的交点线将在此叠加对比', p.l + pw / 2, p.t + ph / 2);
      return;
    }

    // 网格
    ctx.strokeStyle = '#e8edf4'; ctx.fillStyle = '#64748b'; ctx.lineWidth = 1;
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (let rpm = 0; rpm <= yMax; rpm += 1000) {
      const y = py(rpm);
      ctx.beginPath(); ctx.moveTo(p.l, y); ctx.lineTo(p.l + pw, y); ctx.stroke();
      ctx.fillText(String(rpm), p.l - 8, y);
    }
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (let x = 0; x <= xMax; x += 40) {
      const xx = px(x);
      ctx.strokeStyle = '#eef2f7';
      ctx.beginPath(); ctx.moveTo(xx, p.t); ctx.lineTo(xx, p.t + ph); ctx.stroke();
      ctx.fillStyle = '#64748b';
      ctx.fillText(String(x), xx, p.t + ph + 8);
    }
    ctx.strokeStyle = '#94a3b8'; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(p.l, p.t); ctx.lineTo(p.l, p.t + ph); ctx.lineTo(p.l + pw, p.t + ph); ctx.stroke();
    ctx.fillStyle = '#334155'; ctx.font = '12px system-ui'; ctx.textAlign = 'center';
    ctx.fillText('车速 v (km/h)', p.l + pw / 2, h - 8);
    ctx.save(); ctx.translate(15, p.t + ph / 2); ctx.rotate(-Math.PI / 2);
    ctx.fillText('引擎转速 n (rpm)', 0, 0); ctx.restore();

    // 断油线
    ctx.setLineDash([7, 5]); ctx.strokeStyle = 'rgba(220,38,38,.7)'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(p.l, py(cut)); ctx.lineTo(p.l + pw, py(cut)); ctx.stroke();
    ctx.setLineDash([]);

    const drawSet = (tune, dashed, alpha) => {
      tune.gears.forEach((g, i) => {
        const color = GEAR_COLORS[i];
        const xCut = speedForRpm(tune.vehicle.fuelCutRpm, g.ratio, tune.vehicle.finalDriveRatio, tune.vehicle.wheelDiameterMm) * 3.6;
        const ex = px(Math.min(xCut, xMax));
        const ey = py(tune.vehicle.fuelCutRpm);
        ctx.strokeStyle = color;
        ctx.globalAlpha = alpha;
        ctx.lineWidth = dashed ? 1.8 : 2.8;
        ctx.setLineDash(dashed ? [6, 5] : []);
        ctx.beginPath(); ctx.moveTo(px(0), py(0)); ctx.lineTo(ex, ey); ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
        if (!dashed) {
          ctx.fillStyle = color;
          ctx.beginPath(); ctx.arc(ex, ey, 4.5, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke();
        }
      });
    };
    drawSet(before, true, 0.55);
    drawSet(after, false, 0.95);

    // 最大交点变化位置
    const worst = this.getWorst();
    if (worst) {
      const x = px(worst.afterSpeedKmh);
      const y = py(worst.afterRpm);
      ctx.strokeStyle = '#7c3aed'; ctx.lineWidth = 1.6; ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(x, p.t); ctx.lineTo(x, p.t + ph); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#7c3aed';
      ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();
      ctx.font = '800 11.5px system-ui'; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
      ctx.fillText(`交点变化最大 x=${worst.xM.toFixed(0)}m G${worst.gear} Δn=${worst.deltaRpm.toFixed(0)}rpm`, x + 10, y - 8);
    }

    ctx.font = '11.5px system-ui'; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('— — 迁移前（滑块基准）   —— 迁移后（物理齿比）', p.l + 8, p.t + 14);
  }
}

// ================= 五挡齿轮组 SVG（齿轮形状） =================

function gearShapePath(cx, cy, rOuter, rRoot, teeth) {
  const pts = [];
  for (let i = 0; i < teeth; i++) {
    const a0 = (i / teeth) * Math.PI * 2;
    const step = (Math.PI * 2) / teeth;
    pts.push([cx + Math.cos(a0) * rRoot, cy + Math.sin(a0) * rRoot]);
    pts.push([cx + Math.cos(a0 + step * 0.18) * rOuter, cy + Math.sin(a0 + step * 0.18) * rOuter]);
    pts.push([cx + Math.cos(a0 + step * 0.5) * rOuter, cy + Math.sin(a0 + step * 0.5) * rOuter]);
    pts.push([cx + Math.cos(a0 + step * 0.68) * rRoot, cy + Math.sin(a0 + step * 0.68) * rRoot]);
  }
  return pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ') + ' Z';
}

export function gearTrainSvg(tune, selectedIndex = 0, liveGear = -1) {
  const W = 980; const H = 210;
  const xs = [95, 275, 455, 635, 815];
  const cy = 96;
  let s = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg">`;
  // 传动轴
  s += `<line x1="40" y1="${cy}" x2="900" y2="${cy}" stroke="#94a3b8" stroke-width="10" stroke-linecap="round"/>`;
  s += `<line x1="40" y1="${cy}" x2="900" y2="${cy}" stroke="#cbd5e1" stroke-width="4" stroke-linecap="round"/>`;
  tune.gears.forEach((g, i) => {
    const x = xs[i];
    const rOuter = 20 + g.ratio * 6.2; // 齿比越大齿轮越大（2.8→37，4.2→46；0.62→24）
    const rRoot = rOuter - 6;
    const color = GEAR_COLORS[i];
    const selected = i === selectedIndex;
    const live = i === liveGear;
    s += `<g class="gear-node-btn" data-gear="${i}" tabindex="0" role="button" aria-label="选择${g.name}">`;
    s += `<circle class="gear-hit" cx="${x}" cy="${cy}" r="${rOuter + 14}"/>`;
    if (selected || live) {
      s += `<circle cx="${x}" cy="${cy}" r="${rOuter + 9}" fill="none" stroke="${live ? color : '#2563eb'}" stroke-width="${live ? 4 : 2.5}" ${live ? '' : 'stroke-dasharray="6 4"'}/>`;
    }
    s += `<path d="${gearShapePath(x, cy, rOuter, rRoot, 14)}" fill="${color}" opacity="0.9" stroke="#0f172a" stroke-width="1.4"/>`;
    s += `<circle cx="${x}" cy="${cy}" r="${rRoot * 0.52}" fill="#f8fafc" stroke="#0f172a" stroke-width="1.6"/>`;
    s += `<circle cx="${x}" cy="${cy}" r="5" fill="#0f172a"/>`;
    s += `<text x="${x}" y="${cy + 4}" text-anchor="middle" font-size="13" font-weight="900" fill="${color === '#ca8a04' ? '#713f12' : '#ffffff'}" font-family="system-ui">${i + 1}</text>`;
    s += `<text x="${x}" y="${cy + rOuter + 26}" text-anchor="middle" font-size="14" font-weight="800" fill="#0f172a" font-family="system-ui">${g.name} · ${g.ratio.toFixed(3)}</text>`;
    const pct = g.sliderPercent ?? g.legacy?.sliderPercent;
    const lo = g.minRatio ?? g.legacy?.minRatio;
    const hi = g.maxRatio ?? g.legacy?.maxRatio;
    s += `<text x="${x}" y="${cy + rOuter + 44}" text-anchor="middle" font-size="11.5" fill="#64748b" font-family="ui-monospace,monospace">${pct != null ? `滑块 ${pct}%｜` : ''}区间 ${lo}–${hi}</text>`;
    if (i < 4) {
      s += `<g><path d="M${x + rOuter + 14},${cy - 8} L${x + 70 - rOuter * 0.2},${cy} L${x + rOuter + 14},${cy + 8}" fill="none" stroke="#64748b" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
        <text x="${x + 78}" y="${cy - 14}" text-anchor="middle" font-size="10.5" fill="#64748b" font-family="system-ui">升挡</text></g>`;
    }
    s += `</g>`;
  });
  s += `</svg>`;
  return s;
}
