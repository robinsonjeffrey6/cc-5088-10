/*!
 * WetlandCore — 湿地水位联动仿真核心（无依赖，浏览器 <script> 与 Node require 共用）
 *
 * 结构（本轮拆分为三层，本文件只做门面/编排）：
 *   js/wetland-hydrology.js — 水量推进：降雨/蒸发/闸板/侧向交换/容量溢流与连续水量账
 *   js/wetland-flood.js     — 洪水计时：各地块连续受淹时段（只读水深）
 *   js/wetland-habitat.js   — 栖地响应：植被状态机、根系存活、季节边界提交下季蓄水
 *
 * 模型约定：
 *  - 6 个（或任意链式）地块，每块有床面高程 bed(m)、面积 area(m²)、蓄洪容量水深 capDepth(m)。
 *  - 水量状态为体积 V(m³)，水深 h = V / area，水面高程 eta = bed + h。
 *  - 逐日推进；每天可细分微步。过程通量全部记账：
 *      降雨 rainIn、蒸发 evapOut、闸板 gateOut（边界）、漫溢 overtopOut（边界）、
 *      地块间溢流 spill（容量以上，定向）与侧向连通 seep（水面差驱动，双向）。
 *  - 内部通量（spill/seep）只在地块间转移，全局水量账：
 *      V_end = V_start + rainIn - evapOut - gateOut - overtopOut
 *  - 洪水系统交出“连续受淹天数”，栖地系统只依据该时段做状态切换：
 *      good → stress（连续超阈）→ switched（连续超阈天数 >= tolDays）
 *      退水后 → recovering（累计 regrowDays 个适宜日）→ good（记录 recoveredDay）
 *  - 季节边界由栖地系统按根系是否存活提交 storageFactor，水量系统据此算下季有效容量；
 *    默认 capacityFeedback=false，保持历史标定不变，可在场景 vegetationDynamics 中开启。
 *
 * 兼容层：本文件保留 1.0.0 的对外接口（run/advanceDay/summarize/takeSnapshot/profilePoints 等），
 * 因此旧测试、旧黄金参照与旧季节存档可原样继续使用。
 */
