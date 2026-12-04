// 零依赖静态文件服务器：node tools/serve.mjs [port]
// 用于以 http:// 方式打开生态关卡视图（直接双击 ecology.html 也可，场景数据已打包为脚本）。
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, normalize, extname } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const port = Number(process.argv[2] || process.env.PORT || 8080);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${port}`);
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === '/') pathname = '/index.html';
    const filePath = normalize(join(root, pathname));
    if (!filePath.startsWith(root)) {
      res.writeHead(403); res.end('Forbidden'); return;
    }
    const data = await readFile(filePath);
    res.writeHead(200, { 'Content-Type': MIME[extname(filePath)] || 'application/octet-stream' });
    res.end(data);
  } catch (err) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found: ' + req.url);
  }
});

server.listen(port, '127.0.0.1', () => {
  console.log('湿地水位项目静态服务器已启动：');
  console.log('  项目首页：      http://127.0.0.1:' + port + '/');
  console.log('  生态关卡视图：  http://127.0.0.1:' + port + '/ecology.html');
  console.log('  验收剖面锚点：  http://127.0.0.1:' + port + '/ecology.html#accept-profile');
  console.log('按 Ctrl+C 停止。');
});
