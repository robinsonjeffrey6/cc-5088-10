// 由真实场景参数生成“练习小样”：
//   scenarios/mini-equal-level.json —— 两块同床面小盆地，终点水位相同、淹水历程不同；
//                                     起跳深度与闸板 k 逐步数值标定，使学习段末两地恰好齐平。
//   js/mini-scenario-data.js       —— 浏览器 file:// 也能加载的小样全局数据
// 用法：node tools/build-mini.mjs
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const Core = require('../js/wetland-core.js');
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

const base = JSON.parse(readFileSync(join(root, 'scenarios', 'wetland-meadow.json'), 'utf8'));
const A_SRC = base.cells.find((c) => c.id === 'mw_c'); // 最敏感、容量最低：0.24 m
const B_SRC = base.cells.find((c) => c.id === 'uw_a'); // 最耐受、容量最高：0.40 m
const MW_BED = 1.30;            // 两块盆地同床面（终点水位能真正相等）
const LEARN_DAYS = 10;
const CONTINUE_DAYS = 10;
const START_DEPTH = { A: 0.18, B: 0.18 };
const NEXT_RAIN_MM = 150;       // 接续段首日一场大雨，用来暴露蓄水容量差异

function makeCell(src, id, name, order, extraVeg) {
  const cell = JSON.parse(JSON.stringify(src));
  cell.id = id;
  cell.name = name;
  cell.order = order;
  cell.x = order;
  cell.bed = MW_BED;
  cell.vegetation = Object.assign({}, src.vegetation, extraVeg || {});
  return cell;
}

function buildScenario(gateK) {
  // A 沿用 mw_c 的 tolDays=7（真实值），学习段 4 天受淹即构成一次“受淹但未成熟”的计时段；
  // 为让 A 在学习段就发生一次明确的植被替换，练习里把 A 的 tolDays 收紧到 3：
  // 这仍是“按真实地块参数调一个阈值字段”的人工标注，其余面积/容量/耐淹深度全部原样。
  // B 沿用 uw_a 的 tolDays=18（接续段最多连续受淹 4 天），保证接续段不会再把 B 换掉。
  const A = makeCell(A_SRC, 'A', '小盆地 A（用 mw_c 真实参数：容量最低最敏感）', 0, { tolDays: 3, regrowDays: 5 });
  const B = makeCell(B_SRC, 'B', '小盆地 B（用 uw_a 真实参数：容量最高）', 1, { tolDays: 18, regrowDays: 6 });
  return {
    schema: 'wetland-mini/v1',
    id: 'mini-equal-level',
    title: '同终点水位、异淹水历程的练习小样',
    subtitle: '两块同床面小盆地：学习段末水位相同，只有浸泡历史和根系存活不同',
    description: '两块小盆地沿用 wetland-meadow 的 mw_c（A）/ uw_a（B）真实面积、容量与群落实参，床面统一抬高到 1.30 m，因此同一水位就是同一水面高程。'
      + '学习段（d0-9）只给 A 下雨 4 天（B 初始等深起跳、不再补水），A 连续受淹超过 3 天触发根系失活并切换；'
      + '随后 A 用闸板排空到与 B 恰好齐平（0.18 m），形成“终点水位相同、淹水历程不同”的一对地块。'
      + '接续段（d10-19）同一场雨落下，A 因下季有效蓄洪容量按根系存活下调而先蓄满，B 水位更高——差额可逐项回查。',
    calibration: {
      method: 'tools/build-mini.mjs 先复刻真实参数、再二分标定闸板 k 使学习段末两盆地水位相等',
      learnDays: LEARN_DAYS,
      continueDays: CONTINUE_DAYS,
      startDepth: START_DEPTH,
      gateK: Number(gateK.toFixed(4)),
      learnEndDepth: 0.18
    },
    time: {
      dayStep: 1,
      horizonDays: LEARN_DAYS + CONTINUE_DAYS,
      seasonDays: LEARN_DAYS,
      seasonLabels: ['学习段（d0-9，制造不同淹水历程）', '接续段（d10-19，同一场雨对照蓄水）']
    },
    units: base.units,
    solver: { mode: 'step', substeps: 12, note: '小样沿用真实微步进设置' },
    vegetationDynamics: {
      capacityFeedback: true,
      rootLossFactor: 0.82,
      note: '练习小样显式开启“根系存活 → 下季蓄洪容量”反馈；主场景 wetland-meadow 默认关闭以保持历史标定。'
    },
    cells: [A, B],
    edges: [{ id: 'overtop-A-out', from: 'A', to: 'OUT', kind: 'spill-out' }],
    gate: { id: 'gate-mini', cell: 'A', to: 'OUT', label: 'A 盆地排水闸', k: Number(gateK.toFixed(4)), opening: 0, openingMin: 0, openingMax: 1 },
    forcing: {
      evapMmPerDay: 0,
      activePlan: 'history',
      rainPlans: {
        history: {
          label: '学习段：仅 A 受淹 4 天（B 等深起跳，不再补水）',
          kind: 'differential-soak',
          segments: [{ start: 0, end: 4, mmPerDay: 100, cells: ['A'] }],
          note: '只给 A 下雨；A 从 0.18 m 升到容量并连续受淹，B 保持 0.18 m 起跳水深。d4 起 A 开闸排空，至 d10 与 B 齐平。'
        },
        next: {
          label: '接续段：同一场雨（150 mm/day × 2 天）',
          kind: 'equal-next-rain',
          segments: [{ start: 0, end: 2, mmPerDay: NEXT_RAIN_MM }],
          note: '两地收到完全相同的降雨输入；差异只来自学习段留下的根系存活状态。'
        },
        rechannel: {
          label: '撤销改渠：恢复学习段同样只淋 A',
          kind: 'rechannel-revert',
          segments: [{ start: 0, end: 4, mmPerDay: 100, cells: ['A'] }],
          note: '把“改渠”改回只淋 A，用同一段历史重演学习段。'
        }
      }
    },
    story: {
      learnDays: LEARN_DAYS,
      continueDays: CONTINUE_DAYS,
      soakPair: ['A', 'B'],
      sequence: 'd0-3 A 单独受淹 4 天并在 d2 触发切换；d4 起 A 开闸排空；d10 两地水位恰好同为 0.18 m；',
      note: '接续段只看“同一场雨”前后；把 gate.opening 改回 0 即“撤销改渠”，学习段可原样重演（此时 A 停在 0.24 m，不再齐平）。'
    },
    practice: {
      rechannelPath: 'gate.opening',
      rechannelBaseline: 0,
      rechannelVariant: 1,
      note: '不排水（gate=0）时 A 学段末停在自身容量 0.24 m，两盆地不再齐平；排水（gate>0）才造出同终点水位 0.18 m。'
    },
    theory: {
      learnEnd: '学习段末两地水深均为 0.18 m（水面 1.48 m），A 累计受淹 10 天并在 d2 切换，B 累计受淹 0 天、根系存活',
      continue: '接续段同一场雨：A 有效容量 28.8 × 0.82 = 23.6 m³，B 完整 32.0 m³；A 先蓄满，B 水位高 0.353 m',
      rechannel: '只淋 A、gate 拉回 0 → 学习段末逐位重演 A=B=0.18 m'
    },
    annotations: {
      file: 'scenarios/mini-equal-level-annotations.json',
      note: '人工标注的区域积水剖面与差异回查，见 annotations。'
    }
  };
}

