// 湿地水位场景的独立断言套件：node --test tests/
// 所有数值断言都从场景文件 + 共享核心 + 独立参照出发，不依赖 UI。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const Core = require('../js/wetland-core.js');
const Reference = require('../js/reference-profile.js');

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const readJson = (rel) => JSON.parse(readFileSync(join(root, rel), 'utf8'));
const sc = readJson('scenarios/wetland-meadow.json');
const golden = readJson('scenarios/reference-profile.json');

const EPS_BAL = 1e-6;

/** 按剧情序列跑 guided：d<gatePullDay 闸闭，之后全开（与视图“播放剧情（自动拉闸）”同路径） */
function runStory(scenario = sc) {
  const state = Core.createInitialState(scenario);
  const pullDay = scenario.story.gatePullDay;
  for (let d = 0; d < scenario.time.horizonDays; d += 1) {
    Core.advanceDay(state, scenario, {
      planId: 'guided',
      gateOpening: d < pullDay ? 0 : 1
    });
  }
  return { state, summary: Core.summarize(scenario, state) };
}

/** 短涨水后立刻退潮：短雨两天闸闭，雨停 d2 起全开 */
function runShortEbb(scenario = sc) {
  const state = Core.createInitialState(scenario);
  for (let d = 0; d < scenario.time.horizonDays; d += 1) {
    Core.advanceDay(state, scenario, {
      planId: 'short',
      gateOpening: d < 2 ? 0 : 1
    });
  }
  return { state, summary: Core.summarize(scenario, state) };
}

/** 测试侧独立从逐日剖面重算超阈天数（不调用 summary） */
function recomputeOverDays(state, scenario) {
  const out = {};
  for (const c of scenario.cells) {
    out[c.id] = state.daily.reduce(
      (n, r) => n + (r.depths[c.id] > c.vegetation.tolDepth + 1e-10 ? 1 : 0), 0
    );
  }
  return out;
}

/** 递归收集两个对象不同的叶子路径 */
function diffLeafPaths(a, b, prefix = '') {
  const paths = [];
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) {
    if (a !== b) paths.push(prefix || '$');
    return paths;
  }
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    const p = prefix ? `${prefix}.${k}` : k;
    if (!(k in a) || !(k in b)) paths.push(p);
    else paths.push(...diffLeafPaths(a[k], b[k], p));
  }
  return paths;
}

test('场景结构：上游湿地 3 块 + 低洼草甸 3 块，4 个季节快照', () => {
  assert.equal(sc.id, 'wetland-meadow');
  const up = sc.cells.filter((c) => c.zone === 'upstream-wetland');
  const meadow = sc.cells.filter((c) => c.zone === 'low-meadow');
  assert.equal(up.length, 3);
  assert.equal(meadow.length, 3);
  assert.equal(sc.cells.length, 6);
  assert.equal(sc.time.horizonDays, 120);
  assert.equal(sc.time.seasonDays, 30);
  assert.equal(sc.time.horizonDays % sc.time.seasonDays, 0);
  for (const c of sc.cells) {
    assert.ok(c.capDepth > c.vegetation.tolDepth, `${c.id} 容量水深应高于耐淹阈值（容量先蓄、阈值先触发）`);
    assert.ok(c.area > 0 && c.bed >= 0);
  }
});

