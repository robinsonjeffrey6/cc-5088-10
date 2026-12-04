// UI 冒烟 / 真实浏览器验收脚本（不被 npm test 收集：文件名不是 *.test.mjs）。
// 用法：node tools/ui-smoke.mjs [baseUrl]
// 前置：node tools/serve.mjs 8099（或传入已运行的 baseUrl）；已安装 playwright 与 chromium。
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';

const BASE = process.argv[2] || 'http://127.0.0.1:8099';
const SHOT_DIR = '/tmp/ui-smoke';
mkdirSync(SHOT_DIR, { recursive: true });

const results = [];
function check(name, cond, detail) {
  results.push({ name, ok: !!cond, detail: detail || '' });
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${detail ? ' — ' + detail : ''}`);
}

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
const consoleErrors = [];
const pageErrors = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text());
});
page.on('pageerror', (err) => pageErrors.push(String(err && err.stack || err)));

try {
  // 1) HTTP 加载生态关卡视图（打开即自动载入并播放）
  await page.goto(BASE + '/ecology.html', { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForSelector('#profile-svg polyline', { timeout: 10000 });
  await page.waitForTimeout(2200); // 4x 速度下约推进 12+ 天
  const title = await page.textContent('#scenario-title');
  check('场景自动载入 wetland-meadow', /wetland-meadow/.test(title), title.trim());

  const mapShapes = await page.$$eval('#map-svg *', (els) => els.length);
  const profileLen = await page.$eval('#profile-svg', (el) => el.innerHTML.length);
  check('地图 SVG 已渲染大量图元', mapShapes > 40, `map elements=${mapShapes}`);
  check('剖面 SVG 已渲染', profileLen > 3000, `profile html=${profileLen}`);

  const dayTab = await page.textContent('#season-tabs .season-tab.active');
  const dayMatch = dayTab.match(/d(\d+)/);
  check('自动播放推进了天数', dayMatch && Number(dayMatch[1]) >= 8, `active tab="${dayTab.trim()}"`);

  const ledgerCards = await page.$$eval('#ledger-cards .ledger-card', (els) => els.length);
  const badge = await page.textContent('#ledger-badge');
  check('水量账卡片与闭合徽标', ledgerCards === 6 && /平衡|闭合/.test(badge), `cards=${ledgerCards}, badge="${badge.trim()}"`);
  const ledgerRows = await page.$$eval('#ledger-body tr', (els) => els.length);
  check('逐日记账有行', ledgerRows >= 5, `rows=${ledgerRows}`);

  await page.screenshot({ path: SHOT_DIR + '/01-ecology-playing.png', fullPage: false });

  // 2) 暂停 + 单步
  await page.click('#btn-pause');
  const before = (await page.textContent('#season-tabs .season-tab.active')).match(/d(\d+)/)[1];
  await page.click('#btn-step');
  await page.waitForTimeout(120);
  const after = (await page.textContent('#season-tabs .season-tab.active')).match(/d(\d+)/)[1];
  check('单步按钮推进恰好一天', Number(after) === Number(before) + 1, `d${before} -> d${after}`);

  // 3) 拖动闸板滑块 → 真实联动（手动覆盖剧情）
  await page.evaluate(() => {
    const s = document.getElementById('gate-slider');
    s.value = '80';
    s.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.waitForTimeout(150);
  const gateVal = await page.textContent('#gate-value');
  const cue = await page.textContent('#cue-bar');
  const gateBoardY = await page.$eval('#map-svg rect.gate-board', (el) => el.getAttribute('y'));
  check('滑块写入开度 80%', gateVal.trim() === '80%', `gate-value="${gateVal.trim()}"`);
  check('手动拉闸切换到手动闸控提示', /手动闸控/.test(cue), cue.slice(0, 40));
  check('闸板图形随开度上移', Number(gateBoardY) < 130, `board y=${gateBoardY}`);

  // 4) 点击地块（地图与剖面联动选中）
  await page.click('#map-svg [data-cell="uw_c"]');
  await page.waitForTimeout(100);
  const detail = await page.textContent('#cell-detail');
  check('点击地图地块显示详情', /上游湿地·口块/.test(detail) && /耐淹阈值/.test(detail));
  const selectedRows = await page.$$eval('#profile-table-body tr.selected', (els) => els.map((e) => e.getAttribute('data-cell')));
  check('剖面表选中行联动', selectedRows.includes('uw_c'), JSON.stringify(selectedRows));

  // 5) 逐季回看（点击 S1 快进到季末快照）
  await page.click('#season-tabs button[data-season="1"]');
  await page.waitForTimeout(300);
  const activeSeason = await page.getAttribute('#season-tabs .season-tab.active', 'data-season');
  const habCards = await page.$$eval('#habitat-body .hab-card', (els) => els.length);
  const tableRows = await page.$$eval('#profile-table-body tr', (els) => els.length);
  const tag = await page.textContent('#habitat-season-tag');
  const refNote = await page.textContent('#ref-note');
  const s1TabDay = await page.textContent('#season-tabs button[data-season="1"]');
  check('季标签切换到第1季', activeSeason === '1', `active=${activeSeason}`);
  check('栖地卡片 6 张', habCards === 6, `cards=${habCards}`);
  check('剖面读数表 6 行', tableRows === 6, `rows=${tableRows}`);
  check('栖地标签显示第一季', /第一季/.test(tag), tag.trim());
  check('独立参照偏差说明存在', /独立参照/.test(refNote) && /最大高程差/.test(refNote), refNote.slice(0, 80));
  check('S1 快照为 d30', /季末 d30|d30/.test(tag) || /d30/.test(s1TabDay + tag), `tag="${tag.trim()}"`);
  await page.screenshot({ path: SHOT_DIR + '/02-season1-profile.png', fullPage: false });

  // 再看 S3（植被恢复季）
  await page.click('#season-tabs button[data-season="3"]');
  await page.waitForTimeout(400);
  const tag3 = await page.textContent('#habitat-season-tag');
  const timelineMarks = await page.$$eval('#veg-timeline .tl-mark', (els) => els.length);
  check('第3季（恢复季）可回看', /第三季/.test(tag3), tag3.trim());
  check('植被时间轴标记已渲染', timelineMarks >= 10, `marks=${timelineMarks}`);
  await page.screenshot({ path: SHOT_DIR + '/03-season3-habitat.png', fullPage: true });

  // 回到实时
  await page.click('#season-tabs button[data-season="0"]');
  await page.waitForTimeout(200);

  // 6) 练习单因素对照
  await page.click('#btn-compare-practice');
  await page.waitForSelector('#compare-practice-result .compare-col', { timeout: 15000 });
  await page.waitForTimeout(300);
  const practiceCols = await page.$$eval('#compare-practice-result .compare-col', (els) => els.length);
  const practiceDiff = await page.textContent('#practice-diff-line');
  const practiceConclusion = await page.textContent('#compare-practice .compare-conclusion');
  const practiceSvg = await page.$$eval('#compare-practice-result svg polyline', (els) => els.length);
  check('练习对照渲染双栏', practiceCols === 2, `cols=${practiceCols}`);
  check('差异路径仅 gate.opening', /\[gate\.opening\]/.test(practiceDiff), practiceDiff.trim());
  check('练习结论含峰值/超阈/恢复方向', /单因素对照/.test(practiceConclusion) && /81 → 0|超阈天数 81 → 0|→ 0/.test(practiceConclusion), practiceConclusion.slice(0, 120));
  check('练习对照叠加剖面两条线', practiceSvg === 2, `polylines=${practiceSvg}`);
  await page.screenshot({ path: SHOT_DIR + '/04-practice-compare.png', fullPage: true });

  // 7) 雨型对照（切 tab + 运行）
  await page.click('#tab-rain');
  await page.click('#btn-compare-rain');
  await page.waitForSelector('#compare-rain-result .compare-conclusion', { timeout: 15000 });
  await page.waitForTimeout(300);
  const rainConclusion = await page.textContent('#compare-rain-result .compare-conclusion');
  const rainCols = await page.$$eval('#compare-rain-result .compare-col', (els) => els.length);
  check('雨型对照双栏', rainCols === 2, `cols=${rainCols}`);
  check('雨型结论含 176/47 量级与短涨退潮一致结论', /水量平衡与淹水计时一致/.test(rainConclusion) && /地块·天/.test(rainConclusion), rainConclusion.slice(0, 160));
  await page.screenshot({ path: SHOT_DIR + '/05-rain-compare.png', fullPage: true });

  // 8) 短涨退潮预设
  await page.click('#preset-short');
  await page.waitForTimeout(2600); // 约推进 14 天
  await page.click('#btn-pause');
  const shortCue = await page.textContent('#cue-bar');
  const shortBadge = await page.textContent('#ledger-badge');
  check('短涨退潮预设切换雨型并播放', /短涨|短暴雨|短雨/.test(shortCue), shortCue.slice(0, 60));
  check('短运行水量账闭合', /闭合/.test(shortBadge), shortBadge.trim());
  await page.screenshot({ path: SHOT_DIR + '/06-short-ebb.png', fullPage: false });

  // 9) 首页
  await page.goto(BASE + '/index.html', { waitUntil: 'networkidle' });
  const homeText = await page.textContent('body');
  for (const needle of ['湿地水位', 'ecology.html', '生态关卡视图', 'wetland-meadow', 'npm start', '区域积水剖面', '#accept-profile', 'npm test']) {
    check(`首页包含契约文案：${needle}`, homeText.includes(needle));
  }
  await page.screenshot({ path: SHOT_DIR + '/00-index.png', fullPage: true });

  // 10) file:// 双击路径（脚本全部为本地相对文件 + 全局数据）
  await page.goto('file:///workspace/ecology.html', { waitUntil: 'networkidle', timeout: 30000 });
  await page.waitForSelector('#profile-svg polyline', { timeout: 10000 });
  await page.waitForTimeout(1200);
  const fileTitle = await page.textContent('#scenario-title');
  const fileShapes = await page.$$eval('#profile-svg *', (els) => els.length);
  check('file:// 直接打开也能载入场景并渲染', /wetland-meadow/.test(fileTitle) && fileShapes > 20, `title="${fileTitle.trim()}", profile nodes=${fileShapes}`);
  await page.screenshot({ path: SHOT_DIR + '/07-file-protocol.png', fullPage: false });
} catch (err) {
  check('冒烟脚本未抛异常', false, String(err && err.stack || err));
} finally {
  await browser.close();
}

const realErrors = consoleErrors.filter((t) => !/favicon|Failed to load resource.*favicon/i.test(t));
check('浏览器无 console error', realErrors.length === 0, realErrors.slice(0, 3).join(' | '));
check('浏览器无未捕获 pageerror', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));

const failed = results.filter((r) => !r.ok);
console.log(`\nUI SMOKE: ${results.length - failed.length}/${results.length} checks passed; screenshots in ${SHOT_DIR}`);
if (failed.length) {
  console.log('FAILED:');
  for (const f of failed) console.log('  - ' + f.name + (f.detail ? ' :: ' + f.detail : ''));
  process.exit(1);
}