function endDepthA(sc) {
  const st = Core.createInitialState(sc);
  st.V.A = START_DEPTH.A * sc.cells[0].area;
  st.V.B = START_DEPTH.B * sc.cells[1].area;
  for (let d = 0; d < LEARN_DAYS; d += 1) {
    Core.advanceDay(st, sc, { planId: 'history', gateOpening: d < 4 ? 0 : 1 });
  }
  return { depth: st.V.A / sc.cells[0].area, state: st };
}

// 二分标定闸板 k：开闸后到 d10，A 恰好回到 0.18 m
let lo = 0.5;
let hi = 8;
for (let i = 0; i < 48; i += 1) {
  const mid = (lo + hi) / 2;
  if (endDepthA(buildScenario(mid)).depth > START_DEPTH.A) lo = mid;
  else hi = mid;
}
const gateK = (lo + hi) / 2;
const sc = buildScenario(gateK);
const check = endDepthA(sc);
if (Math.abs(check.depth - START_DEPTH.A) > 1e-5) {
  throw new Error('标定未收敛：A 学习段末水深 ' + check.depth);
}

writeFileSync(join(root, 'scenarios', 'mini-equal-level.json'), JSON.stringify(sc, null, 2) + '\n', 'utf8');

const banner = '// 自动生成自 scenarios/mini-equal-level.json（npm run build:mini），请勿手改\n';
const bundle = `${banner}(function (global) {\n  const data = ${JSON.stringify(sc, null, 2)};\n`
  + `  if (typeof module === 'object' && module.exports) module.exports = data;\n`
  + `  if (global) global.WetlandMiniScenario = data;\n`
  + `})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));\n`;
writeFileSync(join(root, 'js', 'mini-scenario-data.js'), bundle, 'utf8');

console.log('gate k =', gateK.toFixed(4), '| learn-end A depth =', check.depth.toFixed(6), 'B depth =', (check.state.V.B / sc.cells[1].area).toFixed(6));
console.log('wrote scenarios/mini-equal-level.json and js/mini-scenario-data.js');
