// 小样仿真与人工标注：node tools/annotate-mini.mjs
// 产出 scenarios/mini-equal-level-annotations.json：
//  - 四个检查点（学习段中 / 学习段末同水位 / 接续段同一场雨后 / 撤销改渠重演）区域积水剖面
//  - 各地块的浸泡区间、根系存活、有效蓄洪容量与“差异归因”
//  - “同终点水位、异淹水历程”与“撤销改渠可重演”的独立断言
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const Core = require('../js/wetland-core.js');
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const sc = JSON.parse(readFileSync(join(root, 'scenarios', 'mini-equal-level.json'), 'utf8'));
const base = JSON.parse(readFileSync(join(root, 'scenarios', 'wetland-meadow.json'), 'utf8'));
const uwA = base.cells.find((c) => c.id === 'uw_a');
const SOURCE_CELL = { A: 'mw_c', B: 'uw_a' };

const LEARN = sc.story.learnDays;
const CONT = sc.story.continueDays;
const START = sc.calibration.startDepth;

function seed(state) {
  state.V.A = START.A * sc.cells[0].area;
  state.V.B = START.B * sc.cells[1].area;
  return state;
}

function runLearn(state, gate) {
  for (let d = 0; d < LEARN; d += 1) {
    Core.advanceDay(state, sc, { planId: 'history', gateOpening: d < 4 ? 0 : gate });
  }
  return state;
}

function runNext(state) {
  const segStart = state.day;
  for (let d = 0; d < CONT; d += 1) {
    const rel = state.day - segStart;
    const rainSeg = (sc.forcing.rainPlans.next.segments || []).find((s) => rel >= s.start && rel < s.end);
    const rainMm = rainSeg ? Number(rainSeg.mmPerDay) : 0;
    Core.advanceDay(state, sc, { planId: 'next', rainMm, gateOpening: 1 });
  }
  const days = state.daily.filter((r) => r.day >= segStart);
  const rain = days.reduce((n, r) => n + r.rainVol, 0);
  const evap = days.reduce((n, r) => n + r.evapVol, 0);
  const gate = days.reduce((n, r) => n + r.gateOutVol, 0);
  const over = days.reduce((n, r) => n + r.overtopOutVol, 0);
  const start = days.length ? days[0].storageStart : 0;
  const end = days.length ? days[days.length - 1].storageEnd : 0;
  return { residual: Number((start + rain - evap - gate - over - end).toFixed(9) ) };
}

function profile(state) {
  return sc.cells.map((c, i) => {
    const h = state.V[c.id] / c.area;
    return {
      id: c.id,
      index: i,
      bed: c.bed,
      area: c.area,
      depth: Number(h.toFixed(6)),
      surface: Number((c.bed + h).toFixed(6)),
      volume: Number(state.V[c.id].toFixed(3)),
      capDepth: c.capDepth,
      effectiveCapDepth: Number((c.capDepth * (state.storageFactors[c.id] || 1)).toFixed(6)),
      effectiveCapVolume: Number((c.area * c.capDepth * (state.storageFactors[c.id] || 1)).toFixed(3)),
      rim: Number((c.bed + c.capDepth * (state.storageFactors[c.id] || 1)).toFixed(6)),
      tolDepth: c.vegetation.tolDepth,
      tolSurface: Number((c.bed + c.vegetation.tolDepth).toFixed(6)),
      tolDays: c.vegetation.tolDays,
      continuousDays: state.flood[c.id].continuousDays,
      totalFloodDays: state.flood[c.id].totalFloodDays,
      switchedDay: state.veg[c.id].switchedDay,
      recoveredDay: state.veg[c.id].recoveredDay,
      vegState: state.veg[c.id].state,
      rootSurvival: Core.modules.Habitat.rootSurvivalOf(state.veg[c.id]),
      storageFactor: state.storageFactors[c.id]
    };
  });
}

function paramsOf(id) {
  const src = base.cells.find((c) => c.id === SOURCE_CELL[id]);
  return {
    realCell: src.id,
    realName: src.name,
    area: src.area,
    bed: sc.cells.find((c) => c.id === id).bed,
    capDepth: src.capDepth,
    capVolume: src.area * src.capDepth,
    tolDepth: src.vegetation.tolDepth,
    tolDays: sc.cells.find((c) => c.id === id).vegetation.tolDays,
    regrowDays: sc.cells.find((c) => c.id === id).vegetation.regrowDays,
    vegetation: src.vegetation.label
  };
}

// ---- 运行四个检查点 ----
const learnMid = seed(Core.createInitialState(sc));
for (let d = 0; d < 4; d += 1) Core.advanceDay(learnMid, sc, { planId: 'history', gateOpening: 0 });

const learnEnd = seed(Core.createInitialState(sc));
runLearn(learnEnd, sc.practice.rechannelVariant);

const archive = Core.createArchive(learnEnd, sc, { label: '学习段末 d10（两地水位相同）' });
const contState = Core.loadArchive(sc, archive);
const contSegment = runNext(contState);
const contEndDay = contState.day;

const reverts = [
  ['rechannel', '撤销改渠：恢复只淋 A（history 雨型）', 'history', false],
  ['no-drain', '不排水：gate=0 学习段', 'history', true],
  ['rechannel-again', '撤销改渠后再次只淋 A（重演）', 'rechannel', false]
];
const revertResults = {};
for (const [key, label, planId, noDrain] of reverts) {
  const st = seed(Core.createInitialState(sc));
  for (let d = 0; d < LEARN; d += 1) {
    Core.advanceDay(st, sc, { planId, gateOpening: noDrain ? 0 : (d < 4 ? 0 : sc.practice.rechannelVariant) });
  }
  revertResults[key] = { label, planId, noDrain, profile: profile(st), day: st.day };
}

