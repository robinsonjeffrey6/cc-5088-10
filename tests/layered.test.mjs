// 拆分后的分层断言：水量推进 / 洪水计时 / 栖地响应 / 旧季节存档 / 练习小样
// node --test tests/*.test.mjs 会与 wetland.test.mjs 一起执行。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const Core = require('../js/wetland-core.js');
const Hydrology = require('../js/wetland-hydrology.js');
const Flood = require('../js/wetland-flood.js');
const Habitat = require('../js/wetland-habitat.js');

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const readJson = (rel) => JSON.parse(readFileSync(join(root, rel), 'utf8'));
const sc = readJson('scenarios/wetland-meadow.json');
const mini = readJson('scenarios/mini-equal-level.json');
const annotations = readJson('scenarios/mini-equal-level-annotations.json');

function runStory() {
  const state = Core.createInitialState(sc);
  const pullDay = sc.story.gatePullDay;
  for (let d = 0; d < sc.time.horizonDays; d += 1) {
    Core.advanceDay(state, sc, { planId: 'guided', gateOpening: d < pullDay ? 0 : 1 });
  }
  return state;
}

test('拆分模块齐备且可独立调用：水量/洪水/栖地三层互不越权', () => {
  assert.equal(Core.VERSION, '1.1.0');
  assert.ok(Core.modules.Hydrology && Core.modules.Flood && Core.modules.Habitat);
  assert.equal(typeof Hydrology.advanceWater, 'function');
  assert.equal(typeof Flood.updateFloodTrack, 'function');
  assert.equal(typeof Habitat.updateHabitat, 'function');
  // 水量层不写植被状态：只跑 advanceWater，植被保持初值
  const state = Core.createInitialState(sc);
  const rec = Hydrology.advanceWater(state, sc, { planId: 'guided', gateOpening: 0 });
  assert.equal(state.veg.uw_c.state, 'good');
  assert.equal(state.flood.uw_c.continuousDays, 0);
  assert.ok(rec.depths.uw_c > 0);
  // 洪水层只读水深、只写受淹计时，不写植被
  Flood.updateFloodTrack(state, sc, rec);
  assert.ok(state.flood.uw_c.continuousDays >= 0);
  assert.equal(state.veg.uw_c.floodDays, 0, '洪水层不得推进植被计时');
});

test('洪水计时与旧模型逐日一致：连续受淹天数 = 剖面重算超阈天数', () => {
  const state = runStory();
  for (const c of sc.cells) {
    const recomputed = state.daily.reduce(
      (n, r) => n + (r.depths[c.id] > c.vegetation.tolDepth + 1e-10 ? 1 : 0), 0
    );
    assert.equal(state.flood[c.id].totalFloodDays, recomputed, `${c.id} 洪水系统累计受淹天数应与剖面一致`);
  }
  // 跨季快照里的当季受淹天数 = 该季窗口内剖面重算
  const seasonDays = sc.time.seasonDays;
  for (const snap of state.snapshots) {
    for (const cell of snap.cells) {
      const slice = state.daily.filter((r) => r.day >= snap.startDay && r.day <= snap.endDay);
      const recomputed = slice.reduce((n, r) => n + (r.depths[cell.id] > cell.tolDepth + 1e-10 ? 1 : 0), 0);
      assert.equal(cell.floodDays, recomputed, `S${snap.season} ${cell.id} 季节快照受淹天数与剖面联合求解不一致`);
    }
  }
});

test('季节边界提交下季蓄水：默认不改变历史，开启反馈后按根系存活生效', () => {
  // 默认（wetland-meadow 未设置 vegetationDynamics）：全部系数为 1，历史数值不变
  const base = runStory();
  for (const log of base.seasonStorageLog) {
    for (const id of Object.keys(log.cells)) {
      assert.equal(log.cells[id].factor, 1, `${id} 默认不应改容量`);
    }
  }
  // 开启反馈：发生过植被切换的地块在季边界提交 rootLossFactor
  const scFb = Core.deepClone(sc);
  scFb.vegetationDynamics = { capacityFeedback: true, rootLossFactor: 0.82 };
  const st = Core.createInitialState(scFb);
  for (let d = 0; d < sc.time.horizonDays; d += 1) {
    Core.advanceDay(st, scFb, { planId: 'guided', gateOpening: d < sc.story.gatePullDay ? 0 : 1 });
  }
  const log = st.seasonStorageLog[0];
  assert.equal(log.cells.mw_b.factor, 0.82, 'mw_b 在 S1 内切换过，S2 起应按根系失活提交 0.82');
  assert.equal(log.cells.uw_a.factor, 1, 'uw_a 未切换，保持满容量');
  // 有效容量确实被水量层读取
  const cellB = sc.cells.find((c) => c.id === 'mw_b');
  const eff = Hydrology.effectiveCapVolume(cellB, st);
  assert.ok(eff < Hydrology.capVolume(cellB), '有效容量应小于名义容量');
});

