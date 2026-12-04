// 生成区域积水剖面的独立参照黄金数据：
//   scenarios/reference-profile.json  —— 供测试/验收核对的冻结参照
//   js/reference-data.js             —— 供图形视图 file:// 直接叠加的参照全局数据
// 用法：node tools/build-reference.mjs
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const Reference = require('../js/reference-profile.js');
const Core = require('../js/wetland-core.js');
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

const sc = JSON.parse(readFileSync(join(root, 'scenarios', 'wetland-meadow.json'), 'utf8'));
const horizon = sc.time.horizonDays;
const pullDay = sc.story.gatePullDay;
const gateByDay = Array.from({ length: horizon }, (_, d) => (d < pullDay ? 0 : 1));

const ref = Reference.runReference(sc, { planId: 'guided', gateByDay });

// 同时用核心跑同一剧情序列，给出交叉核对偏差（仅打印，不作为黄金内容）
const coreState = Core.createInitialState(sc);
for (let d = 0; d < horizon; d += 1) {
  Core.advanceDay(coreState, sc, { planId: 'guided', gateOpening: gateByDay[d] });
}
let maxDiff = 0;
for (const sn of coreState.snapshots) {
  const rs = ref.seasons.find((s) => s.season === sn.season);
  for (const c of sn.cells) {
    const rc = rs.cells.find((x) => x.id === c.id);
    maxDiff = Math.max(maxDiff, Math.abs(rc.depth - c.depth));
  }
}
console.log('reference closure residual =', ref.closureResidual.toExponential(3));
console.log('core-vs-reference max season-end depth diff =', maxDiff.toFixed(4), 'm');

const golden = {
  schema: 'wetland-reference-profile/v1',
  scenarioId: sc.id,
  referenceVersion: Reference.VERSION,
  generatedBy: 'tools/build-reference.mjs（独立粗步长参照 js/reference-profile.js）',
  config: {
    planId: 'guided',
    horizonDays: horizon,
    seasonDays: sc.time.seasonDays,
    gateSequence: `闸板 d0-${pullDay - 1} 落下(opening=0)，d${pullDay} 起全开(opening=1)`,
    gateByDay
  },
  ledger: ref.ledger,
  finalStorage: ref.finalStorage,
  closureResidual: ref.closureResidual,
  seasons: ref.seasons
};

writeFileSync(join(root, 'scenarios', 'reference-profile.json'), JSON.stringify(golden, null, 2) + '\n', 'utf8');

const bundle = `// 自动生成自 scenarios/reference-profile.json（npm run build:reference），请勿手改\n` +
  `(function (global) {\n  const golden = ${JSON.stringify(golden, null, 2)};\n` +
  `  if (typeof module === 'object' && module.exports) module.exports = golden;\n` +
  `  if (global) global.WetlandReferenceGolden = golden;\n` +
  `})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));\n`;
writeFileSync(join(root, 'js', 'reference-data.js'), bundle, 'utf8');
console.log('wrote scenarios/reference-profile.json and js/reference-data.js');
for (const sn of golden.seasons) {
  console.log('S' + sn.season + ' end depths: ' + sn.cells.map((c) => `${c.id}=${c.depth.toFixed(3)}`).join(' '));
}