test('水量账：所有关键运行逐日残差与全局闭合均为 0（连续水量账）', () => {
  const runs = [
    ['story-guided', runStory().state],
    ['short-ebb', runShortEbb().state],
    ['guided-gate0', Core.run(sc, { planId: 'guided', gateOpening: 0 }).state],
    ['guided-gate1', Core.run(sc, { planId: 'guided', gateOpening: 1 }).state],
    ['long-gate0', Core.run(sc, { planId: 'long', gateOpening: 0 }).state],
    ['short-gate0', Core.run(sc, { planId: 'short', gateOpening: 0 }).state],
    ['guided-segment', Core.run(sc, { planId: 'guided', gateOpening: 0, mode: 'segment' }).state]
  ];
  for (const [name, state] of runs) {
    for (const r of state.daily) {
      assert.ok(Math.abs(r.residual) < EPS_BAL, `${name} d${r.day} 日水量残差 ${r.residual}`);
    }
    const s = Core.summarize(sc, state);
    assert.ok(s.totals.balanceOk, `${name} 全局水量账不闭合：${JSON.stringify(s.totals)}`);
    // 恒等式：期末储量 = 期初(0) + 降雨 - 蒸发 - 闸排 - 漫溢
    const identity = s.totals.rainIn - s.totals.evapOut - s.totals.gateOut - s.totals.overtopOut;
    assert.ok(Math.abs(identity - s.totals.finalStorage) < 1e-6, `${name} 水量恒等式失败`);
  }
});

test('核心断言：guided 主脉冲第 11 天上下游锚点同日越过耐淹阈值', () => {
  const { state, summary } = runStory();
  const [up, down] = sc.story.anchorPair;
  assert.equal(up.cell, 'uw_c');
  assert.equal(down.cell, 'mw_a');
  const upDay = summary.perCell[up.cell].firstOverDay;
  const downDay = summary.perCell[down.cell].firstOverDay;
  assert.equal(upDay, sc.story.anchorDay, `上游锚点 ${up.cell} 首次过阈日应为 ${sc.story.anchorDay}`);
  assert.equal(downDay, sc.story.anchorDay, `下游锚点 ${down.cell} 首次过阈日应为 ${sc.story.anchorDay}`);
  assert.equal(upDay, downDay, '上下游必须同时（同一天）过阈值');
  // 第 11 天当日剖面确实两侧都在阈值之上
  const d11 = state.daily[sc.story.anchorDay];
  assert.ok(d11.depths.uw_c > sc.cells.find((c) => c.id === 'uw_c').vegetation.tolDepth);
  assert.ok(d11.depths.mw_a > sc.cells.find((c) => c.id === 'mw_a').vegetation.tolDepth);
  // 主脉冲之前（d7）所有地块都未过阈，证明同阈由主脉冲触发
  const d7 = state.daily[7];
  for (const c of sc.cells) {
    assert.ok(d7.depths[c.id] <= c.vegetation.tolDepth + 1e-9, `主脉冲前 ${c.id} 不应过阈`);
  }
});

test('溢流点切段：uw_c 第 12 天到达蓄洪容量并向邻接 mw_a 溢流', () => {
  const { state } = runStory();
  const uwc = sc.cells.find((c) => c.id === 'uw_c');
  const d12 = state.daily[12];
  assert.ok(Math.abs(d12.depths.uw_c - uwc.capDepth) < 1e-6, '溢流点当日 uw_c 应恰好等于容量水深');
  assert.ok(d12.depths.uw_c <= uwc.capDepth + 1e-9);
  const edge = state.overflowLog.find((e) => e.edge === 'spill-uw_c-mw_a' && e.day === 12);
  assert.ok(edge && edge.volume > 0.5, `应在 d12 记录 uw_c→mw_a 溢流，实际 ${JSON.stringify(state.overflowLog.filter((e) => e.edge === 'spill-uw_c-mw_a'))}`);
  // 溢流改变了邻接块：mw_a 当日达到自身容量并继续向下传导
  const mwa = sc.cells.find((c) => c.id === 'mw_a');
  assert.ok(d12.depths.mw_a >= mwa.capDepth - 1e-6);
  const cascade = state.overflowLog.some((e) => e.day === 12 && (e.edge === 'spill-mw_a-mw_b' || e.edge === 'spill-mw_b-mw_c'));
  assert.ok(cascade, '溢流应沿链式邻接地块传导');
});