(function (global, factory) {
  const api = factory(
    typeof require === 'function' ? require('./wetland-hydrology.js') : (global && global.WetlandHydrology),
    typeof require === 'function' ? require('./wetland-flood.js') : (global && global.WetlandFlood),
    typeof require === 'function' ? require('./wetland-habitat.js') : (global && global.WetlandHabitat)
  );
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (global) global.WetlandCore = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function (Hydrology, Flood, Habitat) {
  'use strict';

  if (!Hydrology || !Flood || !Habitat) {
    throw new Error('WetlandCore: 缺少拆分模块（需先装载 wetland-hydrology / wetland-flood / wetland-habitat）');
  }

  const VERSION = '1.1.0';
  const EPS = Hydrology.EPS;

  const findCell = Hydrology.findCell;
  const capVolume = Hydrology.capVolume;

  function deepClone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  const totalVolume = Hydrology.totalVolume;
  const seasonDaysOf = Hydrology.seasonDaysOf;
  const horizonDaysOf = Hydrology.horizonDaysOf;
  const seasonLabel = Hydrology.seasonLabel;
  const planOf = Hydrology.planOf;
  const rainMmAt = Hydrology.rainMmAt;
  const rainMmAtCell = Hydrology.rainMmAtCell;
  const evapMmAt = Hydrology.evapMmAt;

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
    const flood = {};
    const storageFactors = {};
    for (const c of sc.cells) {
      V[c.id] = 0;
      veg[c.id] = Habitat.createVegState();
      flood[c.id] = Flood.emptyTrack();
      storageFactors[c.id] = 1;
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
      flood,
      storageFactors,
      seasonStorageLog: [],
      archiveDay: null,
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

  function pushEvent(state, type, payload) {
    const evt = Object.assign({ day: state.day, type }, payload);
    state.events.push(evt);
    return evt;
  }

  /** 季节快照：与洪水系统联合求解当季连续受淹时段，并附下季蓄水修订 */
  function takeSnapshot(state, sc) {
    const seasonDays = seasonDaysOf(sc);
    const seasonNo = state.day / seasonDays;
    const startDay = (seasonNo - 1) * seasonDays;
    const slice = state.daily.filter((r) => r.day >= startDay && r.day < state.day);
    const eventsInSeason = state.events.filter((e) => e.day >= startDay && e.day < state.day);
    const floodSeason = Flood.seasonFlood(state, sc, seasonNo, seasonDays);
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
      const fl = floodSeason[c.id];
      return {
        id: c.id,
        name: c.name,
        zone: c.zone,
        zoneLabel: c.zoneLabel,
        x: c.x,
        bed: c.bed,
        area: c.area,
        capDepth: c.capDepth,
        effectiveCapDepth: c.capDepth * Hydrology.storageFactorOf(state, c.id),
        storageFactor: Hydrology.storageFactorOf(state, c.id),
        depth: state.V[c.id] / c.area,
        volume: state.V[c.id],
        surface: c.bed + state.V[c.id] / c.area,
        rim: c.bed + c.capDepth * Hydrology.storageFactorOf(state, c.id),
        tolDepth: tol,
        tolSurface: c.bed + tol,
        peakDepth: Number.isFinite(peak.depth) ? peak.depth : 0,
        peakDay: peak.day,
        overDays,
        floodDays: fl.days,
        floodLongestSegment: fl.longestSegment,
        floodSegments: fl.segments,
        continuousSoakDays: fl.continuousDays,
        vegState: v.state,
        floodDaysTrack: v.floodDays,
        switchedDay: v.switchedDay,
        recoveredDay: v.recoveredDay,
        firstOverDay: v.firstOverDay,
        recedeDay: v.recedeDay,
        rootSurvival: Habitat.rootSurvivalOf(v)
      };
    });
    return {
      season: seasonNo,
      label: seasonLabel(sc, seasonNo),
      startDay,
      endDay: state.day - 1,
      day: state.day,
      cells,
      flood: floodSeason,
      events: eventsInSeason.map((e) => Object.assign({}, e))
    };
  }

  /**
   * 推进一天（核心入口，UI 单步/播放与测试共用）。
   * opts: { rainMm, evapMm, gateOpening, mode, substeps }
   */
  function advanceDay(state, sc, opts) {
    // 1) 水量推进（纯水力）
    const rec = Hydrology.advanceWater(state, sc, opts);
    // 2) 洪水计时（只读水深，交出连续受淹时段）
    Flood.updateFloodTrack(state, sc, rec);
    // 3) 栖地响应（消费受淹时段，推进植被状态机）
    Habitat.updateHabitat(state, sc, rec);

    state.daily.push(rec);
    state.day += 1;

    const seasonDays = seasonDaysOf(sc);
    if (state.day % seasonDays === 0) {
      const snap = takeSnapshot(state, sc);
      state.snapshots.push(snap);
      // 同一季节修订提交：按根系存活重算下季蓄水，水量层下一日起读取
      const committed = Habitat.commitSeasonStorage(state, sc);
      snap.nextStorage = committed;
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
        finalDepth: state.V[c.id] / c.area,
        rootSurvival: Habitat.rootSurvivalOf(v),
        storageFactor: Hydrology.storageFactorOf(state, c.id)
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
      switchEvents: state.events.filter((e) => e.type === 'veg-switch'),
      seasonStorageLog: state.seasonStorageLog || []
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
        effectiveCapDepth: stateOrDepths && stateOrDepths.V ? c.capDepth * Hydrology.storageFactorOf(stateOrDepths, c.id) : c.capDepth,
        rim: c.bed + c.capDepth * (stateOrDepths && stateOrDepths.V ? Hydrology.storageFactorOf(stateOrDepths, c.id) : 1),
        tolDepth: c.vegetation.tolDepth,
        tolSurface: c.bed + c.vegetation.tolDepth,
        vegLabel: c.vegetation.label,
        rootSurvival: c.rootSurvival || undefined
      };
    });
  }

  /* ---------------- 旧季节存档：序列化 / 还原 ---------------------------- */

  /** 写出可持久化的季节存档（V、植被计时、洪水计时、蓄水系数） */
  function createArchive(state, sc, extra) {
    const veg = {};
    const flood = {};
    for (const c of sc.cells) {
      veg[c.id] = Object.assign({}, state.veg[c.id]);
      flood[c.id] = Object.assign({}, Flood.floodViewAt(state, sc)[c.id]);
    }
    return Object.assign({
      schema: 'wetland-archive/v1',
      scenarioId: sc.id,
      day: state.day,
      gateOpening: state.gateOpening,
      V: Object.assign({}, state.V),
      veg,
      flood,
      storageFactors: Object.assign({}, state.storageFactors || {}),
      ledger: Object.assign({}, state.ledger)
    }, extra || {});
  }

  /**
   * 从旧季节存档继续仿真：保留“尚未成熟”的连续受淹计时（多出的短涨水不会抹掉）。
   * opts: { mode, gateLog }（可选）；返回新 state，可直接继续 advanceDay。
   */
  function loadArchive(sc, archive, opts) {
    opts = opts || {};
    const state = createInitialState(sc);
    if (!archive) return state;
    const day = Number(archive.day) || 0;
    state.day = day;
    state.archiveDay = day;
    if (archive.gateOpening != null) state.gateOpening = Number(archive.gateOpening);
    if (opts.mode) state.solverMode = opts.mode;
    for (const c of sc.cells) {
      if (archive.V && archive.V[c.id] != null) state.V[c.id] = Number(archive.V[c.id]);
      if (archive.storageFactors && archive.storageFactors[c.id] != null) {
        state.storageFactors[c.id] = Number(archive.storageFactors[c.id]);
      }
    }
    // 先恢复植被计时，再用洪水存档补齐连续受淹段（不覆盖已浸泡天数）
    Habitat.rehydrateHabitat(state, sc, archive);
    Flood.rehydrateFlood(state, sc, archive.flood || archive.veg, day);
    if (archive.ledger) Object.assign(state.ledger, archive.ledger);
    return state;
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
    rainMmAtCell,
    evapMmAt,
    applyPath,
    oneInputPair,
    createInitialState,
    advanceDay,
    run,
    summarize,
    takeSnapshot,
    profilePoints,
    createArchive,
    loadArchive,
    // 拆分后的子模块也一并暴露，便于按层调用与逐层断言
    modules: { Hydrology, Flood, Habitat }
  };
});
