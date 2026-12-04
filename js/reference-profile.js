/*!
 * WetlandReference — 区域积水剖面的独立参照实现（无依赖 UMD）
 *
 * 与 js/wetland-core.js 刻意分开编写：这里采用“逐日一次、显式通量”的粗步长
 * 逐格水量表（spreadsheet-style ledger），不使用核心的微步进/溢流切段。
 * 用途：
 *  1) 测试中与 WetlandCore 的季节剖面交叉核对（容差内一致）；
 *  2) tools/build-reference.mjs 生成 scenarios/reference-profile.json 黄金参照；
 *  3) 生态关卡视图把参照剖面画成虚线叠加。
 * 地形/容量/阈值语义与场景文件一致，但数值路径独立。
 */
(function (global, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (global) global.WetlandReference = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  const VERSION = '1.0.0-reference';
  const EPS = 1e-9;

  function clone(v) { return JSON.parse(JSON.stringify(v)); }

  function rainAt(sc, planId, day) {
    const plan = sc.forcing.rainPlans[planId || sc.forcing.activePlan];
    if (!plan) throw new Error('reference: unknown plan ' + planId);
    for (const s of plan.segments || []) {
      if (day >= s.start && day < s.end) return Number(s.mmPerDay) || 0;
    }
    return 0;
  }

  function evapAt(sc, day) {
    const e = sc.forcing.evapMmPerDay;
    if (Array.isArray(e)) return Number(e[Math.min(day, e.length - 1)]) || 0;
    return Number(e) || 0;
  }

  /**
   * 独立粗步长运行。
   * opts: { planId, gateOpening(常量), gateByDay:[每日开度], horizonDays }
   * 返回 { daily, seasons, ledger }
   */
  function runReference(scenario, opts) {
    opts = opts || {};
    const sc = clone(scenario);
    const horizon = opts.horizonDays || (sc.time && sc.time.horizonDays) || 120;
    const seasonDays = (sc.time && sc.time.seasonDays) || 30;
    const planId = opts.planId || sc.forcing.activePlan;

    const V = {};
    for (const c of sc.cells) V[c.id] = 0;

    const ledger = { rainIn: 0, evapOut: 0, gateOut: 0, overtopOut: 0 };
    const daily = [];
    const seasons = [];

    const gateOpeningAt = (day) => {
      if (Array.isArray(opts.gateByDay)) return Number(opts.gateByDay[day] != null ? opts.gateByDay[day] : opts.gateOpening != null ? opts.gateOpening : sc.gate.opening);
      return Number(opts.gateOpening != null ? opts.gateOpening : sc.gate.opening);
    };

    for (let day = 0; day < horizon; day += 1) {
      const rainMm = rainAt(sc, planId, day);
      const evapMm = evapAt(sc, day);
      const opening = gateOpeningAt(day);
      const rec = { day, rainMm, evapMm, gateOpening: opening, depths: {}, fluxes: {} };

      // 1) 降雨：按水深直接加到每块（日总量一次）
      for (const c of sc.cells) {
        const add = (rainMm / 1000) * c.area;
        V[c.id] += add;
        ledger.rainIn += add;
      }

      // 2) 蒸发：从当前储量扣除，不超过储量
      for (const c of sc.cells) {
        const want = (evapMm / 1000) * c.area;
        const out = Math.min(want, V[c.id]);
        V[c.id] -= out;
        ledger.evapOut += out;
      }

      // 3) 闸板：用日初（此刻）水深显式计算全天出流并限幅
      const gc = sc.cells.find((c) => c.id === sc.gate.cell);
      {
        const h = V[gc.id] / gc.area;
        const q = opening * Number(sc.gate.k || 0) * Math.sqrt(Math.max(h, 0));
        const out = Math.min(q, V[gc.id]);
        V[gc.id] -= out;
        ledger.gateOut += out;
        rec.fluxes.gate = out;
      }

      // 4) 邻接侧向交换：每条 seep 边按水面差做一次显式交换并限幅
      for (const e of sc.edges || []) {
        if (e.kind !== 'seep') continue;
        const a = sc.cells.find((c) => c.id === e.from);
        const b = sc.cells.find((c) => c.id === e.to);
        const etaA = a.bed + V[a.id] / a.area;
        const etaB = b.bed + V[b.id] / b.area;
        let flow = Number(e.seepK || 0) * (etaA - etaB); // 1 天
        if (flow >= 0) {
          flow = Math.min(flow, V[a.id]);
          V[a.id] -= flow;
          V[b.id] += flow;
        } else {
          flow = -Math.min(-flow, V[b.id]);
          V[b.id] += flow;
          V[a.id] -= flow;
        }
        rec.fluxes[e.id] = flow;
      }

      // 5) 容量溢流：按边顺序做多遍填-溢扫描（与核心同一定义、独立实现）
      let moved = true;
      let guard = 0;
      while (moved && guard < sc.cells.length + 3) {
        moved = false;
        guard += 1;
        for (const e of sc.edges || []) {
          if (e.kind !== 'spill' && e.kind !== 'spill-out') continue;
          const donor = sc.cells.find((c) => c.id === e.from);
          const cap = donor.area * donor.capDepth;
          const excess = V[donor.id] - cap;
          if (excess > EPS) {
            V[donor.id] = cap;
            if (e.to === 'OUT') {
              ledger.overtopOut += excess;
              rec.fluxes[e.id] = (rec.fluxes[e.id] || 0) + excess;
            } else {
              const receiver = sc.cells.find((c) => c.id === e.to);
              V[receiver.id] += excess;
              rec.fluxes[e.id] = (rec.fluxes[e.id] || 0) + excess;
            }
            moved = true;
          }
        }
      }

      for (const c of sc.cells) rec.depths[c.id] = V[c.id] / c.area;
      daily.push(rec);

      if ((day + 1) % seasonDays === 0) {
        const seasonNo = (day + 1) / seasonDays;
        const start = (seasonNo - 1) * seasonDays;
        const slice = daily.slice(start, day + 1);
        seasons.push({
          season: seasonNo,
          day: day + 1,
          cells: sc.cells.map((c) => {
            let peak = 0;
            let peakDay = null;
            let overDays = 0;
            for (const r of slice) {
              const h = r.depths[c.id];
              if (h > peak) { peak = h; peakDay = r.day; }
              if (h > c.vegetation.tolDepth + EPS) overDays += 1;
            }
            return {
              id: c.id,
              depth: V[c.id] / c.area,
              surface: c.bed + V[c.id] / c.area,
              peakDepth: peak,
              peakDay,
              overDays
            };
          })
        });
      }
    }

    const finalStorage = sc.cells.reduce((s, c) => s + V[c.id], 0);
    return {
      version: VERSION,
      planId,
      horizon,
      daily,
      seasons,
      ledger,
      finalStorage,
      closureResidual: finalStorage - (ledger.rainIn - ledger.evapOut - ledger.gateOut - ledger.overtopOut)
    };
  }

  /** 供界面/测试取某季参照剖面点 */
  function seasonProfilePoints(sc, refResult, seasonNo) {
    const sn = refResult.seasons.find((s) => s.season === seasonNo);
    if (!sn) return null;
    return sc.cells.map((c, i) => {
      const cell = sn.cells[i];
      return {
        id: c.id, index: i, x: c.x != null ? c.x : i,
        bed: c.bed, depth: cell.depth, surface: c.bed + cell.depth,
        capDepth: c.capDepth, rim: c.bed + c.capDepth,
        tolDepth: c.vegetation.tolDepth, tolSurface: c.bed + c.vegetation.tolDepth,
        peakDepth: cell.peakDepth, overDays: cell.overDays
      };
    });
  }

  return { VERSION, runReference, seasonProfilePoints };
});