test('淹水计时一致：剖面重算超阈天数 = 状态机计时 = 切换事件时点', () => {
  const { state, summary } = runStory();
  const recomputed = recomputeOverDays(state, sc);
  for (const c of sc.cells) {
    // 1) 测试侧独立重算与 summary 一致
    assert.equal(recomputed[c.id], summary.perCell[c.id].overDays, `${c.id} overDays 不一致`);
    // 2) 逐日植被记录中处于超阈状态的天数与剖面一致
    const stateCount = state.daily.filter((r) => {
      const vs = r.veg[c.id].state;
      return vs === 'stress' || vs === 'switched';
    }).length;
    assert.equal(stateCount, recomputed[c.id], `${c.id} 植被状态计时与剖面深度不一致`);
  }
  // 3) 切换事件精确发生在“首次过阈 + tolDays - 1”
  for (const ev of summary.switchEvents) {
    const cell = sc.cells.find((c) => c.id === ev.cell);
    const first = summary.perCell[ev.cell].firstOverDay;
    assert.equal(ev.day, first + cell.vegetation.tolDays - 1,
      `${ev.cell} 切换日 ${ev.day} 与淹水时长阈值 ${cell.vegetation.tolDays} 不一致`);
  }
  // 本场景应出现 3 次时长驱动的切换（mw_b/mw_a/uw_c）
  assert.deepEqual(summary.switchEvents.map((e) => e.cell).sort(), ['mw_a', 'mw_b', 'uw_c']);
});

test('恢复顺序可被水量变化解释：recoveredDay = recedeDay + regrowDays，且先退水先恢复', () => {
  const { summary } = runStory();
  for (const c of sc.cells) {
    const m = summary.perCell[c.id];
    const veg = c.vegetation;
    assert.notEqual(m.recoveredDay, null, `${c.id} 应在 120 天内恢复`);
    assert.equal(m.recoveredDay, m.recedeDay + veg.regrowDays, `${c.id} 恢复计时不符合 regrowDays`);
  }
  const order = summary.recoveryOrder;
  // 闸前块 mw_c 因 d14 拉闸最先退水、最先恢复（d21）
  assert.equal(order[0], 'mw_c');
  // 退水时点分组（同天并列按地块顺序稳定排列）：d14 {uw_a,mw_c} → d20 {uw_b,mw_b} → d26 {uw_c,mw_a}
  const cellIndex = new Map(sc.cells.map((c, i) => [c.id, i]));
  const recedeOrder = sc.cells
    .map((c) => summary.perCell[c.id])
    .sort((a, b) => (a.recedeDay - b.recedeDay) || (cellIndex.get(a.id) - cellIndex.get(b.id)))
    .map((m) => m.id);
  assert.deepEqual(recedeOrder, ['uw_a', 'mw_c', 'uw_b', 'mw_b', 'uw_c', 'mw_a']);
  // 恢复顺序（按 recoveredDay，同点再按 recedeDay）与调参标定一致
  assert.deepEqual(order, ['mw_c', 'uw_a', 'mw_b', 'uw_b', 'uw_c', 'mw_a']);
  assert.equal(summary.perCell.mw_c.recoveredDay, 21, '闸前块 d14 拉闸后 d21 完成恢复，为全区最早');
});

test('短涨水后立刻退潮：峰值在涨水期，雨停开闸后快速回落，计时与账一致', () => {
  const { state, summary } = runShortEbb();
  const recomputed = recomputeOverDays(state, sc);
  for (const c of sc.cells) {
    assert.equal(recomputed[c.id], summary.perCell[c.id].overDays);
    assert.ok(summary.perCell[c.id].peakDay <= 1, `${c.id} 峰值应出现在 2 天短降雨内`);
  }
  const mwc = summary.perCell.mw_c;
  assert.equal(mwc.firstOverDay, 1);
  assert.equal(mwc.recedeDay, 2, 'd2 开闸当日即应降到阈值以下');
  assert.equal(mwc.overDays, 1);
  // mw_c 水深 d1=0.187 → d3 已接近见底
  assert.ok(state.daily[1].depths.mw_c > sc.cells.find((c) => c.id === 'mw_c').vegetation.tolDepth);
  assert.ok(state.daily[3].depths.mw_c < 0.02);
  // 到第 10 天所有地块都已回到各自耐淹阈值以下
  for (const c of sc.cells) {
    assert.ok(state.daily[10].depths[c.id] <= c.vegetation.tolDepth + 1e-9,
      `短涨退潮 d10 ${c.id} 仍超阈`);
  }
  assert.ok(summary.totals.balanceOk);
  console.log('  [短涨退潮] 总雨量 %.1f m³，闸排 %.1f m³，蒸发 %.1f m³；mw_c 超阈 %d 天，恢复日 d%s',
    summary.totals.rainIn, summary.totals.gateOut, summary.totals.evapOut, mwc.overDays, mwc.recoveredDay);
});

