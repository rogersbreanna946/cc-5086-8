// 浏览器端到端冒烟：用 Playwright 驱动真实 Chromium 打开图形入口，
// 覆盖：齿轮组入口渲染、画布节点拖拽、滑块联动、场景③末挡提前触顶全流程、
// 换挡表/审计/验收/操作图、暂停/单步/继续/重试、指南模态、bench.html 直达。
//
// 用法：
//   LD_LIBRARY_PATH=/path/to/extra-libs node tools/ui-smoke.mjs
//   UI_BASE=http://127.0.0.1:8123 node tools/ui-smoke.mjs
// 依赖 playwright（本仓库验证时以 --no-save 安装，不进入 package.json 依赖）。
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPORTS = join(ROOT, 'reports');
mkdirSync(REPORTS, { recursive: true });
const BASE = process.env.UI_BASE || 'http://127.0.0.1:8123';
const STARTED = Date.now();

const checks = [];
const screenshots = [];
const consoleErrors = [];
const pageErrors = [];
const failedRequests = [];

function check(name, cond, detail = '') {
  checks.push({ name, ok: !!cond, detail: String(detail).slice(0, 500) });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${String(detail).slice(0, 160)}` : ''}`);
  if (!cond) process.exitCode = 1;
}

async function shot(page, name, target) {
  const file = join(REPORTS, name);
  try {
    if (target) await target.screenshot({ path: file });
    else {
      await page.evaluate(() => document.querySelectorAll('#toast-wrap .toast').forEach((t) => t.remove()));
      await page.screenshot({ path: file, fullPage: true });
    }
    screenshots.push(`reports/${name}`);
    console.log(`SHOT  reports/${name}`);
  } catch (e) {
    check(`截图 ${name}`, false, e.message);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitDone(page, label, timeoutMs = 120000) {
  await page.waitForFunction(
    () => (document.querySelector('#status-text')?.textContent || '').includes('试跑完成'),
    null,
    { timeout: timeoutMs },
  );
  await sleep(150); // 等 finishRun 内同步渲染收尾
  const text = await page.textContent('#status-text');
  check(`${label}：状态到达“试跑完成”`, text.includes('试跑完成'), text.trim());
  return text.trim();
}

// 复刻 RpmSpeedChart 的坐标映射，返回 G5 节点当前视口坐标与拖到右缘的目标坐标。
function dragGeometry() {
  const anchor = 4200;
  const pad = { l: 58, r: 20, t: 18, b: 36 };
  const canvas = document.querySelector('#chart-rpm-speed-main');
  const rect = canvas.getBoundingClientRect();
  const W = Math.max(120, rect.width || canvas.clientWidth || 300);
  const H = Math.max(120, rect.height || canvas.clientHeight || 260);
  const pw = W - pad.l - pad.r;
  const ph = H - pad.t - pad.b;
  const D = parseFloat(document.querySelector('#inp-wheel-d').value) / 1000;
  const i0 = parseFloat(document.querySelector('#inp-final').value);
  const cut = parseFloat(document.querySelector('#inp-cut-rpm').value);
  const ratios = [...document.querySelectorAll('#gear-sliders-main .gear-row [data-role="ratio"]')]
    .map((el) => parseFloat(el.textContent));
  let xMax = 260;
  for (const g of ratios) {
    const kmh = (cut * Math.PI * D) / (60 * i0 * g) * 3.6;
    xMax = Math.max(xMax, kmh * 1.08);
  }
  xMax = Math.ceil(xMax / 40) * 40;
  const px = (x) => pad.l + (x / xMax) * pw;
  const py = (rpm) => pad.t + ph - (rpm / 8000) * ph;
  const xKmAt = (rpm, g) => (rpm * Math.PI * D * 3.6) / (60 * i0 * g);
  const g5 = ratios[4];
  const startLocal = { x: px(xKmAt(anchor, g5)), y: py(anchor) };
  const targetLocal = { x: pad.l + pw - 12, y: py(anchor) };
  return {
    rect: { left: rect.left, top: rect.top }, W, H, xMax,
    start: { x: rect.left + startLocal.x, y: rect.top + startLocal.y },
    target: { x: rect.left + targetLocal.x, y: rect.top + targetLocal.y },
    g5RatioBefore: g5,
  };
}

async function main() {
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking'],
  });
  const context = await browser.newContext({ viewport: { width: 1680, height: 1050 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(err.stack || err.message));
  page.on('requestfailed', (req) => failedRequests.push(`${req.method()} ${req.url()} :: ${req.failure()?.errorText}`));

  // ---------- 1. 独立图形入口：打开即五挡齿轮组 ----------
  await page.goto(`${BASE}/index.html#gearbox`, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForSelector('#gear-sliders-main .gear-row:nth-child(5) input', { timeout: 15000 });
  await page.waitForSelector('#gear-train-mount svg [data-gear="4"]', { timeout: 15000 });
  const title = await page.title();
  check('页面标题正确', title.includes('传动比编辑台'), title);
  const viewGearboxActive = await page.$eval('#view-gearbox', (el) => el.classList.contains('active'));
  check('默认 hash=gearbox 且齿轮组视图激活', viewGearboxActive);
  const rowCount = await page.locator('#gear-sliders-main .gear-row').count();
  check('主调校区有 5 个挡位列', rowCount === 5, `rows=${rowCount}`);
  const trainGears = await page.locator('#gear-train-mount [data-gear]').count();
  check('SVG 齿轮组有 5 个可点击齿轮', trainGears === 5, `gears=${trainGears}`);
  const handText = await page.textContent('#handcalc-main');
  check('手算卡给出一挡极速 ≈60.20 km/h', /60\.20/.test(handText), handText.replace(/\s+/g, ' ').slice(0, 220));
  const opmapGear = await page.textContent('#opmap-gearbox');
  check('齿轮组页操作图已渲染（含流程节点）', opmapGear.includes('入口') && opmapGear.includes('轨迹验收'), opmapGear.replace(/\s+/g, ' ').slice(0, 160));
  const bannerHidden = await page.$eval('#file-banner', (el) => el.textContent.trim() === '');
  check('JSON 调校/输入正常 fetch，无兜底横幅', bannerHidden);
  await shot(page, 'ui-01-gearbox-entry.png');

  // 画布非空白：交点图应有绘制内容
  const canvasPixels = await page.$eval('#chart-rpm-speed-main', (c) => {
    const ctx = c.getContext('2d');
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let nonWhite = 0;
    for (let i = 0; i < d.length; i += 16) {
      if (d[i] < 245 || d[i + 1] < 245 || d[i + 2] < 245) nonWhite++;
    }
    return nonWhite;
  });
  check('转速-车速交点图已实际绘制（非空白像素）', canvasPixels > 200, `sampled=${canvasPixels}`);

  // ---------- 2. 拖拽 G5 节点到右缘 → 齿比 clamp 到区间下限 0.62 / 0% ----------
  const geo = await page.evaluate(dragGeometry);
  console.log('[ui-smoke] drag geometry', JSON.stringify(geo));
  await page.mouse.move(geo.start.x, geo.start.y);
  await sleep(60);
  await page.mouse.down();
  await page.mouse.move(geo.target.x, geo.target.y, { steps: 12 });
  await sleep(80);
  await page.mouse.up();
  await page.waitForFunction(
    () => document.querySelector('#gear-sliders-main .gear-row:nth-child(5) [data-role="pct"]')?.textContent.trim() === '0%',
    null,
    { timeout: 8000 },
  );
  const g5PctAfterDrag = await page.textContent('#gear-sliders-main .gear-row:nth-child(5) [data-role="pct"]');
  const g5RatioAfterDrag = await page.textContent('#gear-sliders-main .gear-row:nth-child(5) [data-role="ratio"]');
  const g5PctBench = await page.textContent('#gear-sliders-bench .gear-row:nth-child(5) [data-role="pct"]').catch(() => 'n/a');
  check('拖拽画布节点 → G5 滑块映射到 0%', g5PctAfterDrag.trim() === '0%', `pct=${g5PctAfterDrag.trim()}`);
  check('拖拽节点 → G5 实际齿比 clamp 到下限 0.620', g5RatioAfterDrag.trim() === '0.620', `ratio=${g5RatioAfterDrag.trim()}（拖前 ${geo.g5RatioBefore}）`);
  check('双实例滑块同步（试车台 G5 也是 0%）', g5PctBench.trim() === '0%', `bench pct=${g5PctBench.trim()}`);
  const ls = await page.evaluate(() => localStorage.getItem('gear-editor:first-car:percents-v1'));
  check('滑块百分比已持久化到 localStorage', !!ls && ls.includes('5'), ls || 'null');
  const legendMain = await page.textContent('#legend-rpm-main');
  check('交点图图例齿比随节点拖拽同步（五挡 0.62）', legendMain.includes('五挡 0.62'), legendMain.replace(/\s+/g, ' ').slice(0, 160));
  await sleep(420); // 等防抖预览（140ms）用新齿比重跑，截图反映拖拽后的预览交点
  await shot(page, 'ui-02-gearbox-node-drag.png');

  // 滑块输入事件路径（G1 设为 100% → 4.200）
  await page.$eval('#gear-sliders-main .gear-row:nth-child(1) input', (inp) => {
    inp.value = '100';
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForFunction(
    () => document.querySelector('#gear-sliders-main .gear-row:nth-child(1) [data-role="ratio"]')?.textContent.trim() === '4.200',
    null,
    { timeout: 5000 },
  );
  check('滑块拖到 100% → G1 齿比映射到上限 4.200', true);

  // ---------- 3. 指南模态 ----------
  await page.click('#btn-guide');
  await page.waitForSelector('#guide-modal.open', { timeout: 5000 });
  const guideText = await page.textContent('#guide-modal');
  check('指南模态含启动命令与场景地址', guideText.includes('start.sh') && guideText.includes('8123') && guideText.includes('#bench'), guideText.replace(/\s+/g, ' ').slice(0, 200));
  await shot(page, 'ui-10-guide-modal.png', page.locator('#guide-modal .modal-card, #guide-modal'));
  await page.click('#guide-close');
  await page.waitForFunction(
    () => !document.getElementById('guide-modal').classList.contains('open'),
    null,
    { timeout: 5000 },
  );
  check('指南模态可关闭', true);

  // ---------- 4. 进入试车台，4× 速度，运行场景③ ----------
  await page.click('#tab-bench');
  await page.waitForSelector('#view-bench.active', { timeout: 5000 });
  await page.waitForTimeout(400); // 等 switchView 的 rAF 重绘
  const benchActive = await page.$eval('#view-bench', (el) => el.classList.contains('active'));
  check('点击导航切换到赛道试车台', benchActive);
  await shot(page, 'ui-03-bench-ready.png');

  await page.click('#speed-select [data-speed="4"]');
  const speedActive = await page.$eval('#speed-select [data-speed="4"]', (el) => el.classList.contains('active'));
  check('播放速度切换到 4×', speedActive);

  const t0 = Date.now();
  await page.click('#btn-scn-g5early');
  const earlyStatus = await waitDone(page, '场景③ 末挡提前触顶', 120000);
  console.log(`[ui-smoke] scenario③ wall time ${Date.now() - t0}ms, status=${earlyStatus}`);

  // 换挡表：4 次升挡
  const shiftRows = await page.locator('#shift-table-mount tbody tr').count();
  check('场景③ 换挡表记录 4 次升挡（G1→G5）', shiftRows === 4, `rows=${shiftRows}`);
  const shiftText = await page.textContent('#shift-table-mount');
  check('换挡表含 G4 → G5 记录', /G4[\s\S]*→[\s\S]*G5/.test(shiftText));

  const segmentRows = await page.locator('#segment-table-mount tbody tr').count();
  check('各挡计时分段表有 5 行（G1–G5）', segmentRows === 5, `rows=${segmentRows}`);
  const splitRows = await page.locator('#split-table-mount tbody tr').count();
  const splitText = await page.textContent('#split-table-mount');
  check('路线计时分段含全部 11 个标记点（0–1800 m）', splitRows === 11 && splitText.includes('1800 m'), `rows=${splitRows}`);

  // 倒查审计：只改 G5（场景③ 相对文件基线）→ local-final-only
  const auditText = await page.textContent('#audit-mount');
  check('审计判定为“仅末挡局部变化”', auditText.includes('仅末挡齿比发生局部变化'), auditText.replace(/\s+/g, ' ').slice(0, 260));
  const auditRows = await page.locator('#audit-mount tbody tr').count();
  check('审计表逐挡 5 行', auditRows === 5, `rows=${auditRows}`);
  const okTags = await page.locator('#audit-mount .tag.ok').count();
  const violetTags = await page.locator('#audit-mount .tag.violet').count();
  check('审计表 G1–G3 逐值一致（3 个 ok），G4→5 为触发点一致·接入转速变', okTags === 3 && violetTags === 1, `ok=${okTags} violet=${violetTags}`);
  const earlyRow5 = await page.locator('#audit-mount tbody tr').nth(4).textContent();
  check('审计表 G5 行标记“齿比变化”', earlyRow5.includes('齿比变化'), earlyRow5.replace(/\s+/g, ' ').slice(0, 180));
  const auditBannerLocal = await page.$eval('#audit-mount .verdict-banner', (el) => el.classList.contains('local'));
  check('审计横幅为 local 样式', auditBannerLocal);

  // 验收清单 6 项
  const acceptItems = await page.locator('#acceptance-mount li.check-item').count();
  check('验收清单渲染 6 个结论项', acceptItems === 6, `items=${acceptItems}`);
  const acceptText = await page.textContent('#acceptance-mount');
  check('验收含交点不变量项', /轮速[—-]引擎转速满足当前齿比/.test(acceptText));
  check('验收含末挡提前触顶专项', acceptText.includes('末挡提前到达转速上限'));

  // 不变量面板残差
  const invText = await page.textContent('#invariant-panel');
  const m = invText.match(/最大残差\s*([0-9.]+)\s*rpm/);
  check('交点不变量残差 < 1 rpm', !!m && parseFloat(m[1]) < 1, m ? `residual=${m[1]}` : invText.slice(0, 160));

  // 事件列表含 1471 m 触顶
  const eventText = await page.textContent('#event-list');
  check('事件列表记录末挡断油触顶事件', eventText.includes('断油上限') && /147[0-9]/.test(eventText), eventText.replace(/\s+/g, ' ').slice(0, 260));

  // 操作图：当次结果图钉 + 1471 位置
  const mapBenchText = await page.textContent('#opmap-bench');
  check('试车台操作图标注“当次结果”', mapBenchText.includes('当次结果'));
  check('操作图带末挡触顶路线位置 ≈1471 m', /1471/.test(mapBenchText), mapBenchText.replace(/\s+/g, ' ').slice(0, 300));
  const earlyPin = await page.locator('#opmap-bench g.op-result[data-result="early-cut"]').textContent();
  check('操作图 early-cut 卡带“当次结果”图钉', earlyPin.includes('当次结果'), earlyPin.replace(/\s+/g, ' ').slice(0, 140));

  // HUD 末值合理
  const hudV = await page.textContent('#hud-v');
  const hudGear = await page.textContent('#hud-gear');
  check('完成时 HUD 车速/挡位非零且在五挡', /[1-9][0-9]* km\/h/.test(hudV) && hudGear.trim().startsWith('5'), `v=${hudV} gear=${hudGear}`);

  const legendBench = await page.textContent('#legend-rpm-bench');
  check('试车台图例随场景齿比更新（场景③ 五挡 1.05）', legendBench.includes('五挡 1.05'), legendBench.replace(/\s+/g, ' ').slice(0, 160));

  await shot(page, 'ui-04-bench-early-full.png');
  await shot(page, 'ui-05-opmap-bench-early.png', page.locator('#opmap-bench'));
  await shot(page, 'ui-06-trajectory-early.png', page.locator('#chart-trajectory'));
  await shot(page, 'ui-07-audit.png', page.locator('#audit-mount'));
  await shot(page, 'ui-07b-acceptance.png', page.locator('#acceptance-mount'));

  // ---------- 4b. 场景② 只换末挡（70%）→ 倒查审计 + local-final 操作图 ----------
  await page.click('#btn-scn-g5local');
  await waitDone(page, '场景② 只换末挡', 120000);
  const localAudit = await page.textContent('#audit-mount');
  check('场景② 审计判定为仅末挡局部变化', localAudit.includes('仅末挡齿比发生局部变化'), localAudit.replace(/\s+/g, ' ').slice(0, 200));
  const localPin = await page.locator('#opmap-bench g.op-result[data-result="local-final"]').textContent();
  check('场景② 操作图 local-final 卡带“当次结果”图钉', localPin.includes('当次结果'), localPin.replace(/\s+/g, ' ').slice(0, 140));
  const earlyPinAfterLocal = await page.locator('#opmap-bench g.op-result[data-result="early-cut"]').textContent();
  check('场景② 时 early-cut 卡不再挂当前图钉', !earlyPinAfterLocal.includes('当次结果'));
  await shot(page, 'ui-12-opmap-local.png', page.locator('#opmap-bench'));

  // ---------- 5. 暂停 / 单步 / 继续 ----------
  await page.click('#btn-scn-base'); // 场景① 基准，4×
  await page.waitForFunction(
    () => !/^0\.00s$/.test(document.querySelector('#hud-t')?.textContent.trim() || ''),
    null,
    { timeout: 10000 },
  );
  await page.click('#btn-pause');
  await page.waitForFunction(
    () => (document.querySelector('#status-text')?.textContent || '').includes('已暂停'),
    null,
    { timeout: 5000 },
  );
  const pausedStatus = await page.textContent('#status-text');
  const pauseBtnLabel = await page.textContent('#btn-pause');
  check('暂停后状态显示“已暂停”，按钮变“继续”', pausedStatus.includes('已暂停') && pauseBtnLabel.includes('继续'), pausedStatus.trim());
  const stepDisabledWhilePaused = await page.$eval('#btn-step', (el) => el.disabled);
  check('暂停后“单步”按钮可用', stepDisabledWhilePaused === false);
  const tBeforeStep = await page.textContent('#hud-t');
  await page.click('#btn-step');
  await sleep(120);
  await page.click('#btn-step');
  await sleep(120);
  const tAfterStep = await page.textContent('#hud-t');
  check('单步推进仿真时间', tBeforeStep !== tAfterStep, `${tBeforeStep} → ${tAfterStep}`);
  await shot(page, 'ui-08-paused-step.png');

  // 继续并等基准跑完
  await page.click('#btn-pause');
  await page.waitForFunction(
    () => (document.querySelector('#btn-pause')?.textContent || '').includes('暂停'),
    null,
    { timeout: 5000 },
  );
  const baseStatus = await waitDone(page, '场景① 基准（暂停/单步/继续后）', 120000);
  const baseAudit = await page.textContent('#audit-mount');
  check('基准轮相对文件基线审计为逐值一致（scope none）', baseAudit.includes('两轮调校完全一致') && (await page.locator('#audit-mount .tag.ok').count()) === 5, baseAudit.replace(/\s+/g, ' ').slice(0, 200));
  const passCard = await page.locator('#opmap-bench g.op-result[data-result="pass"]').textContent();
  check('基准达标后操作图 pass 卡带“当次结果”图钉', passCard.includes('当次结果'), passCard.replace(/\s+/g, ' ').slice(0, 140));
  await shot(page, 'ui-09-opmap-pass.png', page.locator('#opmap-bench'));

  // 重试按钮：再跑一轮并立刻暂停，验证重试入口可用
  await page.click('#btn-retry');
  await sleep(300);
  await page.click('#btn-pause').catch(() => {});
  const retryPaused = await page.textContent('#status-text');
  check('“重试”可按当前调校重新开跑并可暂停', retryPaused.includes('已暂停') || retryPaused.includes('试跑中') || retryPaused.includes('运行'), retryPaused.trim());
  await page.click('#btn-pause').catch(() => {}); // 恢复，避免悬挂
  await waitDone(page, '重试轮完成', 120000);

  // ---------- 5b. 保存调校：下载同 schema 的 first-car.tune.json ----------
  await page.click('#tab-gearbox');
  await page.waitForSelector('#view-gearbox.active', { timeout: 5000 });
  const downloadPromise = page.waitForEvent('download', { timeout: 15000 });
  await page.click('#btn-save-tune');
  const download = await downloadPromise;
  check('保存调校触发 first-car.tune.json 下载', /first-car\.tune\.json/.test(download.suggestedFilename()), download.suggestedFilename());
  const downloadedTunePath = join(REPORTS, 'ui-downloaded-tune.json');
  await download.saveAs(downloadedTunePath);
  const downloadedTune = JSON.parse(readFileSync(downloadedTunePath, 'utf8'));
  const g5Saved = downloadedTune.gears.find((g) => g.gear === 5) ?? downloadedTune.gears[4];
  const g1Saved = downloadedTune.gears[0];
  check(
    '导出调校保留滑块百分比与各挡实际齿比区间',
    g5Saved.sliderPercent === 58 && Math.abs(g5Saved.ratio - 0.8694) < 1e-6 &&
      g1Saved.minRatio === 2.8 && g1Saved.maxRatio === 4.2,
    JSON.stringify(downloadedTune.gears.map((g) => [g.sliderPercent, g.minRatio, g.maxRatio, g.ratio])),
  );

  // ---------- 5c. 整车重置：恢复文件基线 + 清空记录 + 自动基准试跑 + 重置横幅 ----------
  await page.click('#tab-bench');
  await page.waitForSelector('#view-bench.active', { timeout: 5000 });
  await page.click('#btn-reset-vehicle');
  await waitDone(page, '整车重置后自动基准试跑', 120000);
  const resetAudit = await page.textContent('#audit-mount');
  check('整车重置显示重置横幅且审计为两轮逐值一致', resetAudit.includes('整车重置已执行') && resetAudit.includes('两轮调校完全一致'), resetAudit.replace(/\s+/g, ' ').slice(0, 320));
  const resetPassCard = await page.locator('#opmap-bench g.op-result[data-result="pass"]').textContent();
  check('整车重置基准轮操作图落在验收通过', resetPassCard.includes('当次结果'), resetPassCard.replace(/\s+/g, ' ').slice(0, 120));
  await shot(page, 'ui-13-reset.png', page.locator('#audit-mount'));

  // ---------- 6. bench.html 独立入口直达 ----------
  const page2 = await context.newPage();
  page2.on('pageerror', (err) => pageErrors.push(`[bench.html] ${err.stack || err.message}`));
  await page2.goto(`${BASE}/bench.html`, { waitUntil: 'networkidle', timeout: 30000 });
  await page2.waitForURL(/#bench$/, { timeout: 10000 });
  await page2.waitForSelector('#view-bench.active', { timeout: 10000 });
  const benchEntry = await page2.$eval('#tab-bench', (el) => el.classList.contains('active'));
  check('bench.html 跳转 index.html#bench 并激活试车台', benchEntry, page2.url());
  await shot(page2, 'ui-11-bench-entry.png');
  await page2.close();

  // ---------- 7. 控制台错误汇总 ----------
  const realConsoleErrors = consoleErrors.filter((t) => !/favicon|Failed to load resource.*favicon/i.test(t));
  check('浏览器无未捕获 pageerror', pageErrors.length === 0, pageErrors.join(' || ').slice(0, 400));
  check('浏览器控制台无 error 级消息', realConsoleErrors.length === 0, realConsoleErrors.join(' || ').slice(0, 400));
  check('无失败的网络请求', failedRequests.length === 0, failedRequests.join(' || ').slice(0, 300));

  await context.close();
  await browser.close();

  const result = {
    ok: checks.every((c) => c.ok) && pageErrors.length === 0 && realConsoleErrors.length === 0 && failedRequests.length === 0,
    durationMs: Date.now() - STARTED,
    base: BASE,
    checks,
    screenshots,
    consoleErrors,
    pageErrors,
    failedRequests,
  };
  writeFileSync(join(REPORTS, 'ui-smoke-result.json'), JSON.stringify(result, null, 2), 'utf8');
  console.log(`\n[ui-smoke] ${checks.filter((c) => c.ok).length}/${checks.length} checks passed in ${result.durationMs / 1000}s`);
  console.log(`[ui-smoke] report: reports/ui-smoke-result.json`);
  if (!result.ok) process.exit(1);
}

main().catch((err) => {
  console.error('[ui-smoke] FATAL', err);
  writeFileSync(join(REPORTS, 'ui-smoke-result.json'), JSON.stringify({ ok: false, fatal: String(err && err.stack || err), checks }, null, 2), 'utf8');
  process.exit(1);
});
