// 旧车型迁移夹具生成器：node tools/gen-legacy-fixtures.mjs
// 用引擎核心公式（n = v·60·i·i0/(πD)）由各挡物理齿比反算“实测速度曲线”，
// 保证速度曲线反推与出厂齿比复原在同一物理模型下可互相核对。
// 产物写入 data/legacy/，全部确定性生成（无随机数）。
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { speedForRpm } from '../js/engine.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'data/legacy');
mkdirSync(OUT, { recursive: true });

const read = (p) => JSON.parse(readFileSync(resolve(ROOT, p), 'utf8'));

// 每挡 5 个实测点：覆盖扭矩带到断油，末点为该挡断油极速（两组极限转速之一）。
const SAMPLE_RPM = [3000, 4200, 5000, 6200, 7200];

function buildSpeedCurve(tune, { unitFactor = 1, jitterPct = 0, curveWheelDiameterMm = null } = {}) {
  const v = tune.vehicle;
  // 速度曲线的测量胎径：换径车的旧曲线是在出厂胎径下记录的，反推时须用现行胎径才能还原真实物理传动。
  const measuredDiameterMm = curveWheelDiameterMm ?? v.wheelDiameterMm;
  return {
    schema: 'legacy-speed-curve@1',
    carId: tune.carId,
    wheelDiameterMm: v.wheelDiameterMm,
    measuredWheelDiameterMm: measuredDiameterMm,
    finalDriveRatio: v.finalDriveRatio,
    rpmUnit: unitFactor === 1 ? 'rpm' : 'kilo-rpm-stored',
    note:
      unitFactor === 1
        ? '旧车固定油门虚拟赛道实测：每挡在给定引擎转速下的轮速（km/h），末点为断油极限转速。'
        : '故意误换单位的曲线：rpm 字段按千转存储（7200 记为 7.2），正确解读需 ×1000，用于检验单位误换识别。',
    gears: tune.gears.map((g) => ({
      gear: g.gear,
      points: SAMPLE_RPM.map((rpm) => {
        const vMs = speedForRpm(rpm, g.ratio, v.finalDriveRatio, measuredDiameterMm);
        // 确定性“测量噪声”：按挡位与点序号给一个固定微小偏差，模拟实采曲线而非纯公式值
        const jitter = jitterPct ? 1 + ((g.gear * 7 + rpm) % 5 - 2) * 0.0001 * (jitterPct / 0.5) : 1;
        return {
          rpm: Number((rpm * unitFactor).toFixed(4)),
          wheelSpeedKmh: Number((vMs * 3.6 * jitter).toFixed(3)),
        };
      }),
    })),
  };
}

const stock = read('data/legacy/legacy-stock.tune.json');
const resized = read('data/legacy/legacy-resized.tune.json');

// 1) 正常旧档的实测速度曲线（正确 rpm 单位）
const stockCurve = buildSpeedCurve(stock, { jitterPct: 0.5 });
// 换径车的旧曲线记录于出厂胎径 620mm（现行胎径 580mm），反推时才会还原换胎后的真实物理传动。
const resizedCurve = buildSpeedCurve(resized, { jitterPct: 0.5, curveWheelDiameterMm: resized.factoryWheelDiameterMm });
writeFileSync(resolve(OUT, 'legacy-stock.speed-curve.json'), JSON.stringify(stockCurve, null, 2), 'utf8');
writeFileSync(resolve(OUT, 'legacy-resized.speed-curve.json'), JSON.stringify(resizedCurve, null, 2), 'utf8');

// 2) 故意误换单位的速度曲线（rpm → rpm/1000）
const badUnitCurve = buildSpeedCurve(stock, { unitFactor: 1 / 1000 });
writeFileSync(resolve(OUT, 'legacy-stock.bad-unit-curve.json'), JSON.stringify(badUnitCurve, null, 2), 'utf8');

// 3) 故意缺字段的旧档：三挡缺 minRatio，无法做滑块映射，转换器必须整体拒绝
const broken = JSON.parse(JSON.stringify(stock));
broken.carId = 'legacy-broken';
broken.carName = '老车丙 · 缺字段中断档';
broken.description = '故意缺字段的迁移场景：三挡缺 minRatio，转换器应报错并保持原件可重新转换。';
delete broken.gears[2].minRatio;
writeFileSync(resolve(OUT, 'legacy-broken.tune.json'), JSON.stringify(broken, null, 2), 'utf8');

// 4) 缺速度曲线点的曲线文件（五挡没有任何实测点）
const sparse = buildSpeedCurve(stock, { jitterPct: 0.5 });
sparse.carId = 'legacy-stock-sparse';
sparse.gears[4].points = [];
writeFileSync(resolve(OUT, 'legacy-stock.sparse-curve.json'), JSON.stringify(sparse, null, 2), 'utf8');

// 自检：打印出厂齿比与曲线反解的对照（按曲线的测量胎径反推）
for (const [tune, curve] of [[stock, stockCurve], [resized, resizedCurve]]) {
  const measureD = curve.measuredWheelDiameterMm;
  console.log(`\n${tune.carId}（现行 D=${tune.vehicle.wheelDiameterMm}mm，曲线测量 D=${measureD}mm）`);
  for (const g of tune.gears) {
    const pts = curve.gears.find((x) => x.gear === g.gear).points;
    const ratios = pts.map((p) => (p.rpm * Math.PI * (measureD / 1000)) / (60 * tune.vehicle.finalDriveRatio * (p.wheelSpeedKmh / 3.6)));
    const mean = ratios.reduce((a, b) => a + b, 0) / ratios.length;
    console.log(`  G${g.gear} factory=${g.ratio.toFixed(4)} curve-mean(测量胎径)=${mean.toFixed(4)} Δ=${(mean - g.ratio).toFixed(5)}`);
  }
}
console.log('\n夹具已写入 data/legacy/：');
console.log('  legacy-stock.tune.json / .speed-curve.json');
console.log('  legacy-resized.tune.json / .speed-curve.json');
console.log('  legacy-broken.tune.json（缺字段）');
console.log('  legacy-stock.bad-unit-curve.json（误换单位）');
console.log('  legacy-stock.sparse-curve.json（五挡缺点）');