test('旧季节存档：载入后保留尚未成熟的浸泡计时，短涨水不抹掉既有天数', () => {
  // 1) 学习段：uw_c 连续受淹一路累积到“存档时仍在浸泡”（tolDays=14，尚未切换）
  const st = Core.createInitialState(sc);
  for (let d = 0; d < 5; d += 1) Core.advanceDay(st, sc, { planId: 'guided', rainMm: 70, gateOpening: 0 });
  const archivedContinuous = st.flood.uw_c.continuousDays;
  assert.ok(archivedContinuous >= 2, `存档时 uw_c 应已有连续受淹计时，实际 ${archivedContinuous}`);
  assert.ok(st.veg.uw_c.state !== 'switched', '若已切换就不是“尚未成熟的计时”，请调整场景');
  const archive = Core.createArchive(st, sc);
  assert.equal(archive.flood.uw_c.continuousDays, archivedContinuous);
  assert.equal(archive.flood.uw_c.submerged, true, '存档应标注仍在浸泡（计时未成熟）');

  // 2) 载入旧存档：连续计时原样保留，植被侧“连续受淹天数”也保留
  const cont = Core.loadArchive(sc, archive);
  assert.equal(cont.flood.uw_c.continuousDays, archivedContinuous, '载入后连续计时必须原样保留');
  assert.equal(cont.veg.uw_c.floodDays, st.veg.uw_c.floodDays, '植被侧连续受淹天数同样保留');
  assert.equal(cont.flood.uw_c.startedDay, st.flood.uw_c.startedDay, '应由存档中的浸泡起点恢复，而不是按天数估算');

  // 3) 再来一天短涨水：在既有浸泡天数上 +1，而不是从 1 重新开始
  const before = cont.flood.uw_c.continuousDays;
  Core.advanceDay(cont, sc, { planId: 'short', rainMm: 30, gateOpening: 0 });
  assert.equal(cont.flood.uw_c.continuousDays, before + 1, '续淹应在既有浸泡天数上累加');
  assert.ok(cont.flood.uw_c.totalFloodDays >= before + 1, '累计浸泡天数继续增加');

  // 4) 存档文件本身不因后续仿真而改变——既有浸泡计时始终留在存档里
  assert.equal(archive.flood.uw_c.continuousDays, archivedContinuous, '存档持有的浸泡计时不被后续运行抹掉');
});

test('练习小样：两块同床面盆地终点水位相同、淹水历程不同', () => {
  const p = annotations.checkpoints.find((x) => x.key === 'learn-end').profile;
  assert.equal(p.length, 2);
  assert.ok(Math.abs(p[0].depth - p[1].depth) < 1e-4, `终点水深应相同：${p[0].depth} vs ${p[1].depth}`);
  assert.ok(Math.abs(p[0].surface - p[1].surface) < 1e-4, '同床面下水面高程也应相同');
  assert.notEqual(p[0].totalFloodDays, p[1].totalFloodDays, '两地淹水历程必须不同');
  assert.ok(p[0].switchedDay != null && p[1].switchedDay == null, '只有 A 发生过植被替换');
  assert.ok(annotations.assertions.equalEndpointDepth);
  assert.ok(annotations.assertions.differentSoakDays);
  assert.ok(annotations.assertions.onlyAReplaced);
});

test('练习小样：下一次降雨的蓄水差异来自 A 的植被替换，且可逐项归因', () => {
  const a = annotations.attribution;
  assert.ok(annotations.assertions.nextRainDiffersByCapacity);
  assert.ok(a.depthDifferenceM > 0.2, `同一场雨后 B 应明显更高：${a.depthDifferenceM} m`);
  assert.equal(a.vegetationReplacement.cell, 'A');
  assert.equal(a.vegetationReplacement.rootSurvival, 'lost');
  assert.ok(a.vegetationReplacement.factor < 1);
  assert.ok(a.vegetationReplacement.effectiveCapVolumeA < a.vegetationReplacement.nominalCapVolumeA);
  // 逐日差在降雨当天就出现，说明差异不是后续蒸发/闸排造成
  const firstRainDay = a.dailyLevels.find((r) => r.rainMm > 0);
  assert.ok(firstRainDay.difference > 0, '降雨当日起 B 就应更高');
  assert.ok(annotations.assertions.waterBalanceOk, '接续段水量账应闭合');
});

