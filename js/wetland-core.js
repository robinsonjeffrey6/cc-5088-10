/*!
 * WetlandCore — 湿地水位联动仿真核心（无依赖，浏览器 <script> 与 Node require 共用）
 *
 * 模型约定：
 *  - 6 个（或任意链式）地块，每块有床面高程 bed(m)、面积 area(m²)、蓄洪容量水深 capDepth(m)。
 *  - 水量状态为体积 V(m³)，水深 h = V / area，水面高程 eta = bed + h。
 *  - 逐日推进；每天可细分微步。过程通量全部记账：
 *      降雨 rainIn、蒸发 evapOut、闸板 gateOut（边界）、漫溢 overtopOut（边界）、
 *      地块间溢流 spill（容量以上，定向）与侧向连通 seep（水面差驱动，双向）。
 *  - 内部通量（spill/seep）只在地块间转移，全局水量账：
 *      V_end = V_start + rainIn - evapOut - gateOut - overtopOut
 *  - 植被按“超耐淹水深的连续天数”做状态切换：
 *      good → stress（h > tolDepth）→ switched（连续超阈天数 >= tolDays）
 *      退水后 → recovering（累计 regrowDays 个适宜日）→ good（记录 recoveredDay）
 */
(function (global, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (global) global.WetlandCore = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  const VERSION = '1.0.0';
  const EPS = 1e-10;

  function deepClone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function findCell(sc, id) {
    const cell = sc.cells.find((c) => c.id === id);
    if (!cell) throw new Error('WetlandCore: 未知地块 id=' + id);
    return cell;
  }

  function capVolume(cell) {
    return cell.area * cell.capDepth;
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
    if (!plan) throw new Error('WetlandCore: 未知雨型 planId=' + id);
    return plan;
  }

  function rainMmAt(sc, planId, day) {
    const segments = planOf(sc, planId).segments || [];
    for (const seg of segments) {
      if (day >= seg.start && day < seg.end) return Number(seg.mmPerDay) || 0;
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

  /** 按点路径写入，例如 gate.opening = 1 */
  function applyPath(target, path, value) {
    const parts = String(path).split('.');
    let node = target;
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (node[parts[i]] == null) throw new Error('WetlandCore: 路径不存在 ' + path);
      node = node[parts[i]];
    }
    node[parts[parts.length - 1]] = value;
    return target;
  }

  /** 生成“只改一处输入”的基线/变体场景对 */
  function oneInputPair(sc, path, variantValue, baselineValue) {
    const baseline = deepClone(sc);
    const variant = deepClone(sc);
    const baseVal = baselineValue != null ? baselineValue : (path.split('.').reduce((o, k) => o && o[k], baseline));
    applyPath(baseline, path, baseVal);
    applyPath(variant, path, variantValue);
    return { baseline, variant, path, baselineValue: baseVal, variantValue };
  }

  function createInitialState(sc) {
    const V = {};
    const veg = {};
    for (const c of sc.cells) {
      V[c.id] = 0;
      veg[c.id] = {
        state: 'good', // good | stress | switched | recovering
        floodDays: 0, // 当前连续超阈天数
        episodeMaxFlood: 0,
        dryDays: 0,
        maxDepth: 0,
        firstOverDay: null,
        crossAboveDay: null,
        recedeDay: null,
        switchedDay: null,
        recoverStartDay: null,
        recoveredDay: null,
        switchCount: 0
      };
    }
    const spillFlux = {};
    const seepFlux = {};
    for (const e of sc.edges || []) {
      if (e.kind === 'seep') seepFlux[e.id] = 0;
      else spillFlux[e.id] = 0;
    }
    return {
      day: 0,
      V,
      gateOpening: Number((sc.gate && sc.gate.opening) || 0),
      solverMode: (sc.solver && sc.solver.mode) || 'step',
      veg,
      ledger: {
        rainIn: 0,
        evapOut: 0,
        gateOut: 0,
        overtopOut: 0,
        seepGross: 0,
        spillGross: 0,
        maxResidual: 0
      },
      daily: [],
      snapshots: [],
      events: [],
      overflowLog: []
    };
  }

  function gateRatePerDay(sc, opening, depth) {
    const g = sc.gate || {};
    return Number(opening || 0) * Number(g.k || 0) * Math.sqrt(Math.max(depth, 0));
  }

  /** 容量以上的定向溢流（填-溢桶），沿边数组顺序做多遍扫描保证链式传导，全部记账且守恒 */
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
        const cap = capVolume(donor);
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

  function pushEvent(state, type, payload) {
    const evt = Object.assign({ day: state.day, type }, payload);
    state.events.push(evt);
    return evt;
  }

  /** 植被状态机：淹水时长控制切换，退水后按恢复天数回到健康 */
  function updateVegetation(state, sc, rec) {
    for (const c of sc.cells) {
      const h = state.V[c.id] / c.area;
      const v = state.veg[c.id];
      const veg = c.vegetation || {};
      const tolDepth = Number(veg.tolDepth != null ? veg.tolDepth : Infinity);
      const tolDays = Number(veg.tolDays || Infinity);
      const regrowDays = Number(veg.regrowDays || 7);
      const over = h > tolDepth + EPS;

      rec.depths[c.id] = h;
      rec.volumes[c.id] = state.V[c.id];

      if (over) {
        v.maxDepth = Math.max(v.maxDepth, h);
        if (v.firstOverDay === null) {
          v.firstOverDay = state.day;
          v.crossAboveDay = state.day;
          pushEvent(state, 'threshold-cross', {
            cell: c.id, name: c.name, depth: h, tolDepth,
            zone: c.zone
          });
          rec.events.push({ type: 'threshold-cross', cell: c.id, depth: h });
        }
        if (v.state === 'good' || v.state === 'recovering') {
          if (v.state === 'recovering') v.dryDays = 0;
          v.floodDays = 1;
        } else {
          v.floodDays += 1;
        }
        if (v.floodDays >= tolDays && v.state !== 'switched') {
          v.state = 'switched';
          v.switchedDay = state.day;
          v.switchCount += 1;
          pushEvent(state, 'veg-switch', {
            cell: c.id, name: c.name, floodDays: v.floodDays, tolDays,
            depth: h, zone: c.zone, vegetation: veg.label
          });
          rec.events.push({ type: 'veg-switch', cell: c.id, floodDays: v.floodDays });
        } else if (v.state === 'good') {
          v.state = 'stress';
        }
        if (v.state === 'recovering') v.state = 'stress';
      } else {
        if (v.state === 'stress' || v.state === 'switched') {
          v.episodeMaxFlood = Math.max(v.episodeMaxFlood, v.floodDays);
          v.recedeDay = state.day;
          v.recoverStartDay = state.day;
          v.state = 'recovering';
          v.dryDays = 0;
          pushEvent(state, 'recede', {
            cell: c.id, name: c.name, floodDays: v.floodDays,
            switched: v.switchedDay != null && v.recoveredDay == null
          });
          rec.events.push({ type: 'recede', cell: c.id, floodDays: v.floodDays });
          v.floodDays = 0;
        } else if (v.state === 'recovering') {
          v.dryDays += 1;
          if (v.dryDays >= regrowDays) {
            v.state = 'good';
            v.recoveredDay = state.day;
            pushEvent(state, 'recovery', { cell: c.id, name: c.name });
            rec.events.push({ type: 'recovery', cell: c.id });
          }
        }
      }

      rec.veg[c.id] = {
        state: v.state,
        floodDays: v.floodDays,
        dryDays: v.dryDays,
        maxDepth: v.maxDepth,
        switchedDay: v.switchedDay,
        recoveredDay: v.recoveredDay,
        firstOverDay: v.firstOverDay,
        recedeDay: v.recedeDay
      };
    }
  }

  function takeSnapshot(state, sc) {
    const seasonDays = seasonDaysOf(sc);
    const seasonNo = state.day / seasonDays;
    const startDay = (seasonNo - 1) * seasonDays;
    const slice = state.daily.filter((r) => r.day >= startDay && r.day < state.day);
    const eventsInSeason = state.events.filter((e) => e.day >= startDay && e.day < state.day);
    const cells = sc.cells.map((c) => {
      const tol = c.vegetation.tolDepth;
      let peak = { depth: -Infinity, day: null };
      let overDays = 0;
      for (const r of slice) {
        const h = r.depths[c.id];
        if (h > peak.depth) peak = { depth: h, day: r.day };
        if (h > tol + EPS) overDays += 1;
      }
      const v = state.veg[c.id];
      return {
        id: c.id,
        name: c.name,
        zone: c.zone,
        zoneLabel: c.zoneLabel,
        x: c.x,
        bed: c.bed,
        area: c.area,
        capDepth: c.capDepth,
        depth: state.V[c.id] / c.area,
        volume: state.V[c.id],
        surface: c.bed + state.V[c.id] / c.area,
        rim: c.bed + c.capDepth,
        tolDepth: tol,
        tolSurface: c.bed + tol,
        peakDepth: Number.isFinite(peak.depth) ? peak.depth : 0,
        peakDay: peak.day,
        overDays,
        vegState: v.state,
        floodDays: v.floodDays,
        switchedDay: v.switchedDay,
        recoveredDay: v.recoveredDay,
        firstOverDay: v.firstOverDay,
        recedeDay: v.recedeDay
      };
    });
    return {
      season: seasonNo,
      label: seasonLabel(sc, seasonNo),
      startDay,
      endDay: state.day - 1,
      day: state.day,
      cells,
      events: eventsInSeason.map((e) => Object.assign({}, e))
    };
  }

  /**
   * 推进一天（核心入口，UI 单步/播放与测试共用）。
   * opts: { rainMm, evapMm, gateOpening, mode, substeps }
   */
  function advanceDay(state, sc, opts) {
    opts = opts || {};
    const day = state.day;
    const mode = opts.mode || state.solverMode || (sc.solver && sc.solver.mode) || 'step';
    const planId = opts.planId || sc.forcing.activePlan;
    const rainMm = opts.rainMm != null ? Number(opts.rainMm) : rainMmAt(sc, planId, day);
    const evapMm = opts.evapMm != null ? Number(opts.evapMm) : evapMmAt(sc, day);
    const gateOpening = opts.gateOpening != null ? Number(opts.gateOpening) : state.gateOpening;
    state.gateOpening = gateOpening;
    state.solverMode = mode;

    const dayLen = 1; // 一天 = 1 个时间单位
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
      evapVol: 0,
      gateOutVol: 0,
      overtopOutVol: 0,
      seepFlux: {},
      spillFlux: {},
      storageStart,
      storageEnd: 0,
      residual: 0,
      veg: {},
      events: []
    };

    const rainRate = {};
    const evapRate = {};
    for (const c of sc.cells) {
      rainRate[c.id] = (rainMm / 1000) * c.area; // m³/day
      evapRate[c.id] = (evapMm / 1000) * c.area;
    }

    let t = 0;
    let guard = 0;
    while (t < dayLen - 1e-12 && guard < 1000) {
      guard += 1;
      let dt = Math.min(dtBase, dayLen - t);

      if (mode === 'segment') {
        // 在溢流点切段：把本微步缩短到“某地块恰好蓄满（到达容量溢流点）”的时刻。
        // 已在容量点的地块不在此处理——微步后的 cascadeSpill 会立即把超量导走。
        let cut = dt;
        for (const c of sc.cells) {
          const cap = capVolume(c);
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

      // 1) 降雨入流与蒸发耗水（按微步比例）
      for (const c of sc.cells) {
        const rainAdd = rainRate[c.id] * dt;
        state.V[c.id] += rainAdd;
        rec.rainVol += rainAdd;
        state.ledger.rainIn += rainAdd;

        let evapOut = evapRate[c.id] * dt;
        if (evapOut > state.V[c.id]) evapOut = state.V[c.id];
        state.V[c.id] -= evapOut;
        rec.evapVol += evapOut;
        state.ledger.evapOut += evapOut;
      }

      // 2) 闸板出流（水头驱动，显式微步，出流不超过当前储量）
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

      // 3) 邻接地块侧向连通交换（水面高程差驱动，双向，逐笔记录带符号通量）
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

      // 4) 容量溢流（填-溢），保证任何地块日末不超过蓄洪容量（除非数值 eps）
      cascadeSpill(state, sc, rec);

      t += dt;
    }

    // 溢流事件按“天 × 边”聚合一条，供界面事件流与断言使用
    for (const e of sc.edges || []) {
      const vol = rec.spillFlux[e.id] || 0;
      if (vol > 1e-6) {
        state.overflowLog.push({ day, edge: e.id, from: e.from, to: e.to, volume: vol });
        rec.events.push({ type: 'overflow', edge: e.id, from: e.from, to: e.to, volume: vol });
      }
    }

    // 5) 植被计时与状态切换（日分辨率，与剖面读数同一时间轴）
    updateVegetation(state, sc, rec);

    rec.storageEnd = totalVolume(state);
    const boundaryOut = rec.gateOutVol + rec.overtopOutVol;
    rec.residual = rec.storageStart + rec.rainVol - rec.evapVol - boundaryOut - rec.storageEnd;
    if (Math.abs(rec.residual) > state.ledger.maxResidual) state.ledger.maxResidual = Math.abs(rec.residual);

    state.daily.push(rec);
    state.day += 1;

    const seasonDays = seasonDaysOf(sc);
    if (state.day % seasonDays === 0) {
      state.snapshots.push(takeSnapshot(state, sc));
    }
    return rec;
  }

  /** 完整运行一个雨型；opts: { planId, gateOpening(常量), gateSchedule(day=>opening|数组), mode, horizonDays, onDay } */
  function run(sc, opts) {
    opts = opts || {};
    const scenario = deepClone(sc);
    if (opts.planId) scenario.forcing.activePlan = opts.planId;
    if (opts.gateOpening != null) scenario.gate.opening = opts.gateOpening;
    if (opts.mode) {
      scenario.solver = scenario.solver || {};
      scenario.solver.mode = opts.mode;
    }
    const state = createInitialState(scenario);
    const horizon = opts.horizonDays || horizonDaysOf(sc);
    for (let d = 0; d < horizon; d += 1) {
      const stepOpts = {};
      if (opts.gateSchedule) {
        const g = typeof opts.gateSchedule === 'function'
          ? opts.gateSchedule(d, state)
          : (Array.isArray(opts.gateSchedule) ? opts.gateSchedule[d] : null);
        if (g != null) stepOpts.gateOpening = Number(g);
      }
      advanceDay(state, scenario, stepOpts);
      if (typeof opts.onDay === 'function') opts.onDay(state, state.daily[state.daily.length - 1]);
    }
    return { scenario, state, summary: summarize(scenario, state) };
  }

  /** 汇总每个地块的峰值、超阈天数、切换/恢复时点与全局水量账 */
  function summarize(sc, state) {
    const perCell = {};
    for (const c of sc.cells) {
      const tol = c.vegetation.tolDepth;
      let peakDepth = -Infinity;
      let peakDay = null;
      let overDays = 0;
      let firstOverDay = null;
      let recedeDay = null;
      for (const r of state.daily) {
        const h = r.depths[c.id];
        if (h > peakDepth) { peakDepth = h; peakDay = r.day; }
        if (h > tol + EPS) {
          overDays += 1;
          if (firstOverDay === null) firstOverDay = r.day;
        } else if (firstOverDay !== null && recedeDay === null) {
          recedeDay = r.day;
        }
      }
      const v = state.veg[c.id];
      perCell[c.id] = {
        id: c.id,
        name: c.name,
        zone: c.zone,
        zoneLabel: c.zoneLabel,
        tolDepth: tol,
        peakDepth: Number.isFinite(peakDepth) ? peakDepth : 0,
        peakDay,
        overDays,
        firstOverDay,
        recedeDay,
        switchedDay: v.switchedDay,
        recoveredDay: v.recoveredDay,
        switchCount: v.switchCount,
        finalState: v.state,
        finalDepth: state.V[c.id] / c.area
      };
    }
    const recoveryOrder = sc.cells
      .map((c) => perCell[c.id])
      .sort((a, b) => {
        const ra = a.recoveredDay == null ? Infinity : a.recoveredDay;
        const rb = b.recoveredDay == null ? Infinity : b.recoveredDay;
        if (ra !== rb) return ra - rb;
        return (a.recedeDay == null ? Infinity : a.recedeDay) - (b.recedeDay == null ? Infinity : b.recedeDay);
      })
      .map((m) => m.id);

    const ledger = state.ledger;
    const finalStorage = totalVolume(state);
    const closureResidual = finalStorage - (
      state.daily.length ? state.daily[0].storageStart : 0
    ) - ledger.rainIn + ledger.evapOut + ledger.gateOut + ledger.overtopOut;
    return {
      perCell,
      recoveryOrder,
      totals: {
        rainIn: ledger.rainIn,
        evapOut: ledger.evapOut,
        gateOut: ledger.gateOut,
        overtopOut: ledger.overtopOut,
        boundaryOut: ledger.gateOut + ledger.overtopOut,
        finalStorage,
        maxDailyResidual: ledger.maxResidual,
        closureResidual,
        balanceOk: Math.abs(closureResidual) < 1e-6 && ledger.maxResidual < 1e-6
      },
      eventCount: state.events.length,
      switchEvents: state.events.filter((e) => e.type === 'veg-switch')
    };
  }

  /** 由当前状态生成剖面图数据（沿上游→下游） */
  function profilePoints(sc, stateOrDepths) {
    const depths = stateOrDepths && stateOrDepths.V ? null : stateOrDepths;
    return sc.cells.map((c, i) => {
      const h = stateOrDepths && stateOrDepths.V ? stateOrDepths.V[c.id] / c.area : depths[c.id];
      return {
        index: i,
        id: c.id,
        name: c.name,
        zone: c.zone,
        zoneLabel: c.zoneLabel,
        x: c.x != null ? c.x : i,
        bed: c.bed,
        area: c.area,
        depth: h,
        surface: c.bed + h,
        capDepth: c.capDepth,
        rim: c.bed + c.capDepth,
        tolDepth: c.vegetation.tolDepth,
        tolSurface: c.bed + c.vegetation.tolDepth,
        vegLabel: c.vegetation.label
      };
    });
  }

  return {
    VERSION,
    deepClone,
    findCell,
    capVolume,
    totalVolume,
    seasonDaysOf,
    horizonDaysOf,
    seasonLabel,
    planOf,
    rainMmAt,
    evapMmAt,
    applyPath,
    oneInputPair,
    createInitialState,
    advanceDay,
    run,
    summarize,
    takeSnapshot,
    profilePoints
  };
});
