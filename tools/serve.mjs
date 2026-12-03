// 零依赖静态服务器：node tools/serve.mjs --port 8123 [--open]
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join, normalize, extname, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
let port = 8123;
let wantOpen = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--port') port = Number(args[++i]) || 8123;
  if (args[i] === '--open') wantOpen = true;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
};

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://127.0.0.1:${port}`);
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === '/') pathname = '/index.html';
    const filePath = normalize(join(root, pathname));
    if (!filePath.startsWith(root)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    if (!existsSync(filePath)) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found: ' + pathname);
      return;
    }
    const st = await stat(filePath);
    if (st.isDirectory()) {
      const idx = join(filePath, 'index.html');
      if (existsSync(idx)) {
        const data = await readFile(idx);
        res.writeHead(200, { 'Content-Type': MIME['.html'] });
        res.end(data);
        return;
      }
      res.writeHead(403);
      res.end('Directory listing disabled');
      return;
    }
    const data = await readFile(filePath);
    res.writeHead(200, {
      'Content-Type': MIME[extname(filePath)] ?? 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  } catch (err) {
    res.writeHead(500);
    res.end(String(err));
  }
});

server.listen(port, '127.0.0.1', () => {
  const url = `http://localhost:${port}/index.html`;
  console.log(`\n  传动比编辑台已启动`);
  console.log(`  五挡齿轮组场景 : ${url}#gearbox`);
  console.log(`  赛道试车台场景 : http://localhost:${port}/index.html#bench`);
  console.log(`  按 Ctrl+C 停止\n`);
  if (wantOpen) {
    const cmd = process.platform === 'win32' ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    const argsOpen = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
    try {
      spawn(cmd, argsOpen, { stdio: 'ignore', detached: true }).unref();
    } catch {
      /* 无桌面环境时忽略 */
    }
  }
});