test('练习小样：撤销改渠（把唯一改动 gate.opening 改回）后能重演学习段', () => {
  assert.ok(annotations.assertions.rechannelReplays);
  const end = annotations.checkpoints.find((x) => x.key === 'learn-end').profile;
  const rechannel = annotations.controls.rechannel.profile;
  const again = annotations.controls['rechannel-again'].profile;
  assert.ok(Math.abs(rechannel[0].depth - end[0].depth) < 1e-6, '撤销改渠后 A 水位应原样重演');
  assert.ok(Math.abs(again[0].depth - end[0].depth) < 1e-6, '再次重演仍一致');
  // 唯一改动路径只有 gate.opening
  const pair = Core.oneInputPair(mini, mini.practice.rechannelPath, mini.practice.rechannelVariant, mini.practice.rechannelBaseline);
  const diffPaths = [];
  (function walk(x, y, prefix) {
    if (typeof x !== 'object' || x === null || typeof y !== 'object' || y === null) {
      if (x !== y) diffPaths.push(prefix || '$');
      return;
    }
    for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) {
      const key = prefix ? `${prefix}.${k}` : k;
      if (!(k in x) || !(k in y)) diffPaths.push(key);
      else walk(x[k], y[k], key);
    }
  })(pair.baseline, pair.variant, '');
  assert.deepEqual(diffPaths, ['gate.opening'], '撤销改渠只能改这一处输入');
});

test('同一输入下新旧接口的逐季区域积水剖面一致（门面 API vs 分层直调）', () => {
  const gateByDay = (d) => (d < sc.story.gatePullDay ? 0 : 1);
  // 旧接口：对外门面 Core.run（内部同样编排三层）
  const viaFacade = Core.run(sc, { planId: 'guided', gateSchedule: gateByDay });
  // 新接口：直接按层调用 advanceWater → updateFloodTrack → updateHabitat，季节边界手动提交
  const layered = Core.createInitialState(sc);
  for (let d = 0; d < sc.time.horizonDays; d += 1) {
    const rec = Hydrology.advanceWater(layered, sc, { planId: 'guided', gateOpening: gateByDay(d) });
    Flood.updateFloodTrack(layered, sc, rec);
    Habitat.updateHabitat(layered, sc, rec);
    layered.daily.push(rec);
    layered.day += 1;
    if (layered.day % sc.time.seasonDays === 0) {
      const snap = Core.takeSnapshot(layered, sc);
      layered.snapshots.push(snap);
      const committed = Habitat.commitSeasonStorage(layered, sc);
      snap.nextStorage = committed;
    }
  }

  // 逐日水量账与最终体积一致
  assert.equal(layered.daily.length, viaFacade.state.daily.length);
  for (const c of sc.cells) {
    assert.ok(Math.abs(layered.V[c.id] - viaFacade.state.V[c.id]) < 1e-9, `${c.id} 新旧接口最终储量不一致`);
  }

  // 逐季剖面逐项比对：水深、水面、有效容量、受淹天数、超阈天数
  assert.equal(layered.snapshots.length, viaFacade.state.snapshots.length);
  for (let i = 0; i < layered.snapshots.length; i += 1) {
    const a = layered.snapshots[i];
    const b = viaFacade.state.snapshots[i];
    assert.equal(a.season, b.season);
    for (const cell of sc.cells) {
      const x = a.cells.find((r) => r.id === cell.id);
      const y = b.cells.find((r) => r.id === cell.id);
      assert.ok(Math.abs(x.depth - y.depth) < 1e-9, `S${a.season} ${cell.id} 水深`);
      assert.ok(Math.abs(x.surface - y.surface) < 1e-9, `S${a.season} ${cell.id} 水面高程`);
      assert.ok(Math.abs(x.effectiveCapDepth - y.effectiveCapDepth) < 1e-9, `S${a.season} ${cell.id} 有效容量`);
      assert.equal(x.floodDays, y.floodDays, `S${a.season} ${cell.id} 受淹天数`);
      assert.equal(x.overDays, y.overDays, `S${a.season} ${cell.id} 超阈天数`);
      assert.ok(Math.abs(x.volume - y.volume) < 1e-9, `S${a.season} ${cell.id} 体积`);
    }
    assert.deepEqual(a.nextStorage, b.nextStorage, `S${a.season} 下季蓄水修订`);
  }

  // 旧接口的剖面取点与分层直调的季末剖面同源
  const points = Core.profilePoints(sc, layered);
  const last = layered.snapshots[layered.snapshots.length - 1];
  for (const p of points) {
    const snapCell = last.cells.find((r) => r.id === p.id);
    assert.ok(Math.abs(p.depth - snapCell.depth) < 1e-9, `${p.id} profilePoints 水深`);
    assert.ok(Math.abs(p.surface - snapCell.surface) < 1e-9, `${p.id} profilePoints 水面`);
    assert.ok(Math.abs(p.effectiveCapDepth - snapCell.effectiveCapDepth) < 1e-9, `${p.id} profilePoints 有效容量`);
  }
});

