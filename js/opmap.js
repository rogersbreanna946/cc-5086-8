// 操作流程图（纯字符串 SVG，无 DOM 依赖）。
// 浏览器把返回值注入容器；tools/verify.mjs 用它生成 reports/operation-map.svg。
// 图中“当次结果”图钉按 state.result 落在对应结果节点上。

export const OP_MAP_STAGES = [
  { id: 1, title: '独立入口', desc: 'start.sh / index.html\n打开即五挡齿轮组', x: 80 },
  { id: 2, title: '移动齿比节点', desc: '滑块百分比 / 图上拖拽\n实际齿比区间映射', x: 264 },
  { id: 3, title: '手算一挡极速', desc: '轮径 × 末级传动 × 断油转速\n轨迹中标出对应点', x: 448 },
  { id: 4, title: '赛道试车台试跑', desc: '游戏逻辑推进五挡\n暂停 / 继续 / 重试', x: 632 },
  { id: 5, title: '交点核对与倒查', desc: '轮速↔转速满足齿比\n此前换挡记录分段', x: 816 },
  { id: 6, title: '整段轨迹验收', desc: '换挡落点 / 扭矩带\n极速与计时分段', x: 1000 },
];

export const OP_RESULT_NODES = [
  {
    id: 'handcalc',
    stage: 3,
    x: 448,
    title: '一挡手算点',
    lines: ['公式值与换挡落点互标', 'D / i0 / n断油 代入'],
  },
  {
    id: 'early-cut',
    stage: 4,
    x: 632,
    title: '末挡提前触顶',
    lines: ['五挡先到转速上限', '记录路线位置 x'],
  },
  {
    id: 'local-final',
    stage: 5,
    x: 816,
    title: '仅末挡局部变化',
    lines: ['一至四挡记录逐值一致', '差异收敛在五挡段'],
  },
  {
    id: 'pass',
    stage: 6,
    x: 1000,
    title: '验收通过',
    lines: ['交点残差 ≈ 0', '整段加速轨迹达标'],
  },
];

const W = 1120;
const H = 470;
const NODE_Y = 176;
const CARD_Y = 306;
const CARD_W = 182;
const CARD_H = 128;

const COLORS = {
  ink: '#0f172a',
  sub: '#64748b',
  line: '#cbd5e1',
  accent: '#2563eb',
  accentSoft: '#dbeafe',
  done: '#16a34a',
  warn: '#dc2626',
  warnSoft: '#fee2e2',
  amber: '#d97706',
  amberSoft: '#fef3c7',
  card: '#ffffff',
  dim: '#94a3b8',
};

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function pinPath(cx, cy, color) {
  // 地图钉：圆点 + 尖锥
  return `
    <g transform="translate(${cx},${cy})">
      <path d="M0,-14 C-9,-14 -15,-7.5 -15,0 C-15,10 0,18 0,18 C0,18 15,10 15,0 C15,-7.5 9,-14 0,-14 Z"
            fill="${color}" stroke="#ffffff" stroke-width="2"/>
      <circle cx="0" cy="-1" r="5" fill="#ffffff"/>
    </g>`;
}

