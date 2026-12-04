// 标定扫描：调整 guided 主脉冲强度，输出主脉冲窗口逐日水深与容量溢流事件，
// 用于确定“上下游同日过阈”的阈值组合与溢流点。node tools/calibrate.mjs
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const require = createRequire(import.meta.url);
const Core = require('../js/wetland-core.js');
const here = dirname(fileURLToPath(import.meta.url));
const base = JSON.parse(readFileSync(join(here, '../scenarios/wetland-meadow.json'), 'utf8'));

function runWithPulse(intensity, pullDay = 14) {
  const sc = Core.deepClone(base);
  sc.forcing.rainPlans.guided.segments[1].mmPerDay = intensity;
  const state = Core.createInitialState(sc);
  const spills = [];
  for (let d = 0; d < sc.time.horizonDays; d += 1) {
    Core.advanceDay(state, sc, { planId: 'guided', gateOpening: d < pullDay ? 0 : 1 });
    for (const ev of state.overflowLog) {
      if (ev.day === d && ev.volume > 1e-6 && ev.to !== 'OUT') spills.push(ev);
    }
  }
  return { sc, state };
}

for (const p of [62, 70, 78, 86, 94]) {
  const { sc, state } = runWithPulse(p);
  console.log(`\n########## pulse ${p} mm/day (d8-12) ##########`);
  console.log('day   ' + sc.cells.map((c) => c.id.padStart(7)).join(''));
  for (const d of [7, 8, 9, 10, 11, 12, 13, 14, 15, 16]) {
    const r = state.daily[d];
    console.log(String(d).padStart(3) + '   ' + sc.cells.map((c) => r.depths[c.id].toFixed(3).padStart(7)).join(''));
  }
  const capInfo = sc.cells.map((c) => `${c.id}:cap${c.capDepth.toFixed(2)}`).join(' ');
  console.log('caps: ' + capInfo);
  const overEvents = state.overflowLog.filter((e) => e.day >= 8 && e.day <= 20 && e.volume > 0.01);
  const byEdge = {};
  for (const e of overEvents) {
    byEdge[e.edge] = byEdge[e.edge] || [];
    byEdge[e.edge].push(`d${e.day}:${e.volume.toFixed(1)}`);
  }
  console.log('overflow fluxes (m3): ' + Object.entries(byEdge).map(([k, v]) => `${k}[${v.join(', ')}]`).join('  '));
}