test('手算核对：根系失活缩小上游有效容量后，溢流交换上下游的水量去向', () => {
  // 上游 A 名义容量 100×0.5=50 m³；根失活系数 0.5 → 有效容量 25 m³
  // 下游 B 名义容量 100×1.0=100 m³，系数 1
  // 两地各降 600 mm = 60 m³；A 只能留下 25，余 35 溢给 B
  // 手算：A=25，B=60+35=95，全局 120；溢流 35 必须逐笔进账
  const scSwap = {
    time: { horizonDays: 1, seasonDays: 30 },
    solver: { mode: 'step', substeps: 1 },
    cells: [
      { id: 'a', name: '上游 A', zone: 'z', zoneLabel: 'Z', order: 0, x: 0, bed: 0, area: 100, capDepth: 0.5, vegetation: { tolDepth: 10, tolDays: 99, regrowDays: 1 } },
      { id: 'b', name: '下游 B', zone: 'z', zoneLabel: 'Z', order: 1, x: 1, bed: 0, area: 100, capDepth: 1, vegetation: { tolDepth: 10, tolDays: 99, regrowDays: 1 } }
    ],
    edges: [{ id: 'e1', from: 'a', to: 'b', kind: 'spill' }],
    gate: { cell: 'b', k: 0, opening: 0 },
    forcing: { evapMmPerDay: 0, activePlan: 'p', rainPlans: { p: { segments: [{ start: 0, end: 1, mmPerDay: 600 }] } } }
  };
  const state = Core.createInitialState(scSwap);
  state.storageFactors.a = 0.5; // 上季根系失活后提交的下季蓄水系数
  const rec = Hydrology.advanceWater(state, scSwap, { planId: 'p', gateOpening: 0 });

  const effA = Hydrology.effectiveCapVolume(scSwap.cells[0], state);
  assert.equal(effA, 25, '有效容量 = 名义 50 × 系数 0.5');
  assert.ok(Math.abs(state.V.a - 25) < 1e-9, 'A 应恰好蓄到有效容量 25');
  assert.ok(Math.abs(state.V.b - 95) < 1e-9, 'B 应得自身降雨 60 + A 溢流 35');
  assert.ok(Math.abs(rec.spillFlux.e1 - 35) < 1e-9, '应记录 A→B 溢流 35 m³');
  assert.equal(rec.overtopOutVol, 0, '水量没有出界，只在上游/下游间交换');
  assert.ok(Math.abs(rec.rainVol - 120) < 1e-9, '全区降雨 120 m³');
  assert.ok(Math.abs(rec.residual) < 1e-9, '交换后水量账仍闭合');
  assert.ok(Math.abs(Hydrology.totalVolume(state) - 120) < 1e-9, '全局储量守恒');
  const event = state.overflowLog.find((e) => e.edge === 'e1');
  assert.ok(event && Math.abs(event.volume - 35) < 1e-9, '溢流事件逐笔记录去向');
});

test('小样构建脚本产物与仓库文件名实一致，标注可复算', () => {
  const bundle = require('../js/mini-scenario-data.js');
  assert.deepEqual(bundle, mini, 'js/mini-scenario-data.js 应与 scenarios/mini-equal-level.json 同源，请运行 npm run build:mini');
  // 前三个检查点（学习段中/末、接续段）都带完整 6 项参数
  for (const cp of annotations.checkpoints) {
    assert.ok(Array.isArray(cp.profile) && cp.profile.length === 2, `${cp.key} 应有两条剖面`);
    for (const row of cp.profile) {
      assert.ok(row.bed === 1.3, '小样床面统一为 1.30 m');
      assert.ok(row.rootSurvival === 'lost' || row.rootSurvival === 'alive');
    }
  }
  assert.ok(annotations.sourceParams.A.realCell === 'mw_c');
  assert.ok(annotations.sourceParams.B.realCell === 'uw_a');
});