export function operationMapSvg(state = {}) {
  const activeStage = state.activeStage ?? 0;
  const resultId = state.result ?? null;
  const paused = !!state.paused;
  const annot = state.annotation ?? null;

  let defs = `
  <defs>
    <marker id="oparrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M0,0 L10,5 L0,10 z" fill="${COLORS.line}"/>
    </marker>
    <marker id="oparrow-active" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M0,0 L10,5 L0,10 z" fill="${COLORS.accent}"/>
    </marker>
  </defs>`;

  let body = '';

  // 顶部标题条
  body += `
  <text x="24" y="34" font-size="19" font-weight="700" fill="${COLORS.ink}">五挡传动比编辑 · 操作流程图与当次结果位置</text>
  <text x="24" y="56" font-size="12.5" fill="${COLORS.sub}">沿流程操作：入口 → 移节点 → 手算标点 → 试车 → 核对倒查 → 轨迹验收；图钉标注本轮结果所处节点</text>`;

  // 主流程连线
  for (let i = 0; i < OP_MAP_STAGES.length - 1; i++) {
    const a = OP_MAP_STAGES[i];
    const b = OP_MAP_STAGES[i + 1];
    const done = activeStage >= b.id;
    body += `<line x1="${a.x + 30}" y1="${NODE_Y}" x2="${b.x - 30 - 4}" y2="${NODE_Y}"
      stroke="${done ? COLORS.accent : COLORS.line}" stroke-width="3" marker-end="url(#${done ? 'oparrow-active' : 'oparrow'})"/>`;
  }

  // 阶段节点 + 文字（标题在节点上方，避免与下垂连线交叉）
  for (const st of OP_MAP_STAGES) {
    const done = activeStage > st.id || (activeStage === st.id && resultId);
    const active = activeStage === st.id && !resultId;
    const isPausedHere = paused && st.id === 4;
    let fill = '#ffffff';
    let stroke = COLORS.line;
    let textFill = COLORS.sub;
    let numFill = COLORS.sub;
    if (done) { fill = COLORS.accent; stroke = COLORS.accent; numFill = '#ffffff'; textFill = COLORS.ink; }
    if (active) { fill = COLORS.accentSoft; stroke = COLORS.accent; numFill = COLORS.accent; textFill = COLORS.ink; }
    if (isPausedHere) { fill = COLORS.amberSoft; stroke = COLORS.amber; numFill = COLORS.amber; }
    body += `
    <g>
      <text x="${st.x}" y="${NODE_Y - 62}" text-anchor="middle" font-size="14.5" font-weight="700" fill="${textFill}">${esc(st.title)}</text>
      <text x="${st.x}" y="${NODE_Y - 47}" text-anchor="middle" font-size="10.5" fill="${COLORS.sub}">${esc(st.desc.split('\n')[0])}</text>
      <text x="${st.x}" y="${NODE_Y - 34}" text-anchor="middle" font-size="10.5" fill="${COLORS.sub}">${esc(st.desc.split('\n')[1] ?? '')}</text>
      ${active || isPausedHere ? `<circle cx="${st.x}" cy="${NODE_Y}" r="30" fill="none" stroke="${isPausedHere ? COLORS.amber : COLORS.accent}" stroke-width="2" class="opmap-pulse"/>` : ''}
      <circle cx="${st.x}" cy="${NODE_Y}" r="26" fill="${fill}" stroke="${stroke}" stroke-width="2.5"/>
      <text x="${st.x}" y="${NODE_Y + 6}" text-anchor="middle" font-size="17" font-weight="800" fill="${numFill}">${st.id}</text>
      ${isPausedHere ? `<g transform="translate(${st.x + 20},${NODE_Y - 20})"><rect x="-7" y="-8" width="14" height="16" rx="3" fill="${COLORS.amber}"/><rect x="-3.5" y="-5" width="2.4" height="10" fill="#fff"/><rect x="1.1" y="-5" width="2.4" height="10" fill="#fff"/></g>` : ''}
    </g>`;
  }

  // 阶段 -> 结果卡片的虚线连接
  for (const rn of OP_RESULT_NODES) {
    const st = OP_MAP_STAGES.find((s) => s.id === rn.stage);
    const active = resultId === rn.id;
    body += `<line x1="${st.x}" y1="${NODE_Y + 28}" x2="${rn.x}" y2="${CARD_Y - 6}"
      stroke="${active ? COLORS.accent : COLORS.line}" stroke-width="${active ? 2.5 : 1.6}" stroke-dasharray="5 5"/>`;
  }

  // 结果卡片
  for (const rn of OP_RESULT_NODES) {
    const active = resultId === rn.id;
    let accent = COLORS.accent;
    let soft = COLORS.accentSoft;
    if (rn.id === 'early-cut') { accent = COLORS.warn; soft = COLORS.warnSoft; }
    if (rn.id === 'local-final') { accent = '#7c3aed'; soft = '#ede9fe'; }
    if (rn.id === 'handcalc') { accent = COLORS.amber; soft = COLORS.amberSoft; }
    const x = rn.x - CARD_W / 2;
    body += `
    <g class="op-result" data-result="${rn.id}">
      <rect x="${x}" y="${CARD_Y}" width="${CARD_W}" height="${CARD_H}" rx="12"
        fill="${active ? soft : COLORS.card}" stroke="${active ? accent : COLORS.line}" stroke-width="${active ? 2.4 : 1.4}"
        ${active ? '' : 'opacity="0.72"'}/>
      <circle cx="${x + 20}" cy="${CARD_Y + 24}" r="7" fill="${active ? accent : COLORS.dim}"/>
      <text x="${x + 34}" y="${CARD_Y + 29}" font-size="13.5" font-weight="800" fill="${active ? accent : COLORS.sub}">${esc(rn.title)}</text>`;
    const lines = active && rn.id === 'early-cut' && annot
      ? [
          `路线位置 x = ${annot.xM} m`,
          `${annot.speedKmh} km/h @ ${annot.rpm} rpm`,
          `距终点剩 ${annot.remainingM} m`,
        ]
      : rn.lines;
    lines.forEach((ln, i) => {
      body += `<text x="${x + 16}" y="${CARD_Y + 56 + i * 20}" font-size="11.5" fill="${active ? COLORS.ink : COLORS.sub}">${esc(ln)}</text>`;
    });
    if (active) {
      body += pinPath(x + CARD_W - 16, CARD_Y + 16, accent);
      body += `<g transform="translate(${x + CARD_W - 64},${CARD_Y + CARD_H - 16})">
        <rect x="-46" y="-13" width="92" height="22" rx="11" fill="${accent}"/>
        <text x="0" y="2.5" text-anchor="middle" font-size="11.5" font-weight="700" fill="#ffffff">当次结果</text>
      </g>`;
    }
    body += `</g>`;
  }

  // 底部状态注记
  const footer = state.footer ?? '可复现输入：固定步长 1/120 s · 全油门关键帧 · 同调校重复试跑逐点一致';
  body += `<text x="24" y="456" font-size="11.5" fill="${COLORS.dim}">${esc(footer)}</text>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="操作流程图与当次结果位置">
  <style>
    .opmap-pulse { animation: opmap-pulse 1.6s ease-out infinite; }
    @keyframes opmap-pulse { 0% { opacity: .85; } 70% { opacity: 0; } 100% { opacity: 0; } }
    .op-result { transition: opacity .2s; }
  </style>
  ${defs}${body}</svg>`;
}
