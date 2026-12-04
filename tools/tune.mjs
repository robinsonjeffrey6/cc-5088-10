// 开发调参/诊断脚本：node tools/tune.mjs
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const Core = require('../js/wetland-core.js');
const here = dirname(fileURLToPath(import.meta.url));
const sc = JSON.parse(readFileSync(join(here, '../scenarios/wetland-meadow.json'), 'utf8'));

function printResult(label, result) {
  const s = result.summary;
  console.log(`-- ${label} | balanceOk=${s.totals.balanceOk} closure=${s.totals.closureResidual.toExponential(2)} maxDayRes=${s.totals.maxDailyResidual.toExponential(2)}`);
  console.log('   totals m3: rain=' + s.totals.rainIn.toFixed(2) +
    ' evap=' + s.totals.evapOut.toFixed(2) +
    ' gate=' + s.totals.gateOut.toFixed(2) +
    ' overtop=' + s.totals.overtopOut.toFixed(2) +
    ' storageEnd=' + s.totals.finalStorage.toFixed(2));
  for (const c of sc.cells) {
    const m = s.perCell[c.id];
    console.log(
      `   ${c.id.padEnd(6)} tol=${c.vegetation.tolDepth.toFixed(2)} tolDays=${String(c.vegetation.tolDays).padStart(2)} ` +
      `peakH=${m.peakDepth.toFixed(3)}@${String(m.peakDay).padStart(3)} ` +
      `firstOver=${String(m.firstOverDay).padStart(3)} recede=${String(m.recedeDay).padStart(3)} ` +
      `overDays=${String(m.overDays).padStart(3)} switched@${String(m.switchedDay).padStart(3)} ` +
      `recovered@${String(m.recoveredDay).padStart(3)} final=${m.finalState}/${m.finalDepth.toFixed(3)}`
    );
  }
  console.log('   recoveryOrder: ' + s.recoveryOrder.join(' > '));
  const sw = s.switchEvents.map((e) => `${e.cell}@d${e.day}(${e.floodDays}d)`).join(', ');
  console.log('   switches: ' + (sw || 'none'));
}

console.log('=== A. guided story sequence (gate closed d0-13, open d14+) ===');
{
  const scenario = Core.deepClone(sc);
  const state = Core.createInitialState(scenario);
  for (let d = 0; d < scenario.time.horizonDays; d += 1) {
    Core.advanceDay(state, scenario, { planId: 'guided', gateOpening: d < sc.story.gatePullDay ? 0 : 1 });
  }
  const summary = Core.summarize(scenario, state);
  printResult('guided-story', { summary });
  console.log('\n   daily profile d0-30 (depths m):');
  const header = '   day  rain  gate | ' + sc.cells.map((c) => c.id.padStart(6)).join(' ');
  console.log(header);
  for (const r of state.daily.slice(0, 31)) {
    const hs = sc.cells.map((c) => r.depths[c.id].toFixed(3).padStart(6)).join(' ');
    console.log(`   ${String(r.day).padStart(3)}  ${String(r.rainMm).padStart(4)}  ${r.gateOpening} | ${hs}`);
  }
  console.log('\n   season snapshots:');
  for (const sn of state.snapshots) {
    console.log(`   S${sn.season} ${sn.label} endDay=${sn.day}` +
      sn.cells.map((c) => ` ${c.id}[end=${c.depth.toFixed(2)},pk=${c.peakDepth.toFixed(2)}@${c.peakDay},over=${c.overDays},${c.vegState}${c.switchedDay != null ? '/sw' + c.switchedDay : ''}${c.recoveredDay != null ? '/rc' + c.recoveredDay : ''}]`).join(''));
  }
}

console.log('\n=== B. practice pair on guided: gate constant 0 vs 1 ===');
printResult('guided/gate0', Core.run(sc, { planId: 'guided', gateOpening: 0 }));
printResult('guided/gate1', Core.run(sc, { planId: 'guided', gateOpening: 1 }));

console.log('\n=== C. short plan + immediate ebb (gate closed d0-1 during rain, open d2+) ===');
{
  const scenario = Core.deepClone(sc);
  const state = Core.createInitialState(scenario);
  for (let d = 0; d < scenario.time.horizonDays; d += 1) {
    Core.advanceDay(state, scenario, { planId: 'short', gateOpening: d < 2 ? 0 : 1 });
  }
  printResult('short-ebb-seq', { summary: Core.summarize(scenario, state) });
  for (const d of [0, 1, 2, 3, 4, 5, 7, 10, 14, 20]) {
    const r = state.daily[d];
    console.log(`   d${String(d).padStart(3)} rain=${String(r.rainMm).padStart(3)} gate=${r.gateOpening} H[${sc.cells.map((c) => `${c.id}:${r.depths[c.id].toFixed(3)}`).join(' ')}]`);
  }
}

console.log('\n=== C2. short plan constant gate open (control) ===');
printResult('short/open', Core.run(sc, { planId: 'short', gateOpening: 1 }));

console.log('\n=== D. long segmented vs short, same gate=0 (rain-type comparison) ===');
printResult('long/gate0', Core.run(sc, { planId: 'long', gateOpening: 0 }));
printResult('short/gate0', Core.run(sc, { planId: 'short', gateOpening: 0 }));

console.log('\n=== E. solver mode agreement (guided story constants) ===');
const a = Core.run(sc, { planId: 'guided', gateOpening: 0, mode: 'step' });
const b = Core.run(sc, { planId: 'guided', gateOpening: 0, mode: 'segment' });
for (const c of sc.cells) {
  const da = a.summary.perCell[c.id].peakDepth;
  const db = b.summary.perCell[c.id].peakDepth;
  console.log(`   ${c.id}: peak step=${da.toFixed(4)} segment=${db.toFixed(4)} diff=${Math.abs(da - db).toExponential(2)} | overDays ${a.summary.perCell[c.id].overDays}/${b.summary.perCell[c.id].overDays}`);
}
console.log('   balance step:', a.summary.totals.balanceOk, a.summary.totals.maxDailyResidual.toExponential(2),
  '| segment:', b.summary.totals.balanceOk, b.summary.totals.maxDailyResidual.toExponential(2));
