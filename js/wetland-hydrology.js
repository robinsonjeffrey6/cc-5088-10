/*!
 * WetlandHydrology — 水量推进（纯水力，无栖地响应）
 *
 * 与 js/wetland-core.js 拆分后的第一层：只负责“水从哪里来、到哪里去”。
 * 每日微步内依次处理降雨、蒸发、闸板出流、邻接侧向交换、容量溢流，
 * 产出逐日水深/体积与连续水量账（rainIn/evapOut/gateOut/overtopOut）。
 * 本层不读植被阈值、不改植被状态；淹水时段由 js/wetland-flood.js 独立判定，
 * 栖地响应由 js/wetland-habitat.js 独立推进。
 *
 * 下季有效蓄洪容量 = area × capDepth × state.storageFactors[cell]，
 * storageFactors 由栖地系统在季节边界“按根系是否存活”提交，本层只读取。
 */
(function (global, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (global) global.WetlandHydrology = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  const EPS = 1e-10;

  function findCell(sc, id) {
    const cell = sc.cells.find((c) => c.id === id);
    if (!cell) throw new Error('WetlandHydrology: 未知地块 id=' + id);
    return cell;
  }

  function capVolume(cell) {
    return cell.area * cell.capDepth;
  }

  /** 下季有效容量（默认系数 1，不改变历史结果） */
  function storageFactorOf(state, cellId) {
    const factors = state && state.storageFactors;
    const f = factors && factors[cellId];
    return Number.isFinite(f) && f > 0 ? f : 1;
  }

  function effectiveCapVolume(cell, state) {
    return capVolume(cell) * storageFactorOf(state, cell.id);
  }

  function totalVolume(state) {
    let sum = 0;
    for (const id of Object.keys(state.V)) sum += state.V[id];
    return sum;
  }

  function seasonDaysOf(sc) {
    return (sc.time && sc.time.seasonDays) || 30;
  }

  function horizonDaysOf(sc) {
    return (sc.time && sc.time.horizonDays) || 120;
  }

  function seasonLabel(sc, seasonNo) {
    const labels = sc.time && sc.time.seasonLabels;
    if (Array.isArray(labels) && labels[seasonNo - 1]) return labels[seasonNo - 1];
    return '第' + seasonNo + '季';
  }

  function planOf(sc, planId) {
    const id = planId || (sc.forcing && sc.forcing.activePlan);
    const plan = sc.forcing && sc.forcing.rainPlans && sc.forcing.rainPlans[id];
    if (!plan) throw new Error('WetlandHydrology: 未知雨型 planId=' + id);
    return plan;
  }

  function rainMmAt(sc, planId, day) {
    const segments = planOf(sc, planId).segments || [];
    for (const seg of segments) {
      if (day >= seg.start && day < seg.end) return Number(seg.mmPerDay) || 0;
    }
    return 0;
  }

  /** 分地块降雨：段的 cells 字段可把降雨限定在部分地块（“改渠”即改这个过滤） */
  function rainMmAtCell(sc, planId, day, cellId) {
    const segments = planOf(sc, planId).segments || [];
    for (const seg of segments) {
      if (day >= seg.start && day < seg.end) {
        if (seg.cells && !seg.cells.includes(cellId)) continue;
        return Number(seg.mmPerDay) || 0;
      }
    }
    return 0;
  }

  function evapMmAt(sc, day) {
    const e = sc.forcing && sc.forcing.evapMmPerDay;
    if (Array.isArray(e)) return Number(e[Math.min(day, e.length - 1)]) || 0;
    if (e && typeof e === 'object') {
      const seasonNo = Math.floor(day / seasonDaysOf(sc)) + 1;
      return Number(e['s' + seasonNo] != null ? e['s' + seasonNo] : e.default) || 0;
    }
    return Number(e) || 0;
  }

  function gateRatePerDay(sc, opening, depth) {
    const g = sc.gate || {};
    return Number(opening || 0) * Number(g.k || 0) * Math.sqrt(Math.max(depth, 0));
  }

  /** 容量以上的定向溢流（填-溢桶），沿边数组顺序多遍扫描保证链式传导 */
  function cascadeSpill(state, sc, rec) {
    const edges = sc.edges || [];
    let moved = true;
    let passes = 0;
    while (moved && passes < sc.cells.length + 3) {
      moved = false;
      passes += 1;
      for (const e of edges) {
        if (e.kind !== 'spill' && e.kind !== 'spill-out') continue;
        const donor = findCell(sc, e.from);
        const cap = effectiveCapVolume(donor, state);
        const excess = state.V[donor.id] - cap;
        if (excess > EPS) {
          const amt = excess;
          state.V[donor.id] = cap;
          if (e.to === 'OUT') {
            state.ledger.overtopOut += amt;
            rec.overtopOutVol += amt;
          } else {
            const receiver = findCell(sc, e.to);
            state.V[receiver.id] += amt;
          }
          rec.spillFlux[e.id] = (rec.spillFlux[e.id] || 0) + amt;
          state.ledger.spillGross += amt;
          moved = true;
        }
      }
    }
  }

  /**
   * 推进一天的水量（不推进 day、不写 daily、不动植被）。
   * opts: { rainMm, evapMm, gateOpening, mode, substeps, planId }
   */
  function advanceWater(state, sc, opts) {
    opts = opts || {};
    const day = state.day;
    const mode = opts.mode || state.solverMode || (sc.solver && sc.solver.mode) || 'step';
    const planId = opts.planId || sc.forcing.activePlan;
    const rainMm = opts.rainMm != null ? Number(opts.rainMm) : rainMmAt(sc, planId, day);
    const evapMm = opts.evapMm != null ? Number(opts.evapMm) : evapMmAt(sc, day);
    const gateOpening = opts.gateOpening != null ? Number(opts.gateOpening) : state.gateOpening;
    state.gateOpening = gateOpening;
    state.solverMode = mode;

    const dayLen = 1;
    const nSub = opts.substeps || (sc.solver && sc.solver.substeps) || (mode === 'segment' ? 8 : 12);
    const dtBase = dayLen / nSub;

    const storageStart = totalVolume(state);
    const rec = {
      day,
      rainMm,
      evapMm,
      gateOpening,
      mode,
      depths: {},
      volumes: {},
      rainVol: 0,
      rainVolByCell: {},
      evapVol: 0,
      gateOutVol: 0,
      overtopOutVol: 0,
      seepFlux: {},
      spillFlux: {},
      storageStart,
      storageEnd: 0,
      residual: 0,
      events: []
    };

    const rainRate = {};
    const evapRate = {};
    for (const c of sc.cells) {
      const cellRain = opts.rainMm != null ? Number(opts.rainMm) : rainMmAtCell(sc, planId, day, c.id);
      rainRate[c.id] = (cellRain / 1000) * c.area;
      evapRate[c.id] = (evapMm / 1000) * c.area;
    }

    let t = 0;
    let guard = 0;
    while (t < dayLen - 1e-12 && guard < 1000) {
      guard += 1;
      let dt = Math.min(dtBase, dayLen - t);

      if (mode === 'segment') {
        let cut = dt;
        for (const c of sc.cells) {
          const cap = effectiveCapVolume(c, state);
          if (state.V[c.id] >= cap - 1e-7) continue;
          let rate = rainRate[c.id] - evapRate[c.id];
          if (c.id === sc.gate.cell) {
            rate -= gateRatePerDay(sc, gateOpening, state.V[c.id] / c.area);
          }
          if (rate > EPS) {
            const tc = (cap - state.V[c.id]) / rate;
            if (tc > 0 && tc < cut) cut = tc;
          }
        }
        dt = Math.max(1e-7, Math.min(dt, cut));
      }

      for (const c of sc.cells) {
        const rainAdd = rainRate[c.id] * dt;
        state.V[c.id] += rainAdd;
        rec.rainVol += rainAdd;
        rec.rainVolByCell[c.id] = (rec.rainVolByCell[c.id] || 0) + rainAdd;
        state.ledger.rainIn += rainAdd;

        let evapOut = evapRate[c.id] * dt;
        if (evapOut > state.V[c.id]) evapOut = state.V[c.id];
        state.V[c.id] -= evapOut;
        rec.evapVol += evapOut;
        state.ledger.evapOut += evapOut;
      }

      const gateCell = findCell(sc, sc.gate.cell);
      {
        const h = state.V[gateCell.id] / gateCell.area;
        const q = gateRatePerDay(sc, gateOpening, h);
        let out = q * dt;
        if (out > state.V[gateCell.id]) out = state.V[gateCell.id];
        state.V[gateCell.id] -= out;
        rec.gateOutVol += out;
        state.ledger.gateOut += out;
      }

      for (const e of sc.edges || []) {
        if (e.kind !== 'seep') continue;
        const a = findCell(sc, e.from);
        const b = findCell(sc, e.to);
        const etaA = a.bed + state.V[a.id] / a.area;
        const etaB = b.bed + state.V[b.id] / b.area;
        const k = Number(e.seepK != null ? e.seepK : (sc.seepage && sc.seepage.k) || 0);
        let flow = k * (etaA - etaB) * dt; // 正：a -> b
        if (flow >= 0) {
          flow = Math.min(flow, state.V[a.id]);
          state.V[a.id] -= flow;
          state.V[b.id] += flow;
        } else {
          flow = -Math.min(-flow, state.V[b.id]);
          state.V[b.id] += flow;
          state.V[a.id] -= flow;
        }
        rec.seepFlux[e.id] = (rec.seepFlux[e.id] || 0) + flow;
        state.ledger.seepGross += Math.abs(flow);
      }

      cascadeSpill(state, sc, rec);

      t += dt;
    }

    for (const e of sc.edges || []) {
      const vol = rec.spillFlux[e.id] || 0;
      if (vol > 1e-6) {
        state.overflowLog.push({ day, edge: e.id, from: e.from, to: e.to, volume: vol });
        rec.events.push({ type: 'overflow', edge: e.id, from: e.from, to: e.to, volume: vol });
      }
    }

    for (const c of sc.cells) {
      rec.depths[c.id] = state.V[c.id] / c.area;
      rec.volumes[c.id] = state.V[c.id];
    }

    rec.storageEnd = totalVolume(state);
    const boundaryOut = rec.gateOutVol + rec.overtopOutVol;
    rec.residual = rec.storageStart + rec.rainVol - rec.evapVol - boundaryOut - rec.storageEnd;
    if (Math.abs(rec.residual) > state.ledger.maxResidual) state.ledger.maxResidual = Math.abs(rec.residual);

    return rec;
  }

  return {
    EPS,
    findCell,
    capVolume,
    storageFactorOf,
    effectiveCapVolume,
    totalVolume,
    seasonDaysOf,
    horizonDaysOf,
    seasonLabel,
    planOf,
    rainMmAt,
    rainMmAtCell,
    evapMmAt,
    gateRatePerDay,
    cascadeSpill,
    advanceWater
  };
});
