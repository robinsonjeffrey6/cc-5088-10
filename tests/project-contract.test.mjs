// 项目交付契约断言：首页说明、生态关卡视图、验收剖面标记与静态资源装载。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const read = (rel) => readFileSync(join(root, rel), 'utf8');

test('项目首页 index.html：注明如何打开生态关卡视图并载入 wetland-meadow 场景', () => {
  const home = read('index.html');
  assert.match(home, /湿地水位/, '首页应说明项目主题');
  assert.match(home, /ecology\.html/, '首页应链接/指明生态关卡视图 ecology.html');
  assert.match(home, /生态关卡视图/, '首页应出现“生态关卡视图”名称');
  assert.match(home, /wetland-meadow/, '首页应注明要载入的场景 id');
  assert.match(home, /npm start|python3 -m http\.server|双击/, '首页应给出可操作的打开方式（本地服务或直接双击）');
  assert.match(home, /区域积水剖面/, '首页验收指引应提到区域积水剖面');
  assert.match(home, /accept-profile/, '首页应链接到剖面验收锚点 #accept-profile');
  assert.match(home, /npm test|node --test/, '首页应说明独立断言的运行方式');
});

test('生态关卡视图 ecology.html：标记验收剖面区域并装载全部脚本', () => {
  const page = read('ecology.html');
  assert.match(page, /id="accept-profile"/, '区域积水剖面面板必须带 id="accept-profile"');
  assert.match(page, /验收[^<]*区域\s*A|验收点\s*A|验收区域/, '剖面面板应有可见的验收标记（验收区域 A）');
  assert.match(page, /区域积水剖面/, '界面应出现“区域积水剖面”标题');
  // 练习小样：同终点水位 / 异淹水历程 / 撤销改渠 / 旧存档短涨水
  assert.match(page, /id="accept-mini"/, '练习小样面板必须带 id="accept-mini"');
  assert.match(page, /验收区域\s*D|练习小样/, '界面应有练习小样的可见验收标记');
  for (const id of [
    'mini-svg', 'mini-tabs', 'mini-attribution', 'mini-table-body',
    'mini-soak-body', 'btn-mini-regress', 'btn-mini-rechannel', 'btn-mini-archive'
  ]) {
    assert.match(page, new RegExp(`id="${id}"`), `缺少小样界面元素 #${id}`);
  }
  for (const script of [
    'js/wetland-hydrology.js',
    'js/wetland-flood.js',
    'js/wetland-habitat.js',
    'js/wetland-core.js',
    'js/reference-profile.js',
    'js/scenario-data.js',
    'js/reference-data.js',
    'js/mini-scenario-data.js',
    'js/ecology-app.js'
  ]) {
    assert.ok(page.includes(`src="${script}"`), `ecology.html 应装载 ${script}`);
  }
  // 拆分后的三层必须先于门面装载
  const order = ['js/wetland-hydrology.js', 'js/wetland-flood.js', 'js/wetland-habitat.js', 'js/wetland-core.js']
    .map((s) => page.indexOf(`src="${s}"`));
  assert.ok(order.every((i) => i >= 0), '三层与门面都应装载');
  assert.deepEqual([...order].sort((a, b) => a - b), order, '必须先装载三层，再装载 wetland-core.js');
  // 关键控件钩子
  for (const id of [
    'btn-play', 'btn-pause', 'btn-step', 'plan-select', 'solver-select',
    'gate-slider', 'map-svg', 'profile-svg', 'season-tabs',
    'ledger-body', 'habitat-body', 'btn-compare-practice', 'btn-compare-rain'
  ]) {
    assert.match(page, new RegExp(`id="${id}"`), `缺少界面元素 #${id}`);
  }
});

test('首页与契约同步记录分层模块、小样素材与断言数量', () => {
  const home = read('index.html');
  for (const rel of ['js/wetland-hydrology.js', 'js/wetland-flood.js', 'js/wetland-habitat.js']) {
    assert.ok(home.includes(rel), `首页应说明拆分模块 ${rel}`);
  }
  assert.match(home, /accept-mini/, '首页应链接练习小样锚点 #accept-mini');
  assert.match(home, /layered\.test\.mjs/, '首页应提到分层断言 tests/layered.test.mjs');
  assert.match(home, /26\/26/, '首页应记录当前断言总数');
  assert.match(home, /build:mini/, '首页应说明小样重建命令');
});

test('样式与场景/参照文件齐备', () => {
  for (const rel of [
    'css/app.css',
    'scenarios/wetland-meadow.json',
    'scenarios/reference-profile.json',
    'js/wetland-core.js',
    'js/wetland-hydrology.js',
    'js/wetland-flood.js',
    'js/wetland-habitat.js',
    'js/reference-profile.js',
    'js/ecology-app.js',
    'js/mini-scenario-data.js',
    'scenarios/mini-equal-level.json',
    'scenarios/mini-equal-level-annotations.json',
    'tools/build-mini.mjs',
    'tools/annotate-mini.mjs',
    'tools/serve.mjs'
  ]) {
    assert.ok(existsSync(join(root, rel)), `缺少文件 ${rel}`);
  }
});