test('同一地形：一次短降雨 vs 分段长雨，峰值与淹没时长对照（闸板同条件落下）', () => {
  const short = Core.run(sc, { planId: 'short', gateOpening: 0 });
  const long = Core.run(sc, { planId: 'long', gateOpening: 0 });
  const sumOver = (s) => Object.values(s.summary.perCell).reduce((n, m) => n + m.overDays, 0);
  const maxPeak = (s) => Math.max(...Object.values(s.summary.perCell).map((m) => m.peakDepth));
  const shortOver = sumOver(short);
  const longOver = sumOver(long);
  const shortPeak = maxPeak(short);
  const longPeak = maxPeak(long);
  assert.ok(longOver > shortOver * 2, `分段长雨累计淹没时长应显著更长：long=${longOver} short=${shortOver}`);
  assert.ok(longPeak >= shortPeak - 1e-9, '分段长雨的全区峰值不应低于短降雨');
  // 分段长雨触发更多植被切换
  assert.ok(long.summary.switchEvents.length >= 3);
  assert.equal(short.summary.switchEvents.length, 1, '短雨闭闸仅最敏感的 mw_c 触发一次切换');
  console.log('  [雨型对照] 短降雨: 全区峰值 %.3f m, 累计超阈 %d 地块·天, 切换 %d 次',
    shortPeak, shortOver, short.summary.switchEvents.length);
  console.log('  [雨型对照] 分段长雨: 全区峰值 %.3f m, 累计超阈 %d 地块·天, 切换 %d 次',
    longPeak, longOver, long.summary.switchEvents.length);
  for (const id of sc.cells.map((c) => c.id)) {
    console.log(`    ${id}: short peak=${short.summary.perCell[id].peakDepth.toFixed(3)} over=${short.summary.perCell[id].overDays} | long peak=${long.summary.perCell[id].peakDepth.toFixed(3)} over=${long.summary.perCell[id].overDays}`);
  }
});

