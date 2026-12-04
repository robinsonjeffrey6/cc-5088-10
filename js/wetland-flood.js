/*!
 * WetlandFlood — 洪水系统：只判定“各地块连续受淹的时段”
 *
 * 输入是水量系统产出的逐日水深，输出是每个地块的连续受淹计时：
 *  - 受淹 = 地块水深高于该地块植被的耐淹水深 tolDepth（与旧模型同一判据，等深）；
 *  - 同一段连续受淹跨日累计，一旦退到阈值以下即结段；
 *  - 连续计时的草稿保存在 state.flood 中，可跨季节保留，也可由旧季节存档回填。
 * 本模块不改变水量、不做植被状态切换；植被是否“成熟/切换”由 js/wetland-habitat.js 决定，
 * 季节快照里的淹水时长由本模块与逐日剖面共同核对（联合求解，杜绝两套计时漂移）。
 */
(function (global, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (global) global.WetlandFlood = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this), function () {
  'use strict';

  const EPS = 1e-10;

  function tolDepthOf(cell) {
    return Number(cell.vegetation && cell.vegetation.tolDepth != null ? cell.vegetation.tolDepth : Infinity);
  }

  function isOver(cell, depth) {
    return depth > tolDepthOf(cell) + EPS;
  }

  function emptyTrack() {
    return {
      submerged: false,
      continuousDays: 0,
      startedDay: null,
      episodes: [], // 已结段：{ startDay, endDay, days }
      soaks: [], // 学习段浸泡画线：[{ startDay, endDay }]（跨季保留，不计入连续天数）
      openEpisode: null, // 进行中：{ startDay, endDay, days }
      totalFloodDays: 0
    };
  }

  function ensureTrack(state, cellId) {
    if (!state.flood) state.flood = {};
    if (!state.flood[cellId]) state.flood[cellId] = emptyTrack();
    return state.flood[cellId];
  }

  /**
   * 用当天的水深推进洪水计时，返回 rec.flood：
   *   over, soakDays（当天结束时的连续受淹天数；退水当天为 0）,
   *   endedSoakDays（刚结束那一段的长度，仅退水当天有值）,
   *   startedDay, justStarted, justEnded
   */
  function updateFloodTrack(state, sc, rec) {
    rec.flood = rec.flood || {};
    for (const c of sc.cells) {
      const f = ensureTrack(state, c.id);
      const over = isOver(c, rec.depths[c.id]);
      const justEnded = !over && f.submerged;
      const endedSoakDays = justEnded ? f.continuousDays : null;

      if (over) {
        f.submerged = true;
        f.continuousDays += 1;
        f.totalFloodDays += 1;
        if (f.startedDay == null) f.startedDay = state.day;
        if (!f.openEpisode) f.openEpisode = { startDay: state.day, endDay: state.day, days: 0 };
        f.openEpisode.endDay = state.day;
        f.openEpisode.days = f.continuousDays;
      } else if (justEnded) {
        if (f.openEpisode) {
          f.openEpisode.days = f.continuousDays;
          f.openEpisode.endDay = state.day - 1;
          f.soaks.push({ startDay: f.openEpisode.startDay, endDay: f.openEpisode.endDay });
          f.openEpisode = null;
        }
        f.submerged = false;
        f.continuousDays = 0;
        f.startedDay = null;
      }

      rec.flood[c.id] = {
        over,
        soakDays: over ? f.continuousDays : 0,
        endedSoakDays,
        startedDay: over ? f.startedDay : null,
        justStarted: over && f.continuousDays === 1,
        justEnded
      };
    }
    return rec.flood;
  }

  /** 取某季窗口内各地块的连续受淹时段（联合求解用；与逐日剖面独立核对） */
  function seasonFlood(state, sc, seasonNo, seasonDays) {
    const span = seasonDays || (sc.time && sc.time.seasonDays) || 30;
    const start = (seasonNo - 1) * span;
    const end = seasonNo * span; // 半开区间 [start, end)
    const out = {};
    for (const c of sc.cells) {
      const f = state.flood && state.flood[c.id] ? state.flood[c.id] : emptyTrack();
      const closed = f.episodes.concat(f.soaks.map((s) => ({ startDay: s.startDay, endDay: s.endDay, days: s.endDay - s.startDay + 1 })));
      const all = closed.concat(f.openEpisode ? [f.openEpisode] : []);
      const segments = [];
      for (const ep of all) {
        const s = Math.max(ep.startDay, start);
        const e = Math.min(ep.endDay, end - 1);
        if (e >= s) segments.push({ startDay: s, endDay: e, days: e - s + 1 });
      }
      const days = segments.reduce((n, s) => n + s.days, 0);
      const longest = segments.reduce((n, s) => Math.max(n, s.days), 0);
      out[c.id] = {
        segments,
        days,
        longestSegment: longest,
        continuousDaysAtEnd: clampRunAt(f, end - 1),
        openAtSeasonEnd: f.submerged && f.continuousDays > 0,
        continuousDays: f.submerged ? f.continuousDays : 0
      };
    }
    return out;
  }

  /** 某日结束时的连续受淹天数（用于提取季末仍在进行的浸泡计时） */
  function clampRunAt(f, day) {
    if (f.openEpisode && f.openEpisode.endDay === day) return f.openEpisode.days;
    return 0;
  }

  /** 在某日结束时写入存档快照用的洪水视图（含跨季连续计时与浸泡画线） */
  function floodViewAt(state, sc, day) {
    const out = {};
    for (const c of sc.cells) {
      const f = state.flood && state.flood[c.id] ? state.flood[c.id] : emptyTrack();
      const ongoing = f.submerged && f.openEpisode && f.openEpisode.endDay === day;
      out[c.id] = {
        submerged: !!f.submerged,
        continuousDays: f.submerged ? f.continuousDays : 0,
        startedDay: f.submerged ? f.openEpisode.startDay : null,
        totalFloodDays: f.totalFloodDays,
        soakIntervals: f.soaks.slice()
      };
    }
    return out;
  }

  /**
   * 由旧季节存档恢复“尚未成熟”的浸泡计时。
   * archived 可以是旧版 state.veg（每块带 state/floodDays/firstOverDay），
   * 或本模块写出的存档 { continuousDays, submerged, startedDay }。
   * 载入后同一段受淹继续累计，短涨水再退潮不会把已浸泡的天数抹掉。
   */
  function rehydrateFlood(state, sc, archived, archivedDay) {
    if (!archived) return;
    const day0 = Number.isFinite(archivedDay) ? archivedDay : (state.day || 0);
    for (const c of sc.cells) {
      const src = archived[c.id] || (archived.veg && archived.veg[c.id]);
      if (!src) continue;
      const f = ensureTrack(state, c.id);
      const submerged = src.submerged != null
        ? !!src.submerged
        : (src.state === 'stress' || src.state === 'switched');
      const days = Number(src.continuousDays != null ? src.continuousDays : src.floodDays) || 0;
      if (submerged && days > 0) {
        const startedDay = Number.isFinite(src.startedDay) ? src.startedDay : day0 - days + 1;
        f.submerged = true;
        f.continuousDays = days;
        f.startedDay = startedDay;
        f.totalFloodDays = Math.max(f.totalFloodDays, Number(src.totalFloodDays) || days);
        f.openEpisode = { startDay: startedDay, endDay: day0, days };
      }
      if (Array.isArray(src.soakIntervals)) {
        for (const iv of src.soakIntervals) {
          if (!f.soaks.some((s) => s.startDay === iv.startDay && s.endDay === iv.endDay)) {
            f.soaks.push({ startDay: iv.startDay, endDay: iv.endDay });
          }
        }
      }
    }
  }

  /** 浸泡画线：学习段里实际受淹的区间（跨季保留） */
  function soakIntervals(state, sc, cellId) {
    const f = state.flood && state.flood[cellId];
    if (!f) return [];
    return f.soaks.slice();
  }

  return {
    EPS,
    tolDepthOf,
    isOver,
    emptyTrack,
    updateFloodTrack,
    seasonFlood,
    floodViewAt,
    soakIntervals,
    rehydrateFlood
  };
});
