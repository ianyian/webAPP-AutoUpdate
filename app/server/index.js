// 应用后端：只用 Node 内置模块，发布包里不需要 node_modules。
// 发布包结构:  version.json / server/index.js / client/(React 构建产物)
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');

const PKG_ROOT = path.resolve(__dirname, '..');
const CLIENT_DIR = path.join(PKG_ROOT, 'client');
const PORT = Number(process.env.PORT || 3001);
const RUNTIME = process.env.RUNTIME_DIR || path.join(PKG_ROOT, 'runtime');
const SHARE = process.env.RELEASE_SHARE || path.join(PKG_ROOT, '..', 'sample-releases');
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const PREFIX = process.env.PACKAGE_PREFIX || 'webapp';
const STARTED_AT = new Date().toISOString();

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const VERSION_INFO = readJson(path.join(PKG_ROOT, 'version.json'));

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function compareVersions(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function listReleases() {
  const installedDir = path.join(RUNTIME, 'releases');
  const installed = fs.existsSync(installedDir) ? fs.readdirSync(installedDir).filter((d) => VERSION_RE.test(d)) : [];
  let shareError = null;
  let files = [];
  try {
    files = fs.readdirSync(SHARE);
  } catch (err) {
    shareError = `无法读取共享目录 ${SHARE}: ${err.message}`;
  }
  const map = new Map();
  for (const f of files) {
    const m = f.startsWith(`${PREFIX}-`) && /^(\d+\.\d+\.\d+)\.zip$/.exec(f.slice(PREFIX.length + 1));
    if (!m) continue;
    const st = fs.statSync(path.join(SHARE, f));
    map.set(m[1], { version: m[1], file: f, size: st.size, modified: st.mtime.toISOString(), onShare: true });
  }
  for (const v of installed) if (!map.has(v)) map.set(v, { version: v, onShare: false });
  const releases = [...map.values()]
    .map((r) => ({ ...r, installed: installed.includes(r.version), current: r.version === VERSION_INFO.version }))
    .sort((a, b) => compareVersions(b.version, a.version));
  return { share: SHARE, shareError, current: VERSION_INFO.version, latest: (releases.find((r) => r.onShare) || {}).version, releases };
}

function readBody(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 1e4) req.destroy(); });
    req.on('end', () => { try { resolve(body ? JSON.parse(body) : {}); } catch { resolve({}); } });
  });
}

async function handleApi(req, res, url) {
  if (url.pathname === '/api/version') {
    return sendJson(res, 200, { ...VERSION_INFO, pid: process.pid, startedAt: STARTED_AT });
  }
  if (url.pathname === '/api/releases') {
    return sendJson(res, 200, listReleases());
  }
  if (url.pathname === '/api/update-status') {
    const file = path.join(RUNTIME, 'status.json');
    return sendJson(res, 200, fs.existsSync(file) ? readJson(file) : { state: 'idle' });
  }
  if (url.pathname === '/api/update' && req.method === 'POST') {
    const body = await readBody(req);
    const info = listReleases();
    const version = body.version || info.latest;
    const rel = info.releases.find((r) => r.version === version);
    if (!VERSION_RE.test(String(version)) || !rel) return sendJson(res, 400, { error: `找不到版本 ${version}` });
    if (!process.send) return sendJson(res, 500, { error: '应用不是由 launcher 启动的，无法自动更新' });
    process.send({ type: 'update', version });
    return sendJson(res, 202, { accepted: true, version });
  }
  return sendJson(res, 404, { error: 'not found' });
}

function serveStatic(req, res, url) {
  let rel = decodeURIComponent(url.pathname);
  let file = path.join(CLIENT_DIR, rel);
  if (!file.startsWith(CLIENT_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    file = path.join(CLIENT_DIR, 'index.html'); // SPA: /admin 等路由都返回 index.html
  }
  const isIndex = file.endsWith('index.html');
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file)] || 'application/octet-stream',
    // index.html 不缓存，这样更新后浏览器一定拿到新版本；assets 文件名带 hash，可以长缓存
    'Cache-Control': isIndex ? 'no-cache, no-store' : 'public, max-age=31536000, immutable',
  });
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname.startsWith('/api/') ? handleApi(req, res, url) : serveStatic(req, res, url);
  Promise.resolve(p).catch((err) => sendJson(res, 500, { error: err.message }));
});

server.listen(PORT, () => {
  console.log(`[app ${VERSION_INFO.version}] listening on http://localhost:${PORT} (pid ${process.pid})`);
});

process.on('SIGTERM', () => server.close(() => process.exit(0)));