test('练习场景只改一处输入：gate.opening 0→1，并排结果方向正确且两侧平衡', () => {
  const pair = Core.oneInputPair(sc, sc.practice.path, sc.practice.variant, sc.practice.baseline);
  const changed = diffLeafPaths(pair.baseline, pair.variant);
  assert.deepEqual(changed, ['gate.opening'], `必须只有一处输入不同，实际差异：${changed.join(', ')}`);
  assert.equal(pair.baseline.gate.opening, 0);
  assert.equal(pair.variant.gate.opening, 1);

  const base = Core.run(pair.baseline, { planId: sc.practice.comparePlan });
  const variant = Core.run(pair.variant, { planId: sc.practice.comparePlan });
  assert.ok(base.summary.totals.balanceOk && variant.summary.totals.balanceOk);

  // 闸板实际接入处理逻辑：开度变大 → 边界闸排增加
  assert.ok(variant.summary.totals.gateOut > base.summary.totals.gateOut + 50);
  assert.equal(base.summary.totals.gateOut, 0);
  // 闸前块峰值下降、淹没时长缩短
  const bMwC = base.summary.perCell.mw_c;
  const vMwC = variant.summary.perCell.mw_c;
  assert.ok(vMwC.peakDepth < bMwC.peakDepth - 0.1, `mw_c 峰值应下降：${bMwC.peakDepth} -> ${vMwC.peakDepth}`);
  assert.ok(vMwC.overDays < bMwC.overDays);
  assert.equal(vMwC.overDays, 0, '全开闸板下 mw_c 不应再越过 0.15 m 耐淹阈值');
  // 下游草甸整体恢复提前（从未过阈的地块 recoveredDay=null，视为无需恢复，不参与最晚时点）
  const meadowIds = sc.cells.filter((c) => c.zone === 'low-meadow').map((c) => c.id);
  const latestMeadowRecover = (s) => Math.max(
    ...meadowIds.map((id) => s.perCell[id].recoveredDay).filter((d) => d != null)
  );
  const baseMeadowRecover = latestMeadowRecover(base.summary);
  const varMeadowRecover = latestMeadowRecover(variant.summary);
  assert.ok(varMeadowRecover < baseMeadowRecover, `改这一处输入后低洼草甸最晚恢复时点应提前：${baseMeadowRecover} -> ${varMeadowRecover}`);
  assert.equal(variant.summary.perCell.mw_c.firstOverDay, null, '全开闸板下 mw_c 应全程不过阈');
  console.log('  [单因素对照] gate 0→1：mw_c 峰值 %.3f→%.3f，超阈 %d→%d 天，闸排 %.1f→%.1f m³，草甸最晚恢复 d%s→d%s',
    bMwC.peakDepth, vMwC.peakDepth, bMwC.overDays, vMwC.overDays,
    base.summary.totals.gateOut, variant.summary.totals.gateOut, baseMeadowRecover, varMeadowRecover);
});

test('求解器选择：固定步进与溢流点切段结果一致且都平衡', () => {
  const step = Core.run(sc, { planId: 'guided', gateOpening: 0, mode: 'step' });
  const seg = Core.run(sc, { planId: 'guided', gateOpening: 0, mode: 'segment' });
  assert.ok(step.summary.totals.balanceOk && seg.summary.totals.balanceOk);
  for (const c of sc.cells) {
    const dp = Math.abs(step.summary.perCell[c.id].peakDepth - seg.summary.perCell[c.id].peakDepth);
    assert.ok(dp < 1e-4, `${c.id} 两种求解器峰值差异 ${dp}`);
    assert.equal(step.summary.perCell[c.id].overDays, seg.summary.perCell[c.id].overDays);
  }
});

test('独立参照剖面：粗步长参照与核心季节剖面在容差内一致，黄金文件可复现', () => {
  const gateByDay = Array.from({ length: sc.time.horizonDays }, (_, d) => (d < sc.story.gatePullDay ? 0 : 1));
  const ref = Reference.runReference(sc, { planId: 'guided', gateByDay });
  assert.ok(Math.abs(ref.closureResidual) < 1e-6, '参照自身水量账应闭合');

  const { state } = runStory();
  let maxDiff = 0;
  for (const sn of state.snapshots) {
    const rs = ref.seasons.find((s) => s.season === sn.season);
    assert.ok(rs, '参照缺少第 ' + sn.season + ' 季');
    for (const c of sn.cells) {
      const rc = rs.cells.find((x) => x.id === c.id);
      const d = Math.abs(rc.depth - c.depth);
      maxDiff = Math.max(maxDiff, d);
      assert.ok(d < 0.02, `S${sn.season} ${c.id} 核心/参照季末水深偏差 ${d.toFixed(4)} 超容差`);
    }
  }
  console.log('  [独立参照] 核心 vs 参照季末剖面最大偏差 %.4f m（容差 0.02）', maxDiff);

  // 冻结黄金与重新计算一致（构建脚本产物稳定）
  assert.deepEqual(golden.seasons, ref.seasons, 'reference-profile.json 与当前参照实现不一致，请运行 npm run build:reference');
  assert.deepEqual(golden.ledger, ref.ledger);

  // 浏览器打包的参照全局数据与黄金同源
  const goldenBundle = require('../js/reference-data.js');
  assert.deepEqual(goldenBundle.seasons, golden.seasons);
  const scenarioBundle = require('../js/scenario-data.js');
  assert.deepEqual(scenarioBundle, sc, 'js/scenario-data.js 与 scenarios/wetland-meadow.json 不一致，请运行 npm run build:scenario');
});

