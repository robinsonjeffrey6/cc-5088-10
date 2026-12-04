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
  for (const script of [
    'js/wetland-core.js',
    'js/reference-profile.js',
    'js/scenario-data.js',
    'js/reference-data.js',
    'js/ecology-app.js'
  ]) {
    assert.ok(page.includes(`src="${script}"`), `ecology.html 应装载 ${script}`);
  }
  // 关键控件钩子
  for (const id of [
    'btn-play', 'btn-pause', 'btn-step', 'plan-select', 'solver-select',
    'gate-slider', 'map-svg', 'profile-svg', 'season-tabs',
    'ledger-body', 'habitat-body', 'btn-compare-practice', 'btn-compare-rain'
  ]) {
    assert.match(page, new RegExp(`id="${id}"`), `缺少界面元素 #${id}`);
  }
});

test('样式与场景/参照文件齐备', () => {
  for (const rel of [
    'css/app.css',
    'scenarios/wetland-meadow.json',
    'scenarios/reference-profile.json',
    'js/wetland-core.js',
    'js/reference-profile.js',
    'js/ecology-app.js',
    'tools/serve.mjs'
  ]) {
    assert.ok(existsSync(join(root, rel)), `缺少文件 ${rel}`);
  }
});
