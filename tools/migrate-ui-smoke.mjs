// 旧档迁移视图的浏览器端到端冒烟：node tools/migrate-ui-smoke.mjs
// 覆盖：迁移入口渲染、两种换算来源、单位检查（正确/误换）、每挡误差表、
// 缺字段中断后从原件重新转换、换径车还原基准、迁入试车台并试跑核对交点。
// 依赖 playwright（与 ui-smoke.mjs 一样以 --no-save 安装）；缺图形库时用 LD_LIBRARY_PATH 指向本地解包目录。
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPORTS = join(ROOT, 'reports');
mkdirSync(REPORTS, { recursive: true });
const BASE = process.env.UI_BASE || 'http://127.0.0.1:8123';
const STARTED = Date.now();

const checks = [];
const consoleErrors = [];
const pageErrors = [];
const failedRequests = [];
function check(name, cond, detail = '') {
  checks.push({ name, ok: !!cond, detail: String(detail).slice(0, 400) });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${String(detail).slice(0, 150)}` : ''}`);
  if (!cond) process.exitCode = 1;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function shot(page, name) {
  try {
    await page.evaluate(() => document.querySelectorAll('#toast-wrap .toast').forEach((t) => t.remove()));
    await page.screenshot({ path: join(REPORTS, name), fullPage: true });
    console.log(`SHOT  reports/${name}`);
  } catch (e) { check(`截图 ${name}`, false, e.message); }
}