test('独立算术迷你用例：降雨填蓄、容量溢流传导、闸板出流手算值', () => {
  // 用例 1：无损失降雨 → 水深严格等于雨深
  const miniRain = {
    time: { horizonDays: 1, seasonDays: 30 },
    solver: { mode: 'step', substeps: 1 },
    cells: [{ id: 'a', name: 'A', zone: 'z', zoneLabel: 'Z', order: 0, x: 0, bed: 0, area: 100, capDepth: 5, vegetation: { tolDepth: 10, tolDays: 99, regrowDays: 1 } }],
    edges: [],
    gate: { cell: 'a', k: 0, opening: 0 },
    forcing: { evapMmPerDay: 0, activePlan: 'p', rainPlans: { p: { segments: [{ start: 0, end: 1, mmPerDay: 30 }] } } }
  };
  const r1 = Core.run(miniRain);
  assert.ok(Math.abs(r1.state.V.a - 3) < 1e-9);
  assert.ok(Math.abs(r1.state.daily[0].depths.a - 0.03) < 1e-9);

  // 用例 2：600mm 暴雨 → a 蓄满 50m³ 后溢流 10m³ 给 b，b 得 70m³
  const miniSpill = {
    time: { horizonDays: 1, seasonDays: 30 },
    solver: { mode: 'step', substeps: 1 },
    cells: [
      { id: 'a', name: 'A', zone: 'z', zoneLabel: 'Z', order: 0, x: 0, bed: 0, area: 100, capDepth: 0.5, vegetation: { tolDepth: 10, tolDays: 99, regrowDays: 1 } },
      { id: 'b', name: 'B', zone: 'z', zoneLabel: 'Z', order: 1, x: 1, bed: 0, area: 100, capDepth: 1, vegetation: { tolDepth: 10, tolDays: 99, regrowDays: 1 } }
    ],
    edges: [{ id: 'e1', from: 'a', to: 'b', kind: 'spill' }],
    gate: { cell: 'b', k: 0, opening: 0 },
    forcing: { evapMmPerDay: 0, activePlan: 'p', rainPlans: { p: { segments: [{ start: 0, end: 1, mmPerDay: 600 }] } } }
  };
  const r2 = Core.run(miniSpill);
  assert.ok(Math.abs(r2.state.V.a - 50) < 1e-9, 'a 应蓄满容量 50');
  assert.ok(Math.abs(r2.state.V.b - 70) < 1e-9, 'b 应收到自身 60 + 溢流 10 = 70');
  assert.ok(Math.abs(r2.summary.totals.finalStorage - 120) < 1e-9);

  // 用例 3：闸板水头公式 Q = k·sqrt(h)，单微步显式出流
  const miniGate = {
    time: { horizonDays: 1, seasonDays: 30 },
    solver: { mode: 'step', substeps: 1 },
    cells: [{ id: 'a', name: 'A', zone: 'z', zoneLabel: 'Z', order: 0, x: 0, bed: 0, area: 100, capDepth: 10, vegetation: { tolDepth: 10, tolDays: 99, regrowDays: 1 } }],
    edges: [],
    gate: { cell: 'a', k: 10, opening: 1 },
    forcing: { evapMmPerDay: 0, activePlan: 'p', rainPlans: { p: { segments: [] } } }
  };
  const st = Core.createInitialState(miniGate);
  st.V.a = 10; // h = 0.1
  const rec = Core.advanceDay(st, miniGate, { rainMm: 0, evapMm: 0 });
  const expectedOut = 10 * Math.sqrt(0.1);
  assert.ok(Math.abs(rec.gateOutVol - expectedOut) < 1e-9);
  assert.ok(Math.abs(st.V.a - (10 - expectedOut)) < 1e-9);
  assert.ok(Math.abs(rec.residual) < 1e-9);
});
