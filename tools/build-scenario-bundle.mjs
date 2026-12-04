// 将 scenarios/wetland-meadow.json 打包为 js/scenario-data.js（浏览器 file:// 也可用 <script> 加载）
// 用法：node tools/build-scenario-bundle.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const src = join(root, 'scenarios', 'wetland-meadow.json');
const dst = join(root, 'js', 'scenario-data.js');

const data = JSON.parse(readFileSync(src, 'utf8'));
const banner = '// 自动生成自 scenarios/wetland-meadow.json（npm run build:scenario），请勿手改\n';
const body = `${banner}(function (global) {
  const data = ${JSON.stringify(data, null, 2)};
  if (typeof module === 'object' && module.exports) module.exports = data;
  if (global) global.WetlandScenario = data;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : this));
`;
writeFileSync(dst, body, 'utf8');
console.log('wrote ' + dst + ' (' + (body.length / 1024).toFixed(1) + ' KB), scenario=' + data.id);