async function main() {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking'] });
  const context = await browser.newContext({ viewport: { width: 1680, height: 1100 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('pageerror', (e) => pageErrors.push(e.stack || e.message));
  page.on('requestfailed', (r) => failedRequests.push(`${r.method()} ${r.url()} :: ${r.failure()?.errorText}`));

  await page.goto(`${BASE}/index.html#migration`, { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForSelector('#mig-tune-select option', { state: 'attached', timeout: 15000 });

  // 1. 入口与夹具
  const viewActive = await page.$eval('#view-migration', (el) => el.classList.contains('active'));
  check('hash=migration 激活旧档迁移视图', viewActive);
  const tuneCount = await page.locator('#mig-tune-select option').count();
  const curveCount = await page.locator('#mig-curve-select option').count();
  check('列出 3 个旧档与 5 个曲线选项', tuneCount === 3 && curveCount === 5, `tunes=${tuneCount} curves=${curveCount}`);
  await shot(page, 'ui-mig-01-entry.png');

  // 2. 出厂复原
  await page.selectOption('#mig-tune-select', 'data/legacy/legacy-stock.tune.json');
  await page.check('input[name="mig-source"][value="factory-restore"]');
  await page.click('#btn-migrate-run');
  await page.waitForFunction(() => document.querySelector('#mig-schema-badge')?.textContent.includes('gear-ratio-tune@2'), null, { timeout: 8000 });
  check('出厂复原产出 v2 物理齿比档', (await page.textContent('#mig-schema-badge')).includes('出厂复原'));
  check('误差表渲染 5 挡', (await page.locator('#mig-gear-tbody tr').count()) === 5);
  const factoryErrors = await page.$$eval('#mig-gear-tbody tr td:nth-child(6)', (tds) => tds.map((t) => t.textContent.trim()));
  check('出厂复原每挡换算误差为 0.0000%', factoryErrors.every((t) => t === '0.0000%'), factoryErrors.join(','));
  const judgeText = await page.textContent('#mig-compare-panel');
  check('赛道裁决接受转换且交点不变量通过', judgeText.includes('接受转换') && /残差\s*0\.0/.test(judgeText));
  await shot(page, 'ui-mig-02-factory.png');

  // 3. 速度曲线反推 + 单位检查
  await page.check('input[name="mig-source"][value="speed-curve"]');
  await page.selectOption('#mig-curve-select', 'data/legacy/legacy-stock.speed-curve.json');
  await page.click('#btn-migrate-run');
  await page.waitForFunction(() => document.querySelector('#mig-schema-badge')?.textContent.includes('曲线反推'), null, { timeout: 8000 });
  check('曲线反推 badge 切换', (await page.textContent('#mig-schema-badge')).includes('曲线反推'));
  const unitOk = await page.textContent('#mig-unit-panel');
  check('正确曲线单位识别为 rpm', unitOk.includes('单位正确（rpm）'));
  const curveSummary = await page.textContent('#mig-summary-line');
  check('曲线反推全部落回出厂区间且最大误差 < 0.5%', curveSummary.includes('全部落回出厂区间') && /最大换算误差 0\.[0-4]/.test(curveSummary));
  await shot(page, 'ui-mig-03-curve.png');

  // 4. 误换单位识别
  await page.selectOption('#mig-curve-select', 'data/legacy/legacy-stock.bad-unit-curve.json');
  const unitBad = await page.textContent('#mig-unit-panel');
  check('误换单位曲线被识别（千转存储）', unitBad.includes('检出误换单位（千转存储）'));
  await shot(page, 'ui-mig-04-bad-unit.png');

  // 5. 缺字段中断 -> 从原件重新转换
  await page.selectOption('#mig-tune-select', 'data/legacy/legacy-broken.tune.json');
  await page.click('#btn-migrate-run');
  await page.waitForSelector('#mig-error:not([hidden])', { timeout: 5000 });
  const errText = await page.textContent('#mig-error');
  check('缺字段档转换中断并提示 minRatio', errText.includes('minRatio') && (await page.textContent('#mig-schema-badge')).includes('中断'));
  await page.selectOption('#mig-tune-select', 'data/legacy/legacy-stock.tune.json');
  await page.selectOption('#mig-curve-select', 'data/legacy/legacy-stock.speed-curve.json');
  await page.click('#btn-migrate-retry');
  await page.waitForFunction(() => document.querySelector('#mig-schema-badge')?.textContent.includes('gear-ratio-tune@2'), null, { timeout: 8000 });
  check('中断后从原件重新转换成功', (await page.textContent('#mig-schema-badge')).includes('曲线反推'));
  await shot(page, 'ui-mig-05-recover.png');

  // 6. 换径车：先还原出厂基准再套现行胎径，两来源给换挡控制器不同落点
  const readLandingTops = () => page.evaluate(() => [...document.querySelectorAll('#mig-compare-panel span[style*="color"]')]
    .map((s) => s.textContent.trim())
    .filter((t) => /^G\d\s/.test(t)));
  await page.selectOption('#mig-tune-select', 'data/legacy/legacy-resized.tune.json');
  await page.selectOption('#mig-curve-select', 'data/legacy/legacy-resized.speed-curve.json');
  await page.check('input[name="mig-source"][value="factory-restore"]');
  await page.click('#btn-migrate-run');
  await page.waitForFunction(() => document.querySelector('#mig-summary-line')?.textContent.includes('换径'), null, { timeout: 8000 });
  const factoryLandings = await readLandingTops();
  const factoryWorst = (await page.textContent('#mig-compare-panel')).match(/x=([0-9.]+)m G(\d) Δn=([0-9.]+)rpm/);
  await page.check('input[name="mig-source"][value="speed-curve"]');
  await page.click('#btn-migrate-run');
  await sleep(250);
  const curvePanel = await page.textContent('#mig-compare-panel');
  const curveWorst = curvePanel.match(/x=([0-9.]+)m G(\d) Δn=([0-9.]+)rpm/);
  const curveLandings = await readLandingTops();
  check('换径车两来源都给出最大交点变化位置', !!factoryWorst && !!curveWorst, `factory=${factoryWorst?.[0]} curve=${curveWorst?.[0]}`);
  const landingDiffers = factoryLandings.length === 5 && curveLandings.length === 5 &&
    factoryLandings.some((t, i) => t !== curveLandings[i]);
  check('换径车两来源换挡落点（各挡断油极速）不同', landingDiffers, `factory=[${factoryLandings.join(' | ')}] curve=[${curveLandings.join(' | ')}]`);
  const resizedSummary = await page.textContent('#mig-summary-line');
  check('换径车记录出厂 620 → 现行 580 与测量胎径', resizedSummary.includes('620') && resizedSummary.includes('580'));
  await shot(page, 'ui-mig-06-resized.png');

  // 7. 迁入试车台并直接试跑
  await page.click('#btn-migrate-to-bench');
  await page.waitForSelector('#view-bench.active', { timeout: 5000 });
  check('迁入后切换到赛道试车台', await page.$eval('#view-bench', (el) => el.classList.contains('active')));
  check('顶栏 badge 标记物理齿比 v2', (await page.textContent('#tune-badge')).includes('物理齿比 v2'));
  check('v2 滑块禁用、标签为物理齿比', await page.$eval('#gear-sliders-bench .gear-row:nth-child(1) input', (i) => i.disabled));
  await page.click('#speed-select [data-speed="4"]');
  await page.click('#btn-run');
  await page.waitForFunction(() => (document.querySelector('#status-text')?.textContent || '').includes('试跑完成'), null, { timeout: 90000 });
  const inv = await page.textContent('#invariant-panel');
  const rm = inv.match(/最大残差\s*([0-9.]+)\s*rpm/);
  check('迁入 v2 档试跑交点不变量残差 < 1 rpm', !!rm && parseFloat(rm[1]) < 1, rm ? rm[1] : inv.slice(0, 120));
  const shiftRows = await page.locator('#shift-table-mount tbody tr').count();
  check('迁入档试跑产生 4 次升挡记录', shiftRows === 4, `rows=${shiftRows}`);
  await shot(page, 'ui-mig-07-bench.png');

  // 8. 控制台错误汇总
  const realConsoleErrors = consoleErrors.filter((t) => !/favicon|Failed to load resource.*favicon/i.test(t));
  check('迁移流程无未捕获 pageerror', pageErrors.length === 0, pageErrors.join(' || ').slice(0, 300));
  check('迁移流程控制台无 error', realConsoleErrors.length === 0, realConsoleErrors.join(' || ').slice(0, 300));
  check('迁移流程无失败网络请求', failedRequests.length === 0, failedRequests.join(' || ').slice(0, 300));

  await context.close();
  await browser.close();
  const result = {
    ok: checks.every((c) => c.ok) && pageErrors.length === 0 && realConsoleErrors.length === 0 && failedRequests.length === 0,
    durationMs: Date.now() - STARTED,
    base: BASE,
    checks,
    consoleErrors,
    pageErrors,
    failedRequests,
  };
  writeFileSync(join(REPORTS, 'migrate-ui-smoke-result.json'), JSON.stringify(result, null, 2), 'utf8');
  console.log(`\n[migrate-ui-smoke] ${checks.filter((c) => c.ok).length}/${checks.length} checks passed in ${result.durationMs / 1000}s`);
  if (!result.ok) process.exit(1);
}

main().catch((err) => {
  console.error('[migrate-ui-smoke] FATAL', err);
  writeFileSync(join(REPORTS, 'migrate-ui-smoke-result.json'), JSON.stringify({ ok: false, fatal: String(err.stack || err), checks }, null, 2), 'utf8');
  process.exit(1);
});
