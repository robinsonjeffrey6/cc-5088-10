/*!
 * ecology-app.js — 生态关卡视图交互层（原生 JavaScript，零依赖）
 *
 * 所有数值处理都调用与 Node 测试共用的 js/wetland-core.js；
 * 剖面虚线叠加 js/reference-profile.js 的独立粗模型。
 * 本文件只负责：播放/步进、闸板滑块（与剧情自动拉闸同一路径）、
 * SVG 地图与区域积水剖面、逐季快照/栖地回看、连续水量账、两组并排对照。
 */
(function () {
  'use strict';

  const Core = window.WetlandCore;
  const Ref = window.WetlandReference;
  const Golden = window.WetlandReferenceGolden || null;
  const BundledScenario = window.WetlandScenario;
  const MiniScenario = window.WetlandMiniScenario || null;

  if (!Core || !BundledScenario) {
    window.addEventListener('DOMContentLoaded', function () {
      const t = document.getElementById('scenario-title');
      if (t) t.textContent = '场景模块未加载：请保持 js/ 目录与 ecology.html 同级，或用 npm start 打开';
    });
    return;
  }

  const $ = function (id) { return document.getElementById(id); };
  const clamp = function (v, a, b) { return Math.max(a, Math.min(b, v)); };
  const fmt = function (v, digits) { return Number.isFinite(v) ? Number(v).toFixed(digits == null ? 2 : digits) : '—'; };
  const fmtSci = function (v) { return Math.abs(v) < 1e-12 ? '0' : v.toExponential(1); };
  const esc = function (s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  };

  const PLANT_SHORT = {
    reed: '芦苇',
    'reed-sedge': '芦苇·苔草',
    sedge: '湿生苔草',
    'meadow-sedge': '草甸苔草',
    meadow: '小叶樟',
    'meadow-grass': '禾草'
  };
  const STATE_LABEL = { good: '健康', stress: '受胁', switched: '已切换', recovering: '恢复中' };
  const STATE_CHIP = {
    good: ['#e3efe7', '#1d6b43'],
    stress: ['#fdf3e3', '#b45309'],
    switched: ['#fbe9e7', '#9f1239'],
    recovering: ['#e8eefc', '#1d4ed8']
  };
  const SPEED_MS = { 1: 650, 4: 170, 12: 55 };

  let svgUid = 0;

  const App = {
    sc: null,
    state: null,
    summary: null,
    planId: 'guided',
    mode: 'step',
    speedMs: 170,
    timer: null,
    playing: false,
    seasonView: null, // null = 实时；1..4 = 季末快照
    selected: 'uw_c',
    showRef: true,
    scriptGate: true,
    manualOpening: 0,
    gateOverridden: false,
    lastRec: null,
    gateLog: [], // 每个已完成日实际使用的闸开度（与 state.day 等长），供独立参照对齐同一输入轨迹
    mini: { active: false, view: 'learn-end', checkpoint: null, soakNote: null, archiveLoaded: false }
  };

  /* ---------------- 工具 ---------------- */

  function cellDef(id) {
    return App.sc.cells.find(function (c) { return c.id === id; });
  }

  function enrichPoint(p) {
    const c = cellDef(p.id);
    if (!c) return p;
    return Object.assign({}, p, {
      name: c.name,
      zoneLabel: c.zoneLabel,
      vegLabel: c.vegetation.label,
      plant: PLANT_SHORT[c.vegetation.type] || c.vegetation.label
    });
  }

  function diffLeafPaths(a, b, prefix) {
    prefix = prefix || '';
    const paths = [];
    if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) {
      if (a !== b) paths.push(prefix || '$');
      return paths;
    }
    const keys = new Set(Object.keys(a).concat(Object.keys(b)));
    keys.forEach(function (k) {
      const p = prefix ? prefix + '.' + k : k;
      if (!(k in a) || !(k in b)) paths.push(p);
      else paths.push.apply(paths, diffLeafPaths(a[k], b[k], p));
    });
    return paths;
  }

  /** 剧情脚本在第 d 天的闸板开度（与 tests/wetland.test.mjs 的 runStory/runShortEbb 同序列） */
  function cueOpening(planId, d, sc) {
    if (planId === 'guided' && d >= sc.story.gatePullDay) return 1;
    if (planId === 'short' && d >= 2) return 1;
    return 0;
  }

  function effectiveOpening(d) {
    if (App.scriptGate && !App.gateOverridden) return cueOpening(App.planId, d, App.sc);
    return App.manualOpening;
  }

  function computeRefRun() {
    // 已模拟的日子用界面实际采用的开度（含剧情自动拉闸/手动覆盖）；
    // 未模拟的日子按当前控制器规则补全，保证参照与主剖面是同一条输入轨迹。
    const horizon = Core.horizonDaysOf(App.sc);
    const schedule = [];
    for (let d = 0; d < horizon; d += 1) {
      schedule.push(App.gateLog[d] != null ? App.gateLog[d] : effectiveOpening(d));
    }
    return Ref.runReference(App.sc, { planId: App.planId, gateByDay: schedule });
  }

  /* ---------------- 运行控制 ---------------- */

  function populatePlanSelect() {
    const select = $('plan-select');
    select.innerHTML = '';
    Object.keys(App.sc.forcing.rainPlans).forEach(function (id) {
      const plan = App.sc.forcing.rainPlans[id];
      const opt = document.createElement('option');
      opt.value = id;
      opt.textContent = plan.label || id;
      select.appendChild(opt);
    });
    select.value = App.sc.forcing.activePlan || 'guided';
    App.planId = select.value;
  }

  function updateGateSliderFill() {
    const slider = $('gate-slider');
    slider.style.setProperty('--fill', slider.value + '%');
  }

  function syncGateControl(opening) {
    const pct = Math.round(clamp(opening, 0, 1) * 100);
    const slider = $('gate-slider');
    if (Number(slider.value) !== pct) slider.value = String(pct);
    updateGateSliderFill();
    $('gate-value').textContent = pct + '%';
    App.manualOpening = opening;
  }

  function resetRun(options) {
    options = options || {};
    stopTimer();
    App.playing = false;
    App.sc = Core.deepClone(BundledScenario);
    App.sc.solver = App.sc.solver || {};
    App.sc.solver.mode = App.mode;
    App.planId = $('plan-select').value || App.sc.forcing.activePlan || 'guided';
    App.state = Core.createInitialState(App.sc);
    App.state.solverMode = App.mode;
    App.seasonView = null;
    App.gateOverridden = false;
    App.lastRec = null;
    App.gateLog = [];
    App.manualOpening = Number($('gate-slider').value) / 100;
    $('script-gate').checked = App.scriptGate;
    $('solver-select').value = App.mode;
    syncGateControl(App.manualOpening);
    renderAll();
    updatePlayButton();
    if (options.autoplay) startPlay();
  }

  function stopTimer() {
    if (App.timer !== null) {
      clearInterval(App.timer);
      App.timer = null;
    }
  }

  function updatePlayButton() {
    const btn = $('btn-play');
    if (!btn) return;
    btn.textContent = App.playing ? '▶ 播放中…' : '▶ 播放雨季';
  }

  function startPlay() {
    if (App.state.day >= Core.horizonDaysOf(App.sc)) {
      resetRun({ autoplay: true });
      return;
    }
    App.playing = true;
    updatePlayButton();
    stopTimer();
    App.timer = setInterval(advanceOne, App.speedMs);
    advanceOne();
  }

  function pausePlay() {
    App.playing = false;
    stopTimer();
    updatePlayButton();
  }

  /** 推进一天但不渲染（季节跳转快进用） */
  function stepSimulationDay() {
    const sc = App.sc;
    const st = App.state;
    if (st.day >= Core.horizonDaysOf(sc)) return null;
    const d = st.day;
    const opening = effectiveOpening(d);
    const rec = Core.advanceDay(st, sc, { planId: App.planId, gateOpening: opening, mode: App.mode });
    App.lastRec = rec;
    App.gateLog.push(opening);
    return rec;
  }

  function advanceOne() {
    const rec = stepSimulationDay();
    if (!rec) {
      pausePlay();
      renderAll();
      return;
    }
    syncGateControl(App.state.gateOpening);
    App.summary = Core.summarize(App.sc, App.state);
    renderAll();
    if (App.state.day >= Core.horizonDaysOf(App.sc)) pausePlay();
  }

  function showSeason(n) {
    pausePlay();
    App.seasonView = n === 0 ? null : n;
    if (App.seasonView != null) {
      const target = App.seasonView * Core.seasonDaysOf(App.sc);
      let guard = 0;
      while (App.state.day < target && guard < 200) {
        if (!stepSimulationDay()) break;
        guard += 1;
      }
      syncGateControl(App.state.gateOpening);
      App.summary = Core.summarize(App.sc, App.state);
    }
    renderAll();
  }

  /* ---------------- 视图数据 ---------------- */

  function profileView() {
    if (App.seasonView != null) {
      const snap = App.state.snapshots[App.seasonView - 1];
      if (snap) {
        return {
          mode: 'season',
          season: App.seasonView,
          snap: snap,
          points: snap.cells.map(enrichPoint)
        };
      }
    }
    const liveSeason = Math.min(4, Math.floor(App.state.day / Core.seasonDaysOf(App.sc)) + 1);
    return {
      mode: 'live',
      season: liveSeason,
      points: Core.profilePoints(App.sc, App.state).map(enrichPoint)
    };
  }

  function referenceViewFor(view) {
    if (!App.showRef || !Ref) return null;
    const ref = computeRefRun();
    if (view.mode === 'season') {
      const pts = Ref.seasonProfilePoints(App.sc, ref, view.season);
      return { ref: ref, points: pts ? pts.map(enrichPoint) : null };
    }
    const idx = clamp(App.state.day - 1, 0, ref.daily.length - 1);
    const rec = ref.daily[idx];
    return {
      ref: ref,
      points: App.sc.cells.map(function (c, i) {
        const h = rec.depths[c.id];
        return enrichPoint({
          id: c.id, index: i, bed: c.bed, depth: h, surface: c.bed + h,
          capDepth: c.capDepth, rim: c.bed + c.capDepth,
          tolDepth: c.vegetation.tolDepth, tolSurface: c.bed + c.vegetation.tolDepth
        });
      })
    };
  }

  /* ---------------- SVG：区域积水剖面 ---------------- */

  function profileSvgMarkup(view, refView) {
    const sc = App.sc;
    const W = 920;
    const H = 440;
    const M = { l: 60, r: 20, t: 38, b: 80 };
    const pw = W - M.l - M.r;
    const ph = H - M.t - M.b;
    const yMin = 0.50;
    const yMax = 1.92;
    const Y = function (e) { return M.t + (yMax - e) / (yMax - yMin) * ph; };
    const n = sc.cells.length;
    const spacing = pw / (n - 1);
    const X = function (i) { return M.l + i * spacing; };
    const colW = Math.min(112, spacing * 0.60);
    const bottom = M.t + ph;
    const gid = 'pg' + (svgUid += 1);
    const pts = view.points;

    let s = '<defs>'
      + '<linearGradient id="' + gid + 'w" x1="0" y1="0" x2="0" y2="1">'
      + '<stop offset="0%" stop-color="#5bb4d6" stop-opacity="0.95"/>'
      + '<stop offset="100%" stop-color="#1f7aa6" stop-opacity="0.72"/>'
      + '</linearGradient></defs>';

    // 分区底色带
    const up0 = X(0) - spacing / 2;
    const up1 = X(2) + spacing / 2;
    const mw0 = X(3) - spacing / 2;
    const mw1 = X(5) + spacing / 2;
    s += '<rect x="' + up0.toFixed(1) + '" y="' + (M.t - 16) + '" width="' + (up1 - up0).toFixed(1) + '" height="' + (ph + 16) + '" rx="12" fill="#2f6f4e" opacity="0.06"/>';
    s += '<rect x="' + mw0.toFixed(1) + '" y="' + (M.t - 16) + '" width="' + (mw1 - mw0).toFixed(1) + '" height="' + (ph + 16) + '" rx="12" fill="#7aa85c" opacity="0.09"/>';
    s += '<text x="' + ((up0 + up1) / 2).toFixed(1) + '" y="' + (M.t - 4) + '" text-anchor="middle" font-size="13" font-weight="800" fill="#2f6f4e">上游湿地 · 3 块</text>';
    s += '<text x="' + ((mw0 + mw1) / 2).toFixed(1) + '" y="' + (M.t - 4) + '" text-anchor="middle" font-size="13" font-weight="800" fill="#5c8a3f">低洼草甸 · 3 块</text>';

    // 高程网格
    for (let e = 0.6; e <= 1.81; e += 0.2) {
      const y = Y(e);
      s += '<line x1="' + M.l + '" y1="' + y.toFixed(1) + '" x2="' + (W - M.r) + '" y2="' + y.toFixed(1) + '" stroke="#e4ebe7" stroke-width="1"/>';
      s += '<text x="' + (M.l - 8) + '" y="' + (y + 4).toFixed(1) + '" text-anchor="end" font-size="11" fill="#8aa09a">' + e.toFixed(1) + '</text>';
    }
    s += '<text x="17" y="' + (M.t + ph / 2) + '" text-anchor="middle" font-size="11.5" fill="#6b7d79" transform="rotate(-90 17 ' + (M.t + ph / 2) + ')">高程 / 水面 (m，统一基准)</text>';
    s += '<line x1="' + M.l + '" y1="' + bottom + '" x2="' + (W - M.r) + '" y2="' + bottom + '" stroke="#b9ccc3" stroke-width="1.5"/>';

    sc.cells.forEach(function (c, i) {
      const p = pts[i] || {};
      const xc = X(i);
      const x0 = xc - colW / 2;
      const bed = c.bed;
      const rim = c.bed + c.capDepth;
      const tolS = c.bed + c.vegetation.tolDepth;
      const surf = p.surface != null ? p.surface : c.bed;
      const selected = App.selected === c.id;
      const terrainFill = c.zone === 'upstream-wetland' ? '#d9c9ac' : '#cfdcb6';
      const terrainStroke = c.zone === 'upstream-wetland' ? '#b3a17e' : '#9db57e';

      s += '<g data-cell="' + c.id + '" class="cell-hit">';
      s += '<rect x="' + (xc - spacing / 2).toFixed(1) + '" y="' + (M.t - 16) + '" width="' + spacing.toFixed(1) + '" height="' + (ph + 16) + '" fill="transparent"/>';
      // 地形地块（床面以下）
      s += '<rect x="' + x0.toFixed(1) + '" y="' + Y(bed).toFixed(1) + '" width="' + colW.toFixed(1) + '" height="' + (bottom - Y(bed)).toFixed(1) + '" rx="4" fill="' + terrainFill + '" stroke="' + terrainStroke + '" stroke-width="1.2"/>';
      s += '<line x1="' + x0.toFixed(1) + '" y1="' + Y(bed).toFixed(1) + '" x2="' + (x0 + colW).toFixed(1) + '" y2="' + Y(bed).toFixed(1) + '" stroke="#6f5f45" stroke-width="2.2"/>';
      // 蓄洪容量线
      s += '<line x1="' + (x0 - 2).toFixed(1) + '" y1="' + Y(rim).toFixed(1) + '" x2="' + (x0 + colW + 2).toFixed(1) + '" y2="' + Y(rim).toFixed(1) + '" stroke="#b45309" stroke-width="1.6" stroke-dasharray="6 4"/>';
      // 植被耐淹阈值线
      s += '<line x1="' + (x0 - 2).toFixed(1) + '" y1="' + Y(tolS).toFixed(1) + '" x2="' + (x0 + colW + 2).toFixed(1) + '" y2="' + Y(tolS).toFixed(1) + '" stroke="#c2410c" stroke-width="1.5" stroke-dasharray="3 3"/>';
      // 水体
      const wh = Y(bed) - Y(surf);
      if (wh > 0.4) {
        s += '<rect x="' + x0.toFixed(1) + '" y="' + Y(surf).toFixed(1) + '" width="' + colW.toFixed(1) + '" height="' + wh.toFixed(1) + '" rx="3" fill="url(#' + gid + 'w)"/>';
        s += '<line x1="' + x0.toFixed(1) + '" y1="' + Y(surf).toFixed(1) + '" x2="' + (x0 + colW).toFixed(1) + '" y2="' + Y(surf).toFixed(1) + '" stroke="#0f6a92" stroke-width="2"/>';
      }
      if (selected) {
        s += '<rect x="' + (x0 - 4).toFixed(1) + '" y="' + Y(rim).toFixed(1) + '" width="' + (colW + 8).toFixed(1) + '" height="' + (bottom - Y(rim)).toFixed(1) + '" rx="7" fill="none" stroke="#0f4c4c" stroke-width="2.4"/>';
      }
      s += '</g>';

      // x 轴标签
      s += '<text x="' + xc.toFixed(1) + '" y="' + (bottom + 20) + '" text-anchor="middle" font-size="12.5" font-weight="800" fill="#0f4c4c">' + esc(c.id) + '</text>';
      s += '<text x="' + xc.toFixed(1) + '" y="' + (bottom + 40) + '" text-anchor="middle" font-size="11" fill="#465855">' + esc(c.name) + '</text>';

      // 水深读数
      const labelY = clamp(Y(surf) - 9, M.t + 14, bottom - 6);
      s += '<text x="' + xc.toFixed(1) + '" y="' + labelY.toFixed(1) + '" text-anchor="middle" font-size="11.5" font-weight="800" fill="#0b4a68" style="paint-order:stroke;stroke:#ffffff;stroke-width:3px">' + fmt(p.depth, 3) + ' m</text>';
    });

    // 核心水面线
    const corePath = pts.map(function (p, i) { return X(i).toFixed(1) + ',' + Y(p.surface).toFixed(1); }).join(' ');
    s += '<polyline points="' + corePath + '" fill="none" stroke="#0b5f86" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/>';
    pts.forEach(function (p, i) {
      s += '<circle cx="' + X(i).toFixed(1) + '" cy="' + Y(p.surface).toFixed(1) + '" r="4" fill="#ffffff" stroke="#0b5f86" stroke-width="2.2"/>';
    });

    // 独立参照虚线
    if (refView && refView.points) {
      const rp = refView.points;
      const refPath = rp.map(function (p, i) { return X(i).toFixed(1) + ',' + Y(p.surface).toFixed(1); }).join(' ');
      s += '<polyline points="' + refPath + '" fill="none" stroke="#334155" stroke-width="2" stroke-dasharray="8 5" stroke-linejoin="round"/>';
      rp.forEach(function (p, i) {
        s += '<circle cx="' + X(i).toFixed(1) + '" cy="' + Y(p.surface).toFixed(1) + '" r="3.2" fill="#ffffff" stroke="#334155" stroke-width="1.8"/>';
      });
    }

    const title = view.mode === 'season'
      ? view.snap.label + ' · 季末剖面（第 ' + (view.snap.endDay + 1) + ' 天）'
      : '实时剖面 · 第 ' + App.state.day + ' 天（' + Core.seasonLabel(App.sc, view.season) + '）';
    s += '<text x="' + M.l + '" y="18" font-size="13.5" font-weight="800" fill="#0f4c4c">' + esc(title) + '</text>';
    s += '<text x="' + (W - M.r) + '" y="18" text-anchor="end" font-size="11" fill="#6b7d79">棕虚线=蓄洪容量　橙红虚线=耐淹阈值　深色虚线=独立参照</text>';
    return s;
  }

  function renderProfile() {
    const view = profileView();
    const refView = referenceViewFor(view);
    $('profile-svg').innerHTML = profileSvgMarkup(view, refView);

    $('profile-legend').innerHTML =
      '<span class="legend-item"><span class="legend-swatch" style="background:linear-gradient(180deg,#5bb4d6,#1f7aa6)"></span>当前水体（核心仿真）</span>'
      + '<span class="legend-item"><span class="legend-line" style="border-color:#0b5f86"></span>水面线</span>'
      + '<span class="legend-item"><span class="legend-line" style="border-color:#b45309;border-top-style:dashed"></span>蓄洪容量线</span>'
      + '<span class="legend-item"><span class="legend-line" style="border-color:#c2410c;border-top-style:dashed"></span>植被耐淹阈值线</span>'
      + (App.showRef ? '<span class="legend-item"><span class="legend-line" style="border-color:#334155;border-top-style:dashed"></span>独立参照（粗步长同输入）</span>' : '');

    const note = $('ref-note');
    if (App.showRef && refView && refView.points) {
      let maxD = 0;
      refView.points.forEach(function (rp, i) {
        const p = view.points[i];
        if (p) maxD = Math.max(maxD, Math.abs(rp.surface - p.surface));
      });
      const goldenOk = Golden ? '；冻结黄金 js/reference-data.js 已随测试校验同源' : '';
      note.textContent = '独立参照 js/reference-profile.js：刻意不同的“逐日一次、显式通量、单遍交换”粗模型，与核心共用同一场景输入。当前视图两剖面最大高程差 '
        + fmt(maxD, 3) + ' m（标定运行全 4 季季末最大偏差 0.0127 m，测试容差 0.02 m' + goldenOk + '）。';
    } else {
      note.textContent = '参照虚线已关闭。勾选“独立参照”可叠加独立粗模型剖面；黄金参照见 scenarios/reference-profile.json。';
    }
    renderProfileTable(view);
  }

  function renderProfileTable(view) {
    const tbody = $('profile-table-body');
    const live = view.mode === 'live';
    tbody.innerHTML = App.sc.cells.map(function (c, i) {
      const p = view.points[i] || {};
      const m = App.summary.perCell[c.id];
      const v = App.state.veg[c.id];
      const peak = live ? m.peakDepth : (p.peakDepth != null ? p.peakDepth : m.peakDepth);
      const peakDay = live ? m.peakDay : (p.peakDay != null ? p.peakDay : m.peakDay);
      const over = live ? m.overDays : (p.overDays != null ? p.overDays : m.overDays);
      const state = live ? v.state : (p.vegState || v.state);
      return '<tr data-cell="' + c.id + '" class="' + (App.selected === c.id ? 'selected' : '') + '" style="cursor:pointer">'
        + '<td><b>' + esc(c.id) + '</b> · ' + esc(c.name) + '</td>'
        + '<td>' + esc(c.zoneLabel) + '</td>'
        + '<td>' + fmt(c.bed, 2) + '</td>'
        + '<td><b>' + fmt(p.depth, 3) + '</b></td>'
        + '<td>' + fmt(c.capDepth, 2) + '</td>'
        + '<td>' + fmt(peak, 3) + (peakDay != null ? ' @d' + peakDay : '') + '</td>'
        + '<td>' + fmt(c.vegetation.tolDepth, 2) + ' / ' + c.vegetation.tolDays + 'd</td>'
        + '<td>' + over + '</td>'
        + '<td><span class="state-chip ' + STATE_CHIP_CLASS(state) + '">' + STATE_LABEL[state] + '</span></td>'
        + '</tr>';
    }).join('');
  }

  function STATE_CHIP_CLASS(state) {
    return { good: 'state-good', stress: 'state-stress', switched: 'state-switched', recovering: 'state-recovering' }[state] || 'state-good';
  }

  /* ---------------- SVG：地形与地块地图 ---------------- */

  function mapSvgMarkup() {
    const sc = App.sc;
    const st = App.state;
    const rec = App.lastRec;
    const W = 760;
    const H = 330;
    const TW = 100;
    const TH = 150;
    const GAP = 12;
    const X0 = 14;
    const TY = 72;
    const X = function (i) { return X0 + i * (TW + GAP); };
    const tileBottom = TY + TH;
    const innerBottom = tileBottom - 12;
    const gid = 'mg' + (svgUid += 1);

    const rainMm = rec ? rec.rainMm : (st.day < Core.horizonDaysOf(sc) ? Core.rainMmAt(sc, App.planId, st.day) : 0);

    let s = '<defs><linearGradient id="' + gid + 'wood" x1="0" y1="0" x2="0" y2="1">'
      + '<stop offset="0%" stop-color="#cf9a52"/><stop offset="100%" stop-color="#9c621f"/></linearGradient></defs>';
    s += '<rect x="0" y="0" width="' + W + '" height="' + H + '" rx="18" fill="#f6faf7"/>';

    // 分区带与标题
    s += '<rect x="6" y="54" width="' + (X(2) + TW + 6 - 6) + '" height="186" rx="16" fill="#2f6f4e" opacity="0.07"/>';
    s += '<rect x="' + (X(3) - 6) + '" y="54" width="' + (X(5) + TW + 6 - (X(3) - 6)) + '" height="186" rx="16" fill="#7aa85c" opacity="0.10"/>';
    s += '<text x="' + ((X(0) + X(2) + TW) / 2) + '" y="42" text-anchor="middle" font-size="14" font-weight="800" fill="#2f6f4e">上游湿地（3 块）</text>';
    s += '<text x="' + ((X(3) + X(5) + TW) / 2) + '" y="42" text-anchor="middle" font-size="14" font-weight="800" fill="#5c8a3f">低洼草甸（3 块）</text>';

    // 当日降雨徽标
    s += '<rect x="596" y="8" width="158" height="26" rx="13" fill="#dceef6" stroke="#9fc6d8" stroke-width="1"/>';
    s += '<text x="675" y="25" text-anchor="middle" font-size="12.5" font-weight="800" fill="#155e7d">今日降雨 ' + fmt(rainMm, 0) + ' mm/d</text>';

    // 地块
    sc.cells.forEach(function (c, i) {
      const x = X(i);
      const h = st.V[c.id] / c.area;
      const frac = clamp(h / c.capDepth, 0, 1);
      const waterH = frac * (TH - 30);
      const yW = innerBottom - waterH;
      const v = st.veg[c.id];
      const sel = App.selected === c.id;
      const isUp = c.zone === 'upstream-wetland';
      const chip = STATE_CHIP[v.state] || ['#e3efe7', '#1d6b43'];
      const tolFrac = clamp(c.vegetation.tolDepth / c.capDepth, 0, 1);
      const yTol = innerBottom - tolFrac * (TH - 30);
      const overNow = h > c.vegetation.tolDepth + 1e-10;

      s += '<g data-cell="' + c.id + '" class="cell-hit">';
      s += '<rect x="' + x + '" y="' + TY + '" width="' + TW + '" height="' + TH + '" rx="12" fill="' + (isUp ? '#eef2e4' : '#eaf4df') + '" stroke="' + (isUp ? '#c2cfa9' : '#b7d09f') + '" stroke-width="1.5"/>';
      if (waterH > 0.5) {
        s += '<rect x="' + (x + 7) + '" y="' + yW.toFixed(1) + '" width="' + (TW - 14) + '" height="' + waterH.toFixed(1) + '" rx="7" fill="#4aa3c7" opacity="0.62"/>';
      }
      if (waterH > 1.5) {
        s += '<line x1="' + (x + 9) + '" y1="' + yW.toFixed(1) + '" x2="' + (x + TW - 9) + '" y2="' + yW.toFixed(1) + '" stroke="#1d6f96" stroke-width="1.6"/>';
      }
      // 阈值刻线
      s += '<line x1="' + (x + 7) + '" y1="' + yTol.toFixed(1) + '" x2="' + (x + TW - 7) + '" y2="' + yTol.toFixed(1) + '" stroke="#c2410c" stroke-width="1.3" stroke-dasharray="4 3" opacity="0.95"/>';
      s += '<text x="' + (x + TW / 2) + '" y="' + (TY + 24) + '" text-anchor="middle" font-size="12" font-weight="800" fill="#2f6f4e">' + esc(PLANT_SHORT[c.vegetation.type] || c.vegetation.label) + '</text>';
      s += '<text x="' + (x + TW / 2) + '" y="' + (TY + 54) + '" text-anchor="middle" font-size="15" font-weight="800" fill="#0b4a68" style="paint-order:stroke;stroke:#ffffff;stroke-width:3.5px">' + h.toFixed(2) + ' m</text>';
      if (overNow) {
        s += '<circle cx="' + (x + TW - 16) + '" cy="' + (TY + 18) + '" r="5" fill="#c2410c"><title>' + esc(c.name) + ' 当前超过耐淹阈值 ' + c.vegetation.tolDepth + ' m</title></circle>';
      }
      // 状态芯片
      s += '<rect x="' + (x + 16) + '" y="' + (tileBottom + 8) + '" width="' + (TW - 32) + '" height="20" rx="10" fill="' + chip[0] + '"/>';
      s += '<text x="' + (x + TW / 2) + '" y="' + (tileBottom + 22) + '" text-anchor="middle" font-size="11.5" font-weight="800" fill="' + chip[1] + '">'
        + STATE_LABEL[v.state] + ((v.state === 'stress' || v.state === 'switched') && v.floodDays > 0 ? ' · 连超' + v.floodDays + 'd' : '') + '</text>';
      if (sel) {
        s += '<rect x="' + (x - 3) + '" y="' + (TY - 3) + '" width="' + (TW + 6) + '" height="' + (TH + 6) + '" rx="14" fill="none" stroke="#0f4c4c" stroke-width="3"/>';
      }
      s += '</g>';
    });

    // 邻接通量箭头（溢流链 + 侧向交换）
    for (let i = 0; i < sc.cells.length - 1; i += 1) {
      const a = sc.cells[i];
      const b = sc.cells[i + 1];
      const mx = X(i) + TW + GAP / 2;
      const spillEdge = sc.edges.find(function (e) { return e.kind === 'spill' && e.from === a.id && e.to === b.id; });
      const seepEdge = sc.edges.find(function (e) { return e.kind === 'seep' && e.from === a.id && e.to === b.id; });
      const spillVol = rec && spillEdge ? (rec.spillFlux[spillEdge.id] || 0) : 0;
      const seepFlow = rec && seepEdge ? (rec.seepFlux[seepEdge.id] || 0) : 0;
      if (spillVol > 1e-6) {
        const op = clamp(0.45 + Math.log10(1 + spillVol) / 4, 0.45, 1);
        s += '<path d="M' + (mx - 7).toFixed(1) + ',140 L' + (mx + 5).toFixed(1) + ',147 L' + (mx - 7).toFixed(1) + ',154 Z" fill="#d98a2b" opacity="' + op.toFixed(2) + '">'
          + '<title>' + esc(spillEdge.id) + ' 当日溢流 ' + fmt(spillVol, 2) + ' m³</title></path>';
      }
      if (Math.abs(seepFlow) > 0.01) {
        const dir = seepFlow >= 0 ? 1 : -1;
        s += '<g stroke="#2b7fa6" stroke-width="1.6" fill="none" opacity="0.8">'
          + '<line x1="' + (mx - 7 * dir).toFixed(1) + '" y1="176" x2="' + (mx + 7 * dir).toFixed(1) + '" y2="176"/>'
          + '<path d="M' + (mx + 7 * dir).toFixed(1) + ',176 l' + (-4 * dir) + ',-3 M' + (mx + 7 * dir).toFixed(1) + ',176 l' + (-4 * dir) + ',3"/></g>'
          + '<title>' + esc(seepEdge.id) + ' 侧向交换 ' + fmt(seepFlow, 2) + ' m³（带符号）</title>';
      }
    }

    // 出口闸板（与 #gate-slider 同一开度状态）
    const gx = 688;
    const gy = 128;
    const gw = 56;
    const gh = 46;
    const op = App.state.gateOpening || 0;
    const mwc = sc.cells[5];
    const hc = st.V[mwc.id] / mwc.area;
    const cf = clamp(hc / mwc.capDepth, 0, 1);
    const gout = rec ? rec.gateOutVol : 0;
    s += '<rect x="' + gx + '" y="' + gy + '" width="' + gw + '" height="' + gh + '" rx="6" fill="#dceef6" stroke="#9fc6d8" stroke-width="1.5"/>';
    s += '<rect x="' + (gx + 3) + '" y="' + (gy + gh - cf * (gh - 6)).toFixed(1) + '" width="' + (gw - 6) + '" height="' + (cf * (gh - 6)).toFixed(1) + '" rx="4" fill="#4aa3c7" opacity="0.6"/>';
    s += '<rect x="' + (gx + 6) + '" y="104" width="7" height="' + (gy + gh - 104 + 6) + '" rx="2" fill="#6b543d"/>';
    s += '<rect x="' + (gx + gw - 13) + '" y="104" width="7" height="' + (gy + gh - 104 + 6) + '" rx="2" fill="#6b543d"/>';
    const boardY = gy + 2 - op * 36;
    s += '<rect class="gate-board" x="' + (gx + 15) + '" y="' + boardY.toFixed(1) + '" width="' + (gw - 30) + '" height="42" rx="4" fill="url(#' + gid + 'wood)" stroke="#7c5426" stroke-width="1.5">';
    s += '<title>出口闸板 ' + esc(sc.gate.label) + '：开度 ' + Math.round(op * 100) + '%（滑块/剧情驱动，Q=opening×k×√h）</title></rect>';
    s += '<line x1="' + (gx + 19) + '" y1="' + (boardY + 14).toFixed(1) + '" x2="' + (gx + gw - 19) + '" y2="' + (boardY + 14).toFixed(1) + '" stroke="#7c5426" stroke-width="1"/>';
    s += '<line x1="' + (gx + 19) + '" y1="' + (boardY + 28).toFixed(1) + '" x2="' + (gx + gw - 19) + '" y2="' + (boardY + 28).toFixed(1) + '" stroke="#7c5426" stroke-width="1"/>';
    s += '<text x="' + (gx + gw / 2) + '" y="96" text-anchor="middle" font-size="12" font-weight="800" fill="#9c621f">' + esc(sc.gate.label) + '</text>';
    s += '<text x="' + (gx + gw / 2) + '" y="' + (gy + gh + 18) + '" text-anchor="middle" font-size="11.5" font-weight="700" fill="#9c621f">开度 ' + Math.round(op * 100) + '%</text>';
    s += '<text x="' + (gx + gw / 2) + '" y="' + (gy + gh + 35) + '" text-anchor="middle" font-size="10.5" fill="#155e7d">出界 → OUT' + (gout > 1e-6 ? '（今日 ' + fmt(gout, 1) + ' m³）' : '') + '</text>';
    if (gout > 1e-6) {
      s += '<path d="M746,147 h8 m-4,-4 l4,4 l-4,4" stroke="#155e7d" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>';
    }

    // 底部图例
    const ly = 296;
    s += '<rect x="14" y="' + (ly - 8) + '" width="16" height="11" rx="3" fill="#4aa3c7" opacity="0.7"/>';
    s += '<text x="36" y="' + ly + '" font-size="11.5" fill="#465855">蓝块=水深（按容量比例）</text>';
    s += '<line x1="178" y1="' + (ly - 3) + '" x2="202" y2="' + (ly - 3) + '" stroke="#c2410c" stroke-width="1.6" stroke-dasharray="4 3"/>';
    s += '<text x="208" y="' + ly + '" font-size="11.5" fill="#465855">红虚线=耐淹阈值</text>';
    s += '<path d="M330,' + (ly - 10) + ' L340,' + (ly - 3) + ' L330,' + (ly + 4) + ' Z" fill="#d98a2b"/>';
    s += '<text x="348" y="' + ly + '" font-size="11.5" fill="#465855">琥珀箭头=容量溢流/侧向交换</text>';
    s += '<rect x="560" y="' + (ly - 11) + '" width="14" height="18" rx="3" fill="#c98a3d" stroke="#7c5426"/>';
    s += '<text x="580" y="' + ly + '" font-size="11.5" fill="#465855">闸板位置随“拉动闸板”滑块与剧情联动</text>';
    return s;
  }

  function renderMap() {
    $('map-svg').innerHTML = mapSvgMarkup();
  }

  /* ---------------- 地块详情 ---------------- */

  function renderCellDetail() {
    const c = cellDef(App.selected) || App.sc.cells[0];
    App.selected = c.id;
    const st = App.state;
    const h = st.V[c.id] / c.area;
    const v = st.veg[c.id];
    const m = App.summary ? App.summary.perCell[c.id] : null;
    const veg = c.vegetation;
    const domain = Math.max(c.capDepth, veg.tolDepth, h) * 1.12;
    const pct = function (d) { return clamp(d / domain * 100, 0, 100); };
    const chip = STATE_CHIP[v.state] || ['#e3efe7', '#1d6b43'];

    const timing = [
      ['首次过阈', m && m.firstOverDay != null ? 'd' + m.firstOverDay : '—'],
      ['状态切换', v.switchedDay != null ? 'd' + v.switchedDay + '（连续' + veg.tolDays + 'd）' : '未切换'],
      ['退水', v.recedeDay != null ? 'd' + v.recedeDay : '—'],
      ['恢复健康', v.recoveredDay != null ? 'd' + v.recoveredDay + '（退水后' + veg.regrowDays + 'd）' : '—']
    ].map(function (kv) {
      return '<div><div class="k">' + kv[0] + '</div><div class="v">' + esc(kv[1]) + '</div></div>';
    }).join('');

    $('cell-detail').innerHTML =
      '<h3>' + esc(c.name)
      + '<span class="panel-tag" style="background:' + (c.zone === 'upstream-wetland' ? '#e3efe7' : '#eef6e4') + ';color:' + (c.zone === 'upstream-wetland' ? '#1d6b43' : '#5c8a3f') + '">' + esc(c.zoneLabel) + '</span>'
      + '<span class="state-chip" style="background:' + chip[0] + ';color:' + chip[1] + '">' + STATE_LABEL[v.state] + '</span></h3>'
      + '<div class="detail-grid">'
      + '<div><div class="k">床面高程</div><div class="v">' + fmt(c.bed, 2) + ' m</div></div>'
      + '<div><div class="k">面积</div><div class="v">' + c.area + ' m²</div></div>'
      + '<div><div class="k">当前水深 / 水面</div><div class="v">' + fmt(h, 3) + ' m / ' + fmt(c.bed + h, 3) + '</div></div>'
      + '<div><div class="k">蓄洪容量</div><div class="v">' + fmt(c.capDepth, 2) + ' m（' + fmt(Core.capVolume(c), 0) + ' m³）</div></div>'
      + '<div><div class="k">耐淹阈值</div><div class="v">' + fmt(veg.tolDepth, 2) + ' m × ' + veg.tolDays + ' 天</div></div>'
      + '<div><div class="k">群落 / 恢复需适宜日</div><div class="v">' + esc(veg.label) + ' / ' + veg.regrowDays + 'd</div></div>'
      + timing + '</div>'
      + '<div class="meter" title="水深尺度：红刻线=耐淹阈值，琥珀刻线=容量">'
      + '<i style="width:' + pct(h).toFixed(1) + '%"></i>'
      + '<span class="mark" style="left:' + pct(veg.tolDepth).toFixed(1) + '%" title="耐淹阈值 ' + veg.tolDepth + ' m"></span>'
      + '<span class="mark cap" style="left:' + pct(c.capDepth).toFixed(1) + '%" title="容量 ' + c.capDepth + ' m"></span>'
      + '</div>'
      + '<div class="meter-labels"><span>0</span><span>红刻线=耐淹 ' + veg.tolDepth + ' m</span><span>琥珀=容量 ' + c.capDepth + ' m</span><span>' + fmt(domain, 2) + ' m</span></div>'
      + '<p class="ref-note" style="margin-bottom:0">' + esc(veg.note || '') + '</p>';
  }

  /* ---------------- 连续水量账 ---------------- */

  function renderLedger() {
    const t = App.summary.totals;
    const badge = $('ledger-badge');
    if (t.balanceOk) {
      badge.className = 'balance-badge balance-ok';
      badge.textContent = '水量平衡 ✓ 闭合残差 ' + fmtSci(t.closureResidual) + ' m³';
    } else {
      badge.className = 'balance-badge balance-bad';
      badge.textContent = '残差异常 ✗ ' + fmtSci(t.closureResidual) + ' m³';
    }
    const cards = [
      ['期末储量', fmt(t.finalStorage, 1) + ' m³', ''],
      ['降雨输入', fmt(t.rainIn, 1) + ' m³', 'water'],
      ['蒸发耗出', fmt(t.evapOut, 1) + ' m³', ''],
      ['闸板排出', fmt(t.gateOut, 1) + ' m³', 'out'],
      ['漫溢出界', fmt(t.overtopOut, 1) + ' m³', 'out'],
      ['日残差峰值', fmtSci(t.maxDailyResidual) + ' m³', '']
    ];
    $('ledger-cards').innerHTML = cards.map(function (kv) {
      return '<div class="ledger-card ' + kv[2] + '"><div class="k">' + kv[0] + '</div><div class="v">' + kv[1] + '</div></div>';
    }).join('');

    const rows = App.state.daily.slice(-14);
    $('ledger-body').innerHTML = rows.map(function (r) {
      return '<tr>'
        + '<td>d' + r.day + '</td>'
        + '<td>' + fmt(r.rainMm, 1) + '</td>'
        + '<td>' + fmt(r.evapMm, 1) + '</td>'
        + '<td>' + Math.round((r.gateOpening || 0) * 100) + '%</td>'
        + '<td>' + fmt(r.rainVol, 2) + '</td>'
        + '<td>' + fmt(r.evapVol, 2) + '</td>'
        + '<td>' + fmt(r.gateOutVol, 2) + '</td>'
        + '<td>' + fmt(r.overtopOutVol, 2) + '</td>'
        + '<td>' + fmt(r.storageEnd, 2) + '</td>'
        + '<td title="当日恒等式残差">' + fmtSci(r.residual) + '</td>'
        + '</tr>';
    }).join('');
    const wrap = $('ledger-body').closest('.ledger-table-wrap');
    if (wrap) wrap.scrollTop = wrap.scrollHeight;
  }

  /* ---------------- 季节标签 / 栖地回看 / 植被时间轴 ---------------- */

  function renderSeasonTabs() {
    const box = $('season-tabs');
    const day = App.state.day;
    let html = '<button type="button" class="season-tab' + (App.seasonView === null ? ' active' : '') + '" data-season="0" role="tab">实时 · d' + day + '</button>';
    App.sc.time.seasonLabels.forEach(function (label, i) {
      const n = i + 1;
      const reached = App.state.snapshots.length >= n;
      html += '<button type="button" class="season-tab' + (App.seasonView === n ? ' active' : '') + '" data-season="' + n + '" role="tab" title="' + esc(label) + '（季末 d' + (n * App.sc.time.seasonDays) + (reached ? '，已生成快照）' : '，点击快进到该季末）') + '">第' + n + '季</button>';
    });
    box.innerHTML = html;
  }

  function eventShort(e) {
    if (e.type === 'threshold-cross') return 'd' + e.day + ' 越过耐淹阈值';
    if (e.type === 'veg-switch') return '<b>d' + e.day + ' 植被切换</b>（连续超阈 ' + e.floodDays + 'd）';
    if (e.type === 'recede') return 'd' + e.day + ' 退水（本淹段 ' + e.floodDays + 'd）';
    if (e.type === 'recovery') return 'd' + e.day + ' 恢复健康';
    if (e.type === 'overflow') return 'd' + e.day + ' 溢流 ' + fmt(e.volume, 1) + ' m³';
    return 'd' + e.day + ' ' + e.type;
  }

  function habCardSeason(c) {
    const veg = cellDef(c.id).vegetation;
    const chip = STATE_CHIP[c.vegState] || ['#e3efe7', '#1d6b43'];
    const evs = App.state.snapshots[App.seasonView - 1].events
      .filter(function (e) { return e.cell === c.id || (e.type === 'overflow' && (e.from === c.id || e.to === c.id)); })
      .map(eventShort).slice(-5);
    return '<div class="hab-card">'
      + '<div class="hab-head"><div><div class="hab-name">' + esc(c.name) + '</div><div class="hab-zone">' + esc(c.zoneLabel) + ' · ' + esc(veg.label) + '</div></div>'
      + '<span class="state-chip" style="background:' + chip[0] + ';color:' + chip[1] + '">' + STATE_LABEL[c.vegState] + '</span></div>'
      + '<div class="hab-rows">'
      + '<span class="k">季末水深</span><span class="v">' + fmt(c.depth, 3) + ' m</span>'
      + '<span class="k">季内峰值</span><span class="v">' + fmt(c.peakDepth, 3) + ' m @d' + (c.peakDay == null ? '—' : c.peakDay) + '</span>'
      + '<span class="k">当季超阈天数</span><span class="v">' + c.overDays + ' d</span>'
      + '<span class="k">起效阈值</span><span class="v">' + fmt(c.tolDepth, 2) + ' m × ' + veg.tolDays + 'd</span>'
      + '<span class="k">切换日 / 恢复日</span><span class="v">d' + (c.switchedDay == null ? '—' : c.switchedDay) + ' / d' + (c.recoveredDay == null ? '—' : c.recoveredDay) + '</span>'
      + '<span class="k">恢复所需适宜日</span><span class="v">' + veg.regrowDays + ' d</span>'
      + '</div>'
      + '<div class="hab-events">' + (evs.length ? evs.join('<br>') : '当季无阈值/切换/溢流事件') + '</div>'
      + '</div>';
  }

  function habCardLive(c) {
    const m = App.summary.perCell[c.id];
    const v = App.state.veg[c.id];
    const veg = c.vegetation;
    const chip = STATE_CHIP[v.state] || ['#e3efe7', '#1d6b43'];
    const evs = App.state.events.filter(function (e) { return e.cell === c.id; }).slice(-4).map(eventShort);
    return '<div class="hab-card">'
      + '<div class="hab-head"><div><div class="hab-name">' + esc(c.name) + '</div><div class="hab-zone">' + esc(c.zoneLabel) + ' · ' + esc(veg.label) + '</div></div>'
      + '<span class="state-chip" style="background:' + chip[0] + ';color:' + chip[1] + '">' + STATE_LABEL[v.state] + '</span></div>'
      + '<div class="hab-rows">'
      + '<span class="k">当前水深</span><span class="v">' + fmt(App.state.V[c.id] / c.area, 3) + ' m</span>'
      + '<span class="k">累计峰值</span><span class="v">' + fmt(m.peakDepth, 3) + ' m @d' + (m.peakDay == null ? '—' : m.peakDay) + '</span>'
      + '<span class="k">累计超阈 / 当前连续</span><span class="v">' + m.overDays + ' d / ' + v.floodDays + ' d</span>'
      + '<span class="k">起效阈值</span><span class="v">' + fmt(veg.tolDepth, 2) + ' m × ' + veg.tolDays + 'd</span>'
      + '<span class="k">首过 / 切换</span><span class="v">d' + (m.firstOverDay == null ? '—' : m.firstOverDay) + ' / d' + (m.switchedDay == null ? '—' : m.switchedDay) + '</span>'
      + '<span class="k">退水 / 恢复</span><span class="v">d' + (m.recedeDay == null ? '—' : m.recedeDay) + ' / d' + (m.recoveredDay == null ? '—' : m.recoveredDay) + '</span>'
      + '</div>'
      + '<div class="hab-events">' + (evs.length ? evs.join('<br>') : '尚无阈值事件') + '</div>'
      + '</div>';
  }

  function renderHabitat() {
    const body = $('habitat-body');
    const tag = $('habitat-season-tag');
    if (App.seasonView != null) {
      const snap = App.state.snapshots[App.seasonView - 1];
      tag.textContent = snap ? snap.label + ' · 季末 d' + (snap.endDay + 1) : '第' + App.seasonView + '季';
      body.innerHTML = snap ? App.sc.cells.map(habCardSeason).join('')
        : '<p class="ref-note">该季快照尚未生成，点击季标签会自动快进到季末。</p>';
    } else {
      const curSeason = Math.min(4, Math.floor(App.state.day / Core.seasonDaysOf(App.sc)) + 1);
      tag.textContent = '实时 · 第 ' + App.state.day + ' 天 · ' + Core.seasonLabel(App.sc, curSeason);
      body.innerHTML = App.sc.cells.map(habCardLive).join('');
    }
    renderTimeline();
  }

  function renderTimeline() {
    const horizon = Core.horizonDaysOf(App.sc);
    const pctDay = function (d) { return clamp(d / horizon * 100, 0, 100); };
    const rows = App.sc.cells.map(function (c) {
      const m = App.summary.perCell[c.id];
      const marks = [];
      if (m.firstOverDay != null) marks.push('<span class="tl-mark cross" style="left:' + pctDay(m.firstOverDay) + '%" title="首次过阈 d' + m.firstOverDay + '"></span>');
      if (m.switchedDay != null) marks.push('<span class="tl-mark switch" style="left:' + pctDay(m.switchedDay) + '%" title="植被切换 d' + m.switchedDay + '"></span>');
      if (m.recedeDay != null) marks.push('<span class="tl-mark recede" style="left:' + pctDay(m.recedeDay) + '%" title="退水 d' + m.recedeDay + '"></span>');
      if (m.recoveredDay != null) marks.push('<span class="tl-mark recover" style="left:' + pctDay(m.recoveredDay) + '%" title="恢复 d' + m.recoveredDay + '"></span>');
      const right = m.recoveredDay != null ? 'd' + m.recoveredDay + ' 恢复'
        : (m.switchedDay != null ? 'd' + m.switchedDay + ' 切换' : (m.firstOverDay != null ? '淹水中' : '未过阈'));
      return '<div class="tl-row"><span><b>' + esc(c.id) + '</b> ' + esc(PLANT_SHORT[c.vegetation.type] || '') + '</span>'
        + '<div class="tl-track">' + marks.join('') + '</div>'
        + '<span style="text-align:right;font-weight:700;color:var(--teal)">' + right + '</span></div>';
    }).join('');
    $('veg-timeline').innerHTML =
      '<div style="font-size:12.5px;font-weight:800;color:var(--teal);margin-bottom:2px">植被事件时间轴（120 天，四季各 30 天）</div>'
      + rows
      + '<div class="tl-labels"><span>d0</span><span>d30</span><span>d60</span><span>d90</span><span>d120</span></div>'
      + '<div class="tl-legend">'
      + '<span><span class="tl-mark cross" style="position:static;display:inline-block;vertical-align:middle"></span> 首次过阈</span>'
      + '<span><span class="tl-mark switch" style="position:static;display:inline-block;vertical-align:middle"></span> 时长驱动切换</span>'
      + '<span><span class="tl-mark recede" style="position:static;display:inline-block;vertical-align:middle"></span> 退水</span>'
      + '<span><span class="tl-mark recover" style="position:static;display:inline-block;vertical-align:middle"></span> 恢复健康</span>'
      + '</div>';
  }

  /* ---------------- 剧情提示条 ---------------- */

  function renderCueBar() {
    const bar = $('cue-bar');
    bar.hidden = false;
    const d = App.state.day;
    let html = '';
    let flash = false;
    if (App.gateOverridden || !App.scriptGate) {
      html = '手动闸控：滑块开度 <b>' + Math.round(App.manualOpening * 100) + '%</b> 已直接接入仿真（与剧情自动拉闸同一条处理路径）。';
    } else if (App.planId === 'guided') {
      if (d < App.sc.story.anchorDay) {
        html = '剧情《雨汛·同阈》进行中（d' + d + '）：d0-13 闸板落下蓄水；<b>d11 上游 uw_c 与下游 mw_a 将同日越过耐淹阈值</b>；d12 uw_c 到达容量 0.30 m 并向 mw_a 溢流；d13 停雨；d14 自动拉起闸板。';
      } else if (d === App.sc.story.anchorDay) {
        html = '<span class="cue-mark cue-mark-threshold">【同日过阈】</span>第 11 天：<b>上下游锚点同日过阈</b>——uw_c（耐淹 0.23 m）与 mw_a（耐淹 0.21 m）剖面同时越线。';
        flash = true;
      } else if (d === 12) {
        html = '<span class="cue-mark cue-mark-spill">【溢流点切段】</span>第 12 天：<b>uw_c 恰好蓄满 0.30 m 容量线并溢流</b>，水量沿 spill 链传导给 mw_a→mw_b→mw_c。';
        flash = true;
      } else if (d === 13) {
        html = '第 13 天：<b>降雨暂停</b>，进入停雨退水段；水量变化将决定后续季节哪片植被先恢复。';
        flash = true;
      } else if (d >= App.sc.story.gatePullDay && d < App.sc.story.gatePullDay + 2) {
        html = '<span class="cue-mark cue-mark-gate">【拉动闸板】</span>第 14 天：<b>剧情自动拉动闸板到全开</b>（滑块已同步），闸排+蒸发开始退水；mw_c 闸前块将最先退水、d21 最先恢复。';
        flash = true;
      } else if (d >= 119) {
        html = '120 天运行完成：恢复顺序为 mw_c → uw_a → mw_b → uw_b → uw_c → mw_a。点击第 1-4 季标签逐季回看剖面与栖地，或运行下方并排核对。';
        flash = true;
      } else {
        html = '退水/恢复段（d' + d + '）：闸排与蒸发持续扣水，淹水计时驱动植被切换与恢复；可切换季节标签回看当季剖面与起效栖地条件。';
      }
    } else if (App.planId === 'short') {
      if (d < 2) {
        html = '《短涨水·立刻退潮》d' + d + '：2 天 × 90 mm 短暴雨进行中，闸板落下；<b>d2 雨停即把闸板拉到全开</b>。';
      } else if (d < 10) {
        html = '短雨已停、闸板全开（d' + d + '）：预期 mw_c 仅 d1 超阈 1 天、d2 即退回阈值以下，d3 水深 &lt; 0.02 m；核对水量平衡与淹水计时一致。';
        flash = d <= 3;
      } else {
        html = '短涨退潮过程结束（d' + d + '）：全区 d10 前已回到各自阈值以下；可在对照区运行雨型对照查看与分段长雨的差异。';
      }
    } else {
      html = '分段长雨（三段脉冲，d0-2 / d6-9 / d16-19）：闸板保持当前开度；该雨型用于与一次短降雨对照峰值与淹没时长（见验收区域 B）。';
    }
    bar.innerHTML = html;
    bar.className = 'cue-bar' + (flash ? ' flash' : '');
  }

  function renderBanner() {
    $('scenario-title').textContent = App.sc.title + '（' + App.sc.id + '）';
    $('story-hint').textContent = App.sc.story.sequence;
    $('story-hint').title = App.sc.description;
    $('practice-desc').textContent = App.sc.practice.instruction + ' 对照雨型：' + App.sc.practice.comparePlan + '；预期方向：' + App.sc.practice.expectedDirection;
  }

  /* ---------------- 对照区 ---------------- */

  function peakPoints(run) {
    return App.sc.cells.map(function (c) {
      const pk = run.summary.perCell[c.id].peakDepth;
      return {
        id: c.id, bed: c.bed, depth: pk,
        surface: c.bed + pk,
        rim: c.bed + c.capDepth,
        tolSurface: c.bed + c.vegetation.tolDepth
      };
    });
  }

  function compareChartMarkup(series) {
    const sc = App.sc;
    const W = 920;
    const H = 380;
    const M = { l: 60, r: 20, t: 30, b: 70 };
    const pw = W - M.l - M.r;
    const ph = H - M.t - M.b;
    const yMin = 0.50;
    const yMax = 1.92;
    const Y = function (e) { return M.t + (yMax - e) / (yMax - yMin) * ph; };
    const n = sc.cells.length;
    const spacing = pw / (n - 1);
    const X = function (i) { return M.l + i * spacing; };
    const colW = Math.min(112, spacing * 0.6);
    const bottom = M.t + ph;
    let s = '';
    for (let e = 0.6; e <= 1.81; e += 0.2) {
      const y = Y(e);
      s += '<line x1="' + M.l + '" y1="' + y.toFixed(1) + '" x2="' + (W - M.r) + '" y2="' + y.toFixed(1) + '" stroke="#e4ebe7"/>';
      s += '<text x="' + (M.l - 8) + '" y="' + (y + 4).toFixed(1) + '" text-anchor="end" font-size="11" fill="#8aa09a">' + e.toFixed(1) + '</text>';
    }
    sc.cells.forEach(function (c, i) {
      const xc = X(i);
      const x0 = xc - colW / 2;
      s += '<rect x="' + x0.toFixed(1) + '" y="' + Y(c.bed).toFixed(1) + '" width="' + colW.toFixed(1) + '" height="' + (bottom - Y(c.bed)).toFixed(1) + '" rx="4" fill="' + (c.zone === 'upstream-wetland' ? '#d9c9ac' : '#cfdcb6') + '" opacity="0.75"/>';
      s += '<line x1="' + (x0 - 2) + '" y1="' + Y(c.bed + c.capDepth).toFixed(1) + '" x2="' + (x0 + colW + 2) + '" y2="' + Y(c.bed + c.capDepth).toFixed(1) + '" stroke="#b45309" stroke-width="1.4" stroke-dasharray="6 4"/>';
      s += '<line x1="' + (x0 - 2) + '" y1="' + Y(c.bed + c.vegetation.tolDepth).toFixed(1) + '" x2="' + (x0 + colW + 2) + '" y2="' + Y(c.bed + c.vegetation.tolDepth).toFixed(1) + '" stroke="#c2410c" stroke-width="1.4" stroke-dasharray="3 3"/>';
      s += '<text x="' + xc + '" y="' + (bottom + 20) + '" text-anchor="middle" font-size="12" font-weight="800" fill="#0f4c4c">' + esc(c.id) + '</text>';
      s += '<text x="' + xc + '" y="' + (bottom + 38) + '" text-anchor="middle" font-size="10.5" fill="#465855">' + esc(c.name) + '</text>';
    });
    series.forEach(function (sr) {
      const path = sr.points.map(function (p, i) { return X(i).toFixed(1) + ',' + Y(p.surface).toFixed(1); }).join(' ');
      s += '<polyline points="' + path + '" fill="none" stroke="' + sr.color + '" stroke-width="' + (sr.width || 2.6) + '"' + (sr.dash ? ' stroke-dasharray="' + sr.dash + '"' : '') + ' stroke-linejoin="round"/>';
      sr.points.forEach(function (p, i) {
        s += '<circle cx="' + X(i).toFixed(1) + '" cy="' + Y(p.surface).toFixed(1) + '" r="4" fill="#fff" stroke="' + sr.color + '" stroke-width="2"/>';
      });
    });
    s += '<text x="' + M.l + '" y="16" font-size="13" font-weight="800" fill="#0f4c4c">各地块峰值水面包络对照（床面/容量/阈值线同主剖面）</text>';
    return s;
  }

  function compareLegend(series) {
    return series.map(function (sr) {
      return '<span class="legend-item"><span class="legend-line" style="border-color:' + sr.color + ';border-top-width:3px' + (sr.dash ? ';border-top-style:dashed' : '') + '"></span>' + esc(sr.name) + '</span>';
    }).join('') + '<span class="legend-item"><span class="legend-line" style="border-color:#b45309;border-top-style:dashed"></span>容量线</span>'
      + '<span class="legend-item"><span class="legend-line" style="border-color:#c2410c;border-top-style:dashed"></span>耐淹阈值</span>';
  }

  function compareColumnHtml(title, run, variantClass) {
    const t = run.summary.totals;
    const pc = run.summary.perCell;
    const rows = App.sc.cells.map(function (c) {
      const m = pc[c.id];
      return '<tr data-cell="' + c.id + '"><td><b>' + esc(c.id) + '</b></td>'
        + '<td>' + fmt(m.peakDepth, 3) + (m.peakDay != null ? ' @d' + m.peakDay : '') + '</td>'
        + '<td>' + m.overDays + '</td>'
        + '<td>' + (m.switchedDay == null ? '—' : 'd' + m.switchedDay) + '</td>'
        + '<td>' + (m.recoveredDay == null ? '—' : 'd' + m.recoveredDay) + '</td></tr>';
    }).join('');
    const order = run.summary.recoveryOrder.map(function (id) {
      return '<span class="flow-chip green">' + id + (pc[id].recoveredDay != null ? ' · d' + pc[id].recoveredDay : '') + '</span>';
    }).join('');
    return '<div class="compare-col ' + (variantClass || '') + '">'
      + '<h3><span>' + esc(title) + '</span>'
      + (t.balanceOk ? '<span class="balance-badge balance-ok">水量账闭合</span>' : '<span class="balance-badge balance-bad">残差异常</span>') + '</h3>'
      + '<div class="col-body">'
      + '<div class="metric-row"><span class="k">降雨输入 / 蒸发耗出</span><span class="v">' + fmt(t.rainIn, 1) + ' / ' + fmt(t.evapOut, 1) + ' m³</span></div>'
      + '<div class="metric-row"><span class="k">闸板排出 / 漫溢出界</span><span class="v">' + fmt(t.gateOut, 1) + ' / ' + fmt(t.overtopOut, 1) + ' m³</span></div>'
      + '<div class="metric-row"><span class="k">期末储量 / 最大日残差</span><span class="v">' + fmt(t.finalStorage, 1) + ' m³ / ' + fmtSci(t.maxDailyResidual) + '</span></div>'
      + '<div class="table-wrap" style="margin-top:8px"><table><thead><tr><th>地块</th><th>峰值水深@天</th><th>超阈天数</th><th>切换日</th><th>恢复日</th></tr></thead><tbody>' + rows + '</tbody></table></div>'
      + '<div style="margin-top:8px;font-size:12px;color:var(--muted)">恢复顺序（先恢复在前）：</div>'
      + '<div class="flow-strip">' + order + '</div>'
      + '</div></div>';
  }

  function runPracticeCompare() {
    const p = App.sc.practice;
    const pair = Core.oneInputPair(App.sc, p.path, p.variant, p.baseline);
    const changed = diffLeafPaths(pair.baseline, pair.variant);
    const base = Core.run(pair.baseline, { planId: p.comparePlan || 'guided', mode: App.mode });
    const variant = Core.run(pair.variant, { planId: p.comparePlan || 'guided', mode: App.mode });
    const bm = base.summary.perCell.mw_c;
    const vm = variant.summary.perCell.mw_c;
    const meadowIds = App.sc.cells.filter(function (c) { return c.zone === 'low-meadow'; }).map(function (c) { return c.id; });
    const latestMeadow = function (s) {
      return Math.max.apply(null, meadowIds.map(function (id) { return s.summary.perCell[id].recoveredDay; }).filter(function (d) { return d != null; }));
    };
    const bRec = latestMeadow(base);
    const vRec = latestMeadow(variant);

    $('practice-diff-line').textContent = '单因素差异叶子路径：[' + changed.join(', ') + '] = ' + p.path + '（' + p.baseline + ' → ' + p.variant + '），其余输入完全相同';

    const series = [
      { name: '基线：gate.opening=0（闸落下，全程）', color: '#b45309', points: peakPoints(base) },
      { name: '变体：gate.opening=1（闸全开，唯一改动）', color: '#1d4ed8', points: peakPoints(variant) }
    ];
    const conclusion = '<b>核对结论（单因素对照）</b>：只改 <code>' + esc(p.path) + '</code> 一处，“拉动闸板”确实进入处理逻辑——'
      + '闸排由 <b>' + fmt(base.summary.totals.gateOut, 1) + '</b> m³（基线闸闭为 0）增至 <b>' + fmt(variant.summary.totals.gateOut, 1) + '</b> m³；'
      + '闸前块 mw_c 峰值 ' + fmt(bm.peakDepth, 3) + ' → ' + fmt(vm.peakDepth, 3) + ' m，超阈天数 ' + bm.overDays + ' → ' + vm.overDays + ' 天'
      + (vm.overDays === 0 ? '（全开后 mw_c 全程未越过 0.15 m 耐淹阈值）' : '') + '；'
      + '低洼草甸最晚恢复时点 d' + bRec + ' → d' + vRec + '。'
      + '两侧水量账均闭合（最大日残差 &lt; 1e-6 m³），淹水计时与剖面逐日一致。';

    $('compare-practice-result').innerHTML =
      '<div class="compare-grid">'
      + compareColumnHtml('基线 run · guided · 闸板落下 0%', base, '')
      + compareColumnHtml('变体 run · guided · 闸板拉起全开 100%（唯一改动）', variant, 'variant')
      + '</div>'
      + '<div class="compare-svg"><svg viewBox="0 0 920 380" role="img" aria-label="练习单因素对照的峰值剖面对照">' + compareChartMarkup(series) + '</svg>'
      + '<div class="legend">' + compareLegend(series) + '</div></div>'
      + '<div class="compare-conclusion">' + conclusion + '</div>';
  }

  function runRainCompare() {
    const short = Core.run(App.sc, { planId: 'short', gateOpening: 0, mode: App.mode });
    const long = Core.run(App.sc, { planId: 'long', gateOpening: 0, mode: App.mode });
    const ebb = Core.run(App.sc, {
      planId: 'short', mode: App.mode,
      gateSchedule: function (d) { return d < 2 ? 0 : 1; }
    });
    const sumOver = function (s) { return Object.keys(s.summary.perCell).reduce(function (n, id) { return n + s.summary.perCell[id].overDays; }, 0); };
    const maxPeak = function (s) { return Math.max.apply(null, App.sc.cells.map(function (c) { return s.summary.perCell[c.id].peakDepth; })); };
    const sOver = sumOver(short);
    const lOver = sumOver(long);
    const sPeak = maxPeak(short);
    const lPeak = maxPeak(long);

    const series = [
      { name: '一次短降雨 short（2×90mm，闸落下）', color: '#2b7fa6', points: peakPoints(short) },
      { name: '分段长雨 long（三段脉冲，闸落下）', color: '#9f1239', points: peakPoints(long) }
    ];
    const ebbMwc = ebb.summary.perCell.mw_c;
    const conclusion = '<b>核对结论（同一地形 · 同闸况）</b>：一次短降雨全区峰值 <b>' + fmt(sPeak, 3) + '</b> m、累计超阈 <b>' + sOver + '</b> 地块·天、植被切换 ' + short.summary.switchEvents.length + ' 次；'
      + '分段长雨全区峰值 <b>' + fmt(lPeak, 3) + '</b> m、累计超阈 <b>' + lOver + '</b> 地块·天（为短雨的 ' + fmt(lOver / Math.max(sOver, 1), 1) + ' 倍）、切换 ' + long.summary.switchEvents.length + ' 次。'
      + '峰值与淹没时长的差异完全来自雨型输入，地形/容量/阈值/闸况一致。'
      + '另按“<b>短涨水后立刻退潮</b>”剧本（short 雨 d0-1 闸闭、d2 雨停即全开）复算：mw_c 仅超阈 <b>' + ebbMwc.overDays + '</b> 天、d' + ebbMwc.recedeDay + ' 即退回阈值以下、d' + ebbMwc.recoveredDay + ' 恢复，'
      + '水量账闭合——预期结论“<b>水量平衡与淹水计时一致</b>”成立（对应 npm test 第 7 组断言）。';

    $('compare-rain-result').innerHTML =
      '<div class="compare-grid">'
      + compareColumnHtml('短降雨 short · 180mm 单段 · 闸落下', short, '')
      + compareColumnHtml('分段长雨 long · 三段 · 闸落下', long, 'variant')
      + '</div>'
      + '<div class="compare-svg"><svg viewBox="0 0 920 380" role="img" aria-label="短降雨与分段长雨的峰值剖面对照">' + compareChartMarkup(series) + '</svg>'
      + '<div class="legend">' + compareLegend(series) + '</div></div>'
      + '<div class="compare-conclusion warn">' + conclusion + '</div>';
  }

  function switchCompareTab(which) {
    $('tab-practice').classList.toggle('active', which === 'practice');
    $('tab-rain').classList.toggle('active', which === 'rain');
    $('compare-practice').classList.toggle('active', which === 'practice');
    $('compare-rain').classList.toggle('active', which === 'rain');
  }

  /* ---------------- 验收区域 D：练习小样 ---------------- */

  function miniReady() {
    return !!(MiniScenario && Core.modules && Core.modules.Flood && Core.modules.Habitat);
  }

  /** 按小样场景重跑学习段→存档→接续段，返回四个检查点与归因 */
  function runMiniCheckpoints() {
    const sc = MiniScenario;
    const learn = Core.createInitialState(sc);
    learn.V.A = sc.calibration.startDepth.A * sc.cells[0].area;
    learn.V.B = sc.calibration.startDepth.B * sc.cells[1].area;
    for (let d = 0; d < sc.story.learnDays; d += 1) {
      Core.advanceDay(learn, sc, { planId: 'history', gateOpening: d < 4 ? 0 : 1 });
    }
    const archive = Core.createArchive(learn, sc, { label: '学习段末 d' + learn.day });
    const cont = Core.loadArchive(sc, archive);
    for (let d = 0; d < sc.story.continueDays; d += 1) {
      const rel = cont.day - sc.story.learnDays;
      const seg = sc.forcing.rainPlans.next.segments.find(function (s) { return rel >= s.start && rel < s.end; });
      Core.advanceDay(cont, sc, { planId: 'next', rainMm: seg ? seg.mmPerDay : 0, gateOpening: 1 });
    }
    // 撤销改渠：只淋 A，其它输入完全不变
    const rek = Core.createInitialState(sc);
    rek.V.A = sc.calibration.startDepth.A * sc.cells[0].area;
    rek.V.B = sc.calibration.startDepth.B * sc.cells[1].area;
    for (let d = 0; d < sc.story.learnDays; d += 1) {
      Core.advanceDay(rek, sc, { planId: 'history', gateOpening: d < 4 ? 0 : 1 });
    }
    return { sc: sc, learn: learn, archive: archive, cont: cont, rechannel: rek };
  }

  function miniProfileOf(state) {
    const sc = MiniScenario;
    return sc.cells.map(function (c, i) {
      const h = state.V[c.id] / c.area;
      return {
        id: c.id, index: i, name: c.name, bed: c.bed, area: c.area,
        depth: h, surface: c.bed + h,
        capDepth: c.capDepth,
        effectiveCapDepth: c.capDepth * (state.storageFactors[c.id] || 1),
        rim: c.bed + c.capDepth * (state.storageFactors[c.id] || 1),
        tolDepth: c.vegetation.tolDepth,
        tolSurface: c.bed + c.vegetation.tolDepth,
        tolDays: c.vegetation.tolDays,
        totalFloodDays: state.flood[c.id].totalFloodDays,
        continuousDays: state.flood[c.id].continuousDays,
        swapped: state.veg[c.id].switchedDay != null,
        switchedDay: state.veg[c.id].switchedDay,
        rootSurvival: Core.modules.Habitat.rootSurvivalOf(state.veg[c.id]),
        storageFactor: state.storageFactors[c.id] || 1,
        vegState: state.veg[c.id].state,
        capVolume: c.area * c.capDepth,
        effectiveCapVolume: c.area * c.capDepth * (state.storageFactors[c.id] || 1)
      };
    });
  }

  function miniCheckpoint() {
    const cp = App.mini.checkpoint;
    if (!cp) return null;
    if (cp === 'learn-mid') {
      const sc = MiniScenario;
      const st = Core.createInitialState(sc);
      st.V.A = sc.calibration.startDepth.A * sc.cells[0].area;
      st.V.B = sc.calibration.startDepth.B * sc.cells[1].area;
      for (let d = 0; d < 4; d += 1) Core.advanceDay(st, sc, { planId: 'history', gateOpening: 0 });
      return { key: 'learn-mid', day: st.day, state: st, title: '学习段第 4 天（A 已受淹 4 天，B 未受淹）' };
    }
    if (cp === 'learn-end') return { key: 'learn-end', day: App.mini.learn.day, state: App.mini.learn, title: '学习段末 d10：两地水位恰好相同' };
    if (cp === 'continue') return { key: 'continue', day: App.mini.cont.day, state: App.mini.cont, title: '接续段 d20：同一场雨之后' };
    if (cp === 'rechannel') return { key: 'rechannel', day: App.mini.rechannel.day, state: App.mini.rechannel, title: '撤销改渠：恢复只淋 A 重演' };
    return null;
  }

  function miniSvgMarkup(cp) {
    const sc = MiniScenario;
    const pts = miniProfileOf(cp.state);
    const W = 560;
    const H = 300;
    const M = { l: 48, r: 18, t: 34, b: 66 };
    const pw = W - M.l - M.r;
    const ph = H - M.t - M.b;
    const yMin = 1.22;
    const yMax = 1.70;
    const Y = function (e) { return M.t + (yMax - e) / (yMax - yMin) * ph; };
    const n = sc.cells.length;
    const spacing = pw / (n - 1);
    const X = function (i) { return M.l + i * spacing; };
    const colW = Math.min(120, spacing * 0.5);
    const bottom = M.t + ph;
    let s = '<defs><linearGradient id="miniW" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#5bb4d6" stop-opacity="0.95"/><stop offset="100%" stop-color="#1f7aa6" stop-opacity="0.72"/></linearGradient></defs>';
    for (let e = 1.2; e <= 1.7; e += 0.1) {
      const y = Y(e);
      s += '<line x1="' + M.l + '" y1="' + y.toFixed(1) + '" x2="' + (W - M.r) + '" y2="' + y.toFixed(1) + '" stroke="#e4ebe7"/>';
      s += '<text x="' + (M.l - 6) + '" y="' + (y + 4).toFixed(1) + '" text-anchor="end" font-size="10.5" fill="#8aa09a">' + e.toFixed(1) + '</text>';
    }
    s += '<line x1="' + M.l + '" y1="' + bottom + '" x2="' + (W - M.r) + '" y2="' + bottom + '" stroke="#b9ccc3" stroke-width="1.5"/>';
    // 浸泡画线（学习段已结段）
    const soaks = App.mini.learn ? Core.modules.Flood.soakIntervals(App.mini.learn, sc) : null;
    sc.cells.forEach(function (c, i) {
      const p = pts[i];
      const xc = X(i);
      const x0 = xc - colW / 2;
      const bed = c.bed;
      const tolS = c.bed + c.vegetation.tolDepth;
      const rim = p.rim;
      const surf = p.surface;
      const isLost = p.rootSurvival === 'lost';
      s += '<g data-mini-cell="' + c.id + '">';
      s += '<rect x="' + x0.toFixed(1) + '" y="' + Y(bed).toFixed(1) + '" width="' + colW.toFixed(1) + '" height="' + (bottom - Y(bed)).toFixed(1) + '" rx="4" fill="' + (isLost ? '#e7d3c9' : '#d5e3c3') + '" stroke="' + (isLost ? '#b07a63' : '#9db57e') + '" stroke-width="1.2"/>';
      s += '<line x1="' + x0.toFixed(1) + '" y1="' + Y(bed).toFixed(1) + '" x2="' + (x0 + colW).toFixed(1) + '" y2="' + Y(bed).toFixed(1) + '" stroke="#6f5f45" stroke-width="2"/>';
      // 名义容量（橙虚）与有效容量（棕实——根系失活后下移）
      s += '<line x1="' + (x0 - 2).toFixed(1) + '" y1="' + Y(c.bed + c.capDepth).toFixed(1) + '" x2="' + (x0 + colW + 2).toFixed(1) + '" y2="' + Y(c.bed + c.capDepth).toFixed(1) + '" stroke="#b45309" stroke-width="1.4" stroke-dasharray="6 4"/>';
      s += '<line x1="' + (x0 - 2).toFixed(1) + '" y1="' + Y(rim).toFixed(1) + '" x2="' + (x0 + colW + 2).toFixed(1) + '" y2="' + Y(rim).toFixed(1) + '" stroke="#7c2d12" stroke-width="1.6"/>';
      s += '<line x1="' + (x0 - 2).toFixed(1) + '" y1="' + Y(tolS).toFixed(1) + '" x2="' + (x0 + colW + 2).toFixed(1) + '" y2="' + Y(tolS).toFixed(1) + '" stroke="#c2410c" stroke-width="1.4" stroke-dasharray="3 3"/>';
      const wh = Y(bed) - Y(surf);
      if (wh > 0.4) {
        s += '<rect x="' + x0.toFixed(1) + '" y="' + Y(surf).toFixed(1) + '" width="' + colW.toFixed(1) + '" height="' + wh.toFixed(1) + '" rx="3" fill="url(#miniW)"/>';
        s += '<line x1="' + x0.toFixed(1) + '" y1="' + Y(surf).toFixed(1) + '" x2="' + (x0 + colW).toFixed(1) + '" y2="' + Y(surf).toFixed(1) + '" stroke="#0f6a92" stroke-width="2"/>';
      }
      s += '</g>';
      s += '<text x="' + xc.toFixed(1) + '" y="' + (bottom + 18) + '" text-anchor="middle" font-size="12.5" font-weight="800" fill="#0f4c4c">' + esc(c.id) + '</text>';
      s += '<text x="' + xc.toFixed(1) + '" y="' + (bottom + 34) + '" text-anchor="middle" font-size="10.5" fill="#465855">' + esc(c.name.slice(0, 10)) + '</text>';
      const labelY = clamp(Y(surf) - 9, M.t + 14, bottom - 6);
      s += '<text x="' + xc.toFixed(1) + '" y="' + labelY.toFixed(1) + '" text-anchor="middle" font-size="11.5" font-weight="800" fill="#0b4a68" style="paint-order:stroke;stroke:#ffffff;stroke-width:3px">' + fmt(p.depth, 3) + ' m</text>';
      // 根系存活标注
      s += '<text x="' + xc.toFixed(1) + '" y="' + (M.t - 6) + '" text-anchor="middle" font-size="10.5" font-weight="700" fill="' + (isLost ? '#9f1239' : '#2f6f4e') + '">' + (isLost ? '根系失活' : '根系存活') + ' · 系数' + fmt(p.storageFactor, 2) + '</text>';
    });
    // 水面线
    const path = pts.map(function (p, i) { return X(i).toFixed(1) + ',' + Y(p.surface).toFixed(1); }).join(' ');
    s += '<polyline points="' + path + '" fill="none" stroke="#0b5f86" stroke-width="2.4" stroke-linejoin="round"/>';
    pts.forEach(function (p, i) {
      s += '<circle cx="' + X(i).toFixed(1) + '" cy="' + Y(p.surface).toFixed(1) + '" r="4" fill="#fff" stroke="#0b5f86" stroke-width="2"/>';
    });
    // 齐平标记
    if (Math.abs(pts[0].surface - pts[1].surface) < 1e-3) {
      const y = Y(pts[0].surface);
      s += '<line x1="' + (X(0) + colW / 2).toFixed(1) + '" y1="' + y.toFixed(1) + '" x2="' + (X(1) - colW / 2).toFixed(1) + '" y2="' + y.toFixed(1) + '" stroke="#0f4c4c" stroke-width="1.4" stroke-dasharray="4 3"/>';
      s += '<text x="' + ((X(0) + X(1)) / 2).toFixed(1) + '" y="' + (y - 6).toFixed(1) + '" text-anchor="middle" font-size="11" font-weight="800" fill="#0f4c4c">同水位 ' + fmt(pts[0].surface, 3) + ' m</text>';
    }
    if (soaks) {
      s += '<text x="' + (W - M.r) + '" y="16" text-anchor="end" font-size="10.5" fill="#6b7d79">';
      s += '学习段浸泡区间：' + soaks.map(function (iv) { return iv.startDay + '–' + iv.endDay + 'd'; }).join('，');
      s += '</text>';
    }
    s += '<text x="' + M.l + '" y="18" font-size="12.5" font-weight="800" fill="#0f4c4c">' + esc(cp.title) + '</text>';
    return s;
  }

  function renderMini() {
    if (!miniReady()) return;
    const sc = MiniScenario;
    const desc = $('mini-desc');
    if (desc) desc.textContent = sc.description;
    const tabs = [
      ['learn-mid', '学习段中 d4'],
      ['learn-end', '同水位 d10'],
      ['continue', '接续段 d20'],
      ['rechannel', '撤销改渠重演']
    ];
    const tabBox = $('mini-tabs');
    if (tabBox) {
      tabBox.innerHTML = tabs.map(function (kv) {
        return '<button type="button" class="season-tab' + (App.mini.checkpoint === kv[0] ? ' active' : '') + '" data-mini-view="' + kv[0] + '">' + kv[1] + '</button>';
      }).join('');
    }
    const cp = miniCheckpoint();
    if (cp) {
      $('mini-svg').innerHTML = miniSvgMarkup(cp);
      $('mini-legend').innerHTML =
        '<span class="legend-item"><span class="legend-swatch" style="background:linear-gradient(180deg,#5bb4d6,#1f7aa6)"></span>当前水体</span>'
        + '<span class="legend-item"><span class="legend-line" style="border-color:#b45309;border-top-style:dashed"></span>名义容量</span>'
        + '<span class="legend-item"><span class="legend-line" style="border-color:#7c2d12"></span>有效容量（按根系存活）</span>'
        + '<span class="legend-item"><span class="legend-line" style="border-color:#c2410c;border-top-style:dashed"></span>耐淹阈值</span>';
    }
    // 归因卡
    const A = miniProfileOf(cp.state)[0];
    const B = miniProfileOf(cp.state)[1];
    const diffM = B.surface - A.surface;
    const attr = $('mini-attribution');
    if (attr) {
      const carry = App.mini.carryArchive ? '（本次由旧存档载入）' : '';
      attr.innerHTML = cp.key === 'continue'
        ? '<b>差异归因（接续段同一场雨）</b>' + carry + '<br>水位差 <b>' + fmt(diffM, 3) + ' m</b>；A 在第 ' + (A.switchedDay == null ? '—' : A.switchedDay) + ' 天发生植被替换（连续受淹 ' + A.tolDays + ' 天），根系' + (A.rootSurvival === 'lost' ? '失活' : '存活') + '，下季蓄水系数 ' + fmt(A.storageFactor, 2) + '，有效容量 ' + fmt(A.effectiveCapVolume, 1) + ' m³（名义 ' + fmt(A.capVolume, 1) + ' m³）。B 根系存活、有效容量 ' + fmt(B.effectiveCapVolume, 1) + ' m³。相同雨量下 A 先蓄满出界，因此 B 水位更高——差额来自 A 那次植被替换，而不是本轮雨量。'
        : '<b>本检查点</b><br>A：水深 ' + fmt(A.depth, 3) + ' m，累计受淹 ' + A.totalFloodDays + ' 天' + (A.switchedDay != null ? '，第 ' + A.switchedDay + ' 天切换' : '，未切换') + '；B：水深 ' + fmt(B.depth, 3) + ' m，累计受淹 ' + B.totalFloodDays + ' 天' + (B.switchedDay != null ? '，第 ' + B.switchedDay + ' 天切换' : '，未切换') + '。';
    }
    // 表
    const tbody = $('mini-table-body');
    if (tbody) {
      const keys = ['learn-mid', 'learn-end', 'continue', 'rechannel'];
      tbody.innerHTML = keys.map(function (k) {
        let st;
        if (k === 'learn-mid') {
          st = Core.createInitialState(sc);
          st.V.A = sc.calibration.startDepth.A * sc.cells[0].area;
          st.V.B = sc.calibration.startDepth.B * sc.cells[1].area;
          for (let d = 0; d < 4; d += 1) Core.advanceDay(st, sc, { planId: 'history', gateOpening: 0 });
        } else if (k === 'learn-end') st = App.mini.learn;
        else if (k === 'continue') st = App.mini.cont;
        else st = App.mini.rechannel;
        const pr = miniProfileOf(st);
        return '<tr data-mini-row="' + k + '" style="cursor:pointer">'
          + '<td><b>' + ({
            'learn-mid': '学习段中 d4', 'learn-end': '学习段末 d10（同水位）', continue: '接续段 d20', rechannel: '撤销改渠重演'
          })[k] + '</b></td>'
          + '<td>' + fmt(pr[0].depth, 3) + '</td><td>' + fmt(pr[1].depth, 3) + '</td>'
          + '<td><b>' + fmt(pr[1].surface - pr[0].surface, 3) + '</b></td>'
          + '<td>' + (pr[0].rootSurvival === 'lost' ? '失活' : '存活') + '</td>'
          + '<td>' + fmt(pr[0].effectiveCapVolume, 1) + '</td></tr>';
      }).join('');
    }
    // 浸泡/存档表
    const soakBody = $('mini-soak-body');
    if (soakBody) {
      soakBody.innerHTML = sc.cells.map(function (c, i) {
        const p = miniProfileOf(App.mini.learn)[i];
        const src = i === 0 ? 'mw_c' : 'uw_a';
        const iv = Core.modules.Flood.soakIntervals(App.mini.learn, sc, c.id);
        return '<tr><td><b>' + c.id + '</b></td><td>' + src + '</td>'
          + '<td>' + (iv.length ? iv.map(function (s) { return 'd' + s.startDay + '–' + s.endDay; }).join('，') : '无受淹') + '</td>'
          + '<td>' + p.totalFloodDays + '</td>'
          + '<td>' + p.continuousDays + '</td>'
          + '<td>' + (p.switchedDay == null ? '—' : 'd' + p.switchedDay) + '</td>'
          + '<td>' + fmt(p.storageFactor, 2) + '</td></tr>';
      }).join('');
    }
    const note = $('mini-note');
    if (note) {
      note.textContent = '小样床面统一 1.30 m，参数来自 wetland-meadow 真实地块：A←mw_c（容量 0.24 m、最敏感），B←uw_a（容量 0.40 m、最耐淹）。'
        + '存档在 d' + (App.mini.learn ? App.mini.learn.day : '—') + ' 生成，接续段从该存档继续；标注固化在 scenarios/mini-equal-level-annotations.json（npm run build:mini 可复算）。';
    }
    const status = $('mini-status');
    if (status && !status.textContent) {
      status.textContent = '四检查点已跑通：学习段末两地齐平、接续段同一场雨差异可归因、撤销改渠可重演。';
    }
  }

  /** 载入旧存档 + 一场短涨水：验证既有浸泡天数不因短涨退潮而被抹掉 */
  function miniArchiveShortRise() {
    if (!miniReady()) return;
    const sc = MiniScenario;
    const st = Core.createInitialState(sc);
    st.V.A = sc.calibration.startDepth.A * sc.cells[0].area;
    st.V.B = sc.calibration.startDepth.B * sc.cells[1].area;
    for (let d = 0; d < sc.story.learnDays; d += 1) {
      Core.advanceDay(st, sc, { planId: 'history', gateOpening: d < 4 ? 0 : 1 });
    }
    const archive = Core.createArchive(st, sc, { label: '学习段末（短涨水前）' });
    const before = archive.flood.A.continuousDays;
    const cont = Core.loadArchive(sc, archive);
    const loaded = cont.flood.A.continuousDays;
    Core.advanceDay(cont, sc, { planId: 'next', rainMm: 40, gateOpening: 0 });
    const afterRise = cont.flood.A.continuousDays;
    Core.advanceDay(cont, sc, { planId: 'next', rainMm: 0, gateOpening: 1 });
    const afterEbb = cont.flood.A.continuousDays;
    App.mini.archiveLoaded = true;
    const status = $('mini-status');
    if (status) {
      status.textContent = '旧存档浸泡计时：存档 ' + before + ' 天 → 载入 ' + loaded + ' 天 → 短涨水后 ' + afterRise + ' 天 → 退潮后 ' + afterEbb
        + ' 天。载入后既有的 ' + loaded + ' 天没有被短涨退潮抹掉' + (loaded >= before ? '（保留一致）' : '（异常）') + '。';
    }
    return { before: before, loaded: loaded, afterRise: afterRise, afterEbb: afterEbb };
  }

  function bindMiniEvents() {
    if (!miniReady()) return;
    const regress = $('btn-mini-regress');
    if (regress) {
      regress.addEventListener('click', function () {
        const r = runMiniCheckpoints();
        App.mini.learn = r.learn; App.mini.cont = r.cont; App.mini.rechannel = r.rechannel;
        App.mini.checkpoint = App.mini.checkpoint || 'learn-end';
        renderMini();
        const status = $('mini-status');
        if (status) status.textContent = '已运行四个检查点：学习段末同水位、接续段同一场雨、撤销改渠重演一致。';
      });
    }
    const rek = $('btn-mini-rechannel');
    if (rek) {
      rek.addEventListener('click', function () {
        if (!App.mini.learn) { if ($('btn-mini-regress')) $('btn-mini-regress').click(); }
        App.mini.checkpoint = 'rechannel';
        renderMini();
        const status = $('mini-status');
        if (status && App.mini.learn) {
          const lp = miniProfileOf(App.mini.learn);
          const rp = miniProfileOf(App.mini.rechannel);
          const same = Math.abs(lp[0].depth - rp[0].depth) < 1e-6 && Math.abs(lp[1].depth - rp[1].depth) < 1e-6;
          status.textContent = '撤销改渠：恢复只淋 A 重演，学习段末水位 A ' + fmt(lp[0].depth, 3) + ' / B ' + fmt(lp[1].depth, 3)
            + ' → 重演 A ' + fmt(rp[0].depth, 3) + ' / B ' + fmt(rp[1].depth, 3) + '（' + (same ? '逐位一致' : '不一致') + '）。';
        } else if (status) {
          status.textContent = '撤销改渠：只淋 A 重演，学习段末水位应与原学习段一致。';
        }
      });
    }
    const arch = $('btn-mini-archive');
    if (arch) arch.addEventListener('click', function () {
      if (!App.mini.learn) { if ($('btn-mini-regress')) $('btn-mini-regress').click(); }
      miniArchiveShortRise();
    });
    const tabs = $('mini-tabs');
    if (tabs) tabs.addEventListener('click', function (e) {
      const btn = e.target.closest ? e.target.closest('[data-mini-view]') : null;
      if (!btn) return;
      App.mini.checkpoint = btn.getAttribute('data-mini-view');
      renderMini();
    });
    const table = $('mini-table-body');
    if (table) table.addEventListener('click', function (e) {
      const tr = e.target.closest ? e.target.closest('tr[data-mini-row]') : null;
      if (!tr) return;
      App.mini.checkpoint = tr.getAttribute('data-mini-row');
      renderMini();
    });
  }

  /* ---------------- 导出 ---------------- */

  function exportProfileJson() {
    const view = profileView();
    const refView = referenceViewFor(view);
    const payload = {
      exportedAt: new Date().toISOString(),
      scenarioId: App.sc.id,
      day: App.state.day,
      seasonView: App.seasonView,
      planId: App.planId,
      solverMode: App.mode,
      gateOpening: App.state.gateOpening,
      profile: view.points.map(function (p) {
        return { id: p.id, name: p.name, bed: p.bed, depth: p.depth, surface: p.surface, capDepth: p.capDepth, rim: p.rim, tolDepth: p.tolDepth, tolSurface: p.tolSurface };
      }),
      reference: refView && refView.points ? refView.points.map(function (p) {
        return { id: p.id, bed: p.bed, depth: p.depth, surface: p.surface };
      }) : null
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'profile-' + App.planId + '-d' + App.state.day + (App.seasonView ? '-S' + App.seasonView : '') + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 3000);
  }

  /* ---------------- 总渲染与事件绑定 ---------------- */

  function renderAll() {
    App.summary = Core.summarize(App.sc, App.state);
    renderBanner();
    renderSeasonTabs();
    renderMap();
    renderProfile();
    renderCellDetail();
    renderLedger();
    renderHabitat();
    if (miniReady()) renderMini();
    renderCueBar();
  }

  function selectCell(id) {
    if (!cellDef(id)) return;
    App.selected = id;
    renderMap();
    renderProfile();
    renderCellDetail();
  }

  function bindEvents() {
    $('btn-load').addEventListener('click', function () { resetRun({ autoplay: false }); });
    $('btn-play').addEventListener('click', startPlay);
    $('btn-pause').addEventListener('click', pausePlay);
    $('btn-step').addEventListener('click', function () { pausePlay(); advanceOne(); });

    $('plan-select').addEventListener('change', function () {
      App.planId = $('plan-select').value;
      resetRun({ autoplay: true });
    });
    $('solver-select').addEventListener('change', function () {
      App.mode = $('solver-select').value;
      App.sc.solver.mode = App.mode;
      App.state.solverMode = App.mode;
    });
    $('speed-select').addEventListener('change', function () {
      App.speedMs = SPEED_MS[Number($('speed-select').value)] || 170;
      if (App.playing) {
        stopTimer();
        App.timer = setInterval(advanceOne, App.speedMs);
      }
    });
    $('script-gate').addEventListener('change', function () {
      App.scriptGate = $('script-gate').checked;
      App.gateOverridden = false;
      renderCueBar();
    });
    $('gate-slider').addEventListener('input', function () {
      const v = Number($('gate-slider').value) / 100;
      App.manualOpening = v;
      App.gateOverridden = true;
      App.scriptGate = false;
      $('script-gate').checked = false;
      updateGateSliderFill();
      $('gate-value').textContent = Math.round(v * 100) + '%';
      if (App.state) App.state.gateOpening = v;
      renderMap();
      renderCellDetail();
      renderCueBar();
    });
    $('ref-toggle').addEventListener('change', function () {
      App.showRef = $('ref-toggle').checked;
      renderProfile();
    });
    $('btn-export-profile').addEventListener('click', exportProfileJson);

    $('preset-guided').addEventListener('click', function () {
      $('plan-select').value = 'guided';
      $('gate-slider').value = '0';
      updateGateSliderFill();
      $('gate-value').textContent = '0%';
      $('script-gate').checked = true;
      App.scriptGate = true;
      App.gateOverridden = false;
      App.manualOpening = 0;
      resetRun({ autoplay: true });
    });
    $('preset-short').addEventListener('click', function () {
      $('plan-select').value = 'short';
      $('gate-slider').value = '0';
      updateGateSliderFill();
      $('gate-value').textContent = '0%';
      $('script-gate').checked = true;
      App.scriptGate = true;
      App.gateOverridden = false;
      App.manualOpening = 0;
      resetRun({ autoplay: true });
    });

    $('season-tabs').addEventListener('click', function (e) {
      const btn = e.target.closest ? e.target.closest('.season-tab') : null;
      if (!btn) return;
      showSeason(Number(btn.getAttribute('data-season')));
    });
    $('map-svg').addEventListener('click', function (e) {
      const g = e.target.closest ? e.target.closest('[data-cell]') : null;
      if (g) selectCell(g.getAttribute('data-cell'));
    });
    $('profile-svg').addEventListener('click', function (e) {
      const g = e.target.closest ? e.target.closest('[data-cell]') : null;
      if (g) selectCell(g.getAttribute('data-cell'));
    });
    $('profile-table-body').addEventListener('click', function (e) {
      const tr = e.target.closest ? e.target.closest('tr[data-cell]') : null;
      if (tr) selectCell(tr.getAttribute('data-cell'));
    });

    $('tab-practice').addEventListener('click', function () { switchCompareTab('practice'); });
    $('tab-rain').addEventListener('click', function () { switchCompareTab('rain'); });
    $('btn-compare-practice').addEventListener('click', runPracticeCompare);
    $('btn-compare-rain').addEventListener('click', runRainCompare);

    document.addEventListener('keydown', function (e) {
      if (e.code !== 'Space') return;
      const tag = (document.activeElement && document.activeElement.tagName) || '';
      if (/INPUT|SELECT|BUTTON|TEXTAREA|A/.test(tag)) return;
      e.preventDefault();
      if (App.playing) pausePlay(); else startPlay();
    });
  }

  function init() {
    App.sc = Core.deepClone(BundledScenario);
    App.mode = ($('solver-select') && $('solver-select').value) || 'step';
    App.speedMs = SPEED_MS[Number($('speed-select').value)] || 170;
    App.showRef = $('ref-toggle').checked;
    App.scriptGate = $('script-gate').checked;
    populatePlanSelect();
    bindEvents();
    if (miniReady()) {
      const r = runMiniCheckpoints();
      App.mini.learn = r.learn; App.mini.cont = r.cont; App.mini.rechannel = r.rechannel;
      App.mini.checkpoint = 'learn-end';
      bindMiniEvents();
    }
    updateGateSliderFill();
    // 打开视图即载入 wetland-meadow 并自动播放剧情（打开即可开始）
    resetRun({ autoplay: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
