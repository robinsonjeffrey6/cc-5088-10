/*!
 * WetlandHabitat — 栖地响应：植被状态机 + 根系存活 + 下季蓄水
 *
 * 只消费洪水系统给出的“连续受淹时段”，自身不读水深、不改水量：
 *  - 受淹连续天数 >= 植被 tolDays → 群落切换（switchedDay），视为原根系失活；
 *  - 退到阈值以下 → 进入恢复计时，累计 regrowDays 个适宜日 → 健康，记 recoveredDay；
 *  - 季节边界提交一次“按根系是否存活”的下季蓄水系数 storageFactor，
 *    水量系统在下一季读取它来算有效蓄洪容量。
 *
 * 栖地响应与水量推进按同一季节修订提交：季节边界先由本模块提交系数，
 * 再进入下一季的水量推进，因此不会出现“半天新容量、半天旧容量”的混用。
 * 旧季节存档恢复时保留 state/floodDays（尚未成熟的植被计时），
 * 短涨水再退潮不会先把既有浸泡天数抹掉。
 */
(function (global, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (global) global.WetlandHabitat = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  const DEFAULT_ROOT_LOSS_FACTOR = 0.82;

  function vegOptions(sc, cell) {
    const dyn = sc.vegetationDynamics || {};
    const cellDyn = (cell && cell.dynamics) || {};
    return {
      rootLossFactor: Number(
        cellDyn.rootLossFactor != null ? cellDyn.rootLossFactor
          : dyn.rootLossFactor != null ? dyn.rootLossFactor
            : DEFAULT_ROOT_LOSS_FACTOR
      ),
      capacityFeedback: !!cellDyn.capacityFeedback
        ? true
        : !!dyn.capacityFeedback
    };
  }

  function createVegState() {
    return {
      state: 'good', // good | stress | switched | recovering
      floodDays: 0,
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

  function pushEvent(state, type, payload) {
    const evt = Object.assign({ day: state.day, type }, payload);
    state.events.push(evt);
    return evt;
  }

  /** 原群落根系是否仍存活（一旦切换即失活；未切换的受胁/恢复期仍按存活） */
  function rootSurvivalOf(veg) {
    return veg && veg.switchedDay != null ? 'lost' : 'alive';
  }

  /** 推进一天栖地响应；rec.flood 必须已由 WetlandFlood.updateFloodTrack 写好 */
  function updateHabitat(state, sc, rec) {
    const flood = rec.flood || {};
    for (const c of sc.cells) {
      const v = state.veg[c.id];
      const veg = c.vegetation || {};
      const tolDepth = Number(veg.tolDepth != null ? veg.tolDepth : Infinity);
      const tolDays = Number(veg.tolDays || Infinity);
      const regrowDays = Number(veg.regrowDays || 7);
      const f = flood[c.id] || { over: false, soakDays: 0, endedSoakDays: null };
      const over = !!f.over;

      if (over) {
        v.maxDepth = Math.max(v.maxDepth, rec.depths[c.id]);
        if (v.firstOverDay === null) {
          v.firstOverDay = state.day;
          v.crossAboveDay = state.day;
          pushEvent(state, 'threshold-cross', {
            cell: c.id, name: c.name, depth: rec.depths[c.id], tolDepth, zone: c.zone
          });
          rec.events.push({ type: 'threshold-cross', cell: c.id, depth: rec.depths[c.id] });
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
            depth: rec.depths[c.id], zone: c.zone, vegetation: veg.label,
            rootSurvival: 'lost'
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

      rec.veg = rec.veg || {};
      rec.veg[c.id] = {
        state: v.state,
        floodDays: v.floodDays,
        dryDays: v.dryDays,
        maxDepth: v.maxDepth,
        switchedDay: v.switchedDay,
        recoveredDay: v.recoveredDay,
        firstOverDay: v.firstOverDay,
        recedeDay: v.recedeDay,
        rootSurvival: rootSurvivalOf(v),
        soakDays: f.soakDays,
        endedSoakDays: f.endedSoakDays
      };
    }
  }

  /**
   * 季节边界提交：按根系存活重算下季蓄水系数。
   * 返回本次提交的逐块 { rootSurvival, factor, switchedDay }，并写入 state.storageFactors。
   */
  function commitSeasonStorage(state, sc) {
    if (!state.storageFactors) state.storageFactors = {};
    if (!state.seasonStorageLog) state.seasonStorageLog = [];
    const seasonNo = state.day / (sc.time && sc.time.seasonDays || 30);
    const entry = { day: state.day, season: seasonNo, cells: {} };
    for (const c of sc.cells) {
      const v = state.veg[c.id];
      const opts = vegOptions(sc, c);
      const survival = rootSurvivalOf(v);
      const factor = survival === 'alive' || !opts.capacityFeedback ? 1 : opts.rootLossFactor;
      state.storageFactors[c.id] = factor;
      entry.cells[c.id] = {
        rootSurvival: survival,
        factor,
        switchedDay: v.switchedDay,
        vegState: v.state
      };
    }
    state.seasonStorageLog.push(entry);
    return entry;
  }

  /** 由旧季节存档恢复植被计时（保留尚未成熟的 floodDays，不重置） */
  function rehydrateHabitat(state, sc, archived) {
    if (!archived) return;
    const src = archived.veg || archived;
    for (const c of sc.cells) {
      const a = src[c.id];
      if (!a) continue;
      const v = state.veg[c.id];
      v.state = a.state || v.state;
      v.floodDays = Number(a.floodDays) || 0;
      v.episodeMaxFlood = Number(a.episodeMaxFlood) || v.episodeMaxFlood;
      v.dryDays = Number(a.dryDays) || 0;
      v.maxDepth = Number(a.maxDepth) || 0;
      v.firstOverDay = a.firstOverDay != null ? a.firstOverDay : v.firstOverDay;
      v.recedeDay = a.recedeDay != null ? a.recedeDay : v.recedeDay;
      v.switchedDay = a.switchedDay != null ? a.switchedDay : v.switchedDay;
      v.recoverStartDay = a.recoverStartDay != null ? a.recoverStartDay : v.recoverStartDay;
      v.recoveredDay = a.recoveredDay != null ? a.recoveredDay : v.recoveredDay;
      v.switchCount = Number(a.switchCount) || v.switchCount;
    }
  }

  return {
    DEFAULT_ROOT_LOSS_FACTOR,
    vegOptions,
    createVegState,
    rootSurvivalOf,
    updateHabitat,
    commitSeasonStorage,
    rehydrateHabitat
  };
});