// ---- 差异归因：接续段同一场雨 ----
const learnEndProfile = profile(learnEnd);
const contProfile = profile(contState);
const A = contProfile[0];
const B = contProfile[1];
const diff = {
  depthDifferenceM: Number((B.depth - A.depth).toFixed(6)),
  surfaceDifferenceM: Number((B.surface - A.surface).toFixed(6)),
  explanation: '接续段两地收到完全相同的降雨；学习段只有 A 连续受淹超过 tolDays，根系失活并在季边界提交下季蓄水系数 0.82。'
    + '同一场雨后 A 的有效蓄洪容量更小，先蓄满（OOB 计为漫溢），多余水量出界，因此 B 水位更高。'
    + '差额来自“哪一次植被替换”（A 的 switchedDay）而不是本轮雨量。',
  vegetationReplacement: {
    cell: 'A',
    switchedDay: A.switchedDay,
    thresholdDays: A.tolDays,
    rootSurvival: A.rootSurvival,
    factor: A.storageFactor,
    effectiveCapVolumeA: A.effectiveCapVolume,
    nominalCapVolumeA: paramsOf('A').capVolume,
    capacityLossVolume: Number((paramsOf('A').capVolume - A.effectiveCapVolume).toFixed(3))
  },
  nextRainSameInput: true,
  ledgerCheck: contSegment.residual,
  continueDays: CONT,
  dailyLevels: contState.daily
    .filter((r) => r.day >= LEARN)
    .map((r) => ({
      day: r.day,
      rainMm: r.rainMm,
      A: Number(r.depths.A.toFixed(6)),
      B: Number(r.depths.B.toFixed(6)),
      difference: Number((r.depths.B - r.depths.A).toFixed(6))
    }))
};

// ---- 独立断言 ----
const assertions = {
  equalEndpointDepth: Math.abs(learnEndProfile[0].depth - learnEndProfile[1].depth) < 1e-4,
  equalEndpointSurface: Math.abs(learnEndProfile[0].surface - learnEndProfile[1].surface) < 1e-4,
  differentSoakDays: learnEndProfile[0].totalFloodDays !== learnEndProfile[1].totalFloodDays,
  onlyAReplaced: learnEndProfile[0].switchedDay != null && learnEndProfile[1].switchedDay == null,
  nextRainDiffersByCapacity: diff.depthDifferenceM > 0,
  rechannelReplays: Math.abs(revertResults.rechannel.profile[0].depth - learnEndProfile[0].depth) < 1e-6
    && Math.abs(revertResults['rechannel-again'].profile[0].depth - learnEndProfile[0].depth) < 1e-6,
  noDrainNotEqual: Math.abs(revertResults['no-drain'].profile[0].depth - revertResults['no-drain'].profile[1].depth) > 0.05,
  waterBalanceOk: Math.abs(diff.ledgerCheck) < 1e-6
};

const annotations = {
  schema: 'wetland-mini-annotations/v1',
  scenarioId: sc.id,
  generatedBy: 'tools/annotate-mini.mjs（人工核对后固化的区域积水剖面标注）',
  note: '小样参数全部取自 wetland-meadow 的 mw_c（A）/ uw_a（B）真实地块；床面统一 1.30 m 只为让“同一水位”=“同一水面高程”。',
  sourceParams: { A: paramsOf('A'), B: paramsOf('B') },
  labels: sc.time.seasonLabels,
  checkpoints: [
    {
      key: 'learn-mid',
      day: learnMid.day,
      title: '学习段第 4 天（A 已受淹 4 天，B 未受淹）',
      profile: profile(learnMid)
    },
    {
      key: 'learn-end',
      day: learnEnd.day,
      title: '学习段末 d10：两地水位恰好相同（0.18 m）',
      profile: learnEndProfile,
      archive
    },
    {
      key: 'continue',
      day: contState.day,
      title: '接续段 d20：同一场雨之后（差异只来自植被替换）',
      profile: contProfile
    },
    {
      key: 'rechannel',
      day: revertResults.rechannel.profile && LEARN,
      title: '撤销改渠：恢复只淋 A（与学习段逐日同输入）',
      profile: revertResults.rechannel.profile
    }
  ],
  soakIntervals: sc.cells.map((c) => ({
    cell: c.id,
    intervals: Core.modules.Flood.soakIntervals(learnEnd, sc, c.id),
    totalFloodDays: learnEnd.flood[c.id].totalFloodDays,
    continuousDaysAtLearnEnd: learnEnd.flood[c.id].continuousDays
  })),
  attribution: diff,
  controls: revertResults,
  assertions
};

writeFileSync(join(root, 'scenarios', 'mini-equal-level-annotations.json'), JSON.stringify(annotations, null, 2) + '\n', 'utf8');

console.log('== 学习段末 d10 ==');
for (const p of learnEndProfile) {
  console.log(`${p.id}: bed=${p.bed} depth=${p.depth} surface=${p.surface} totalFloodDays=${p.totalFloodDays} switched=${p.switchedDay} root=${p.rootSurvival} factor=${p.storageFactor}`);
}
console.log('== 接续段 d20（同一场雨）==');
for (const p of contProfile) {
  console.log(`${p.id}: depth=${p.depth} surface=${p.surface} effCapVolume=${p.effectiveCapVolume} root=${p.rootSurvival}`);
}
console.log('depthDifference =', diff.depthDifferenceM, 'm');
console.log('assertions:', JSON.stringify(assertions));
console.log('wrote scenarios/mini-equal-level-annotations.json');
