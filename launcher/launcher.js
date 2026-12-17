// Launcher：常驻进程，本身不随发布包更新。
// 职责：
//   1. 从 runtime/releases/<版本>/ 启动当前版本的 Node 应用（子进程）
//   2. 收到子进程的 "update" 请求后：从共享目录复制 zip -> 解压到新版本目录 -> 停旧进程 -> 启新进程
//   3. 新版本健康检查失败时自动回滚到上一个版本
// 每个版本都在独立目录，正在运行的文件永远不会被覆盖，所以不存在 Windows 文件锁问题。

'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { fork, execFile } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const RUNTIME = path.join(ROOT, 'runtime');
const RELEASES = path.join(RUNTIME, 'releases');
const STAGING = path.join(RUNTIME, 'staging');
const CURRENT_FILE = path.join(RUNTIME, 'current.json');
const STATUS_FILE = path.join(RUNTIME, 'status.json');
const VERSION_RE = /^\d+\.\d+\.\d+$/;

const config = loadConfig();
const SHARE = path.resolve(ROOT, config.releaseShare);
const PORT = Number(process.env.PORT || config.port || 3001);

let child = null;
let childVersion = null;
let stopping = false;
let updating = false;

function loadConfig() {
  const defaults = { releaseShare: './sample-releases', port: 3001, keepVersions: 5, healthTimeoutSeconds: 30 };
  for (const name of ['config.json', 'config.example.json']) {
    const file = path.join(ROOT, name);
    if (fs.existsSync(file)) return { ...defaults, ...readJson(file) };
  }
  return defaults;
}

function readJson(file) {
  // PowerShell 5.1 写 UTF8 时会带 BOM，这里去掉
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

function log(...args) {
  console.log(new Date().toISOString(), '[launcher]', ...args);
}

function setStatus(obj) {
  writeJson(STATUS_FILE, { ...obj, time: new Date().toISOString() });
  log('status:', obj.state, obj.message || '');
}

function compareVersions(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

function isInstalled(version) {
  return fs.existsSync(path.join(RELEASES, version, 'version.json'));
}

function shareVersions() {
  if (!fs.existsSync(SHARE)) return [];
  return fs.readdirSync(SHARE)
    .map((f) => /^webapp-(\d+\.\d+\.\d+)\.zip$/.exec(f))
    .filter(Boolean)
    .map((m) => m[1])
    .sort(compareVersions);
}

function extractZip(zip, dest) {
  return new Promise((resolve, reject) => {
    const done = (err, stdout, stderr) => (err ? reject(new Error(stderr || err.message)) : resolve());
    if (process.platform === 'win32') {
      const q = (s) => s.replace(/'/g, "''");
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `Expand-Archive -LiteralPath '${q(zip)}' -DestinationPath '${q(dest)}' -Force`], done);
    } else {
      execFile('unzip', ['-q', '-o', zip, '-d', dest], done);
    }
  });
}

// 从共享目录安装一个版本到 runtime/releases/<version>（已安装则跳过）
async function installRelease(version) {
  if (isInstalled(version)) return;
  const src = path.join(SHARE, `webapp-${version}.zip`);
  if (!fs.existsSync(src)) throw new Error(`共享目录中找不到 ${src}`);

  fs.mkdirSync(STAGING, { recursive: true });
  const localZip = path.join(STAGING, `webapp-${version}.zip`);
  fs.copyFileSync(src, localZip); // 先复制到本地，避免网络中断时解压出半个包

  const tmpDir = path.join(RELEASES, `${version}.tmp-${Date.now()}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  try {
    await extractZip(localZip, tmpDir);
    const info = readJson(path.join(tmpDir, 'version.json'));
    if (info.version !== version) throw new Error(`包内 version.json 是 ${info.version}，文件名是 ${version}`);
    if (!fs.existsSync(path.join(tmpDir, 'server', 'index.js'))) throw new Error('包内缺少 server/index.js');
    fs.renameSync(tmpDir, path.join(RELEASES, version));
  } catch (err) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  } finally {
    fs.rmSync(localZip, { force: true });
  }
}

function startApp(version) {
  const dir = path.join(RELEASES, version);
  log(`启动版本 ${version}`);
  stopping = false;
  childVersion = version;
  child = fork(path.join(dir, 'server', 'index.js'), [], {
    cwd: dir,
    env: { ...process.env, PORT: String(PORT), RUNTIME_DIR: RUNTIME, RELEASE_SHARE: SHARE },
  });
  const me = child;
  child.on('message', (msg) => {
    if (msg && msg.type === 'update') handleUpdate(msg.version);
  });
  child.on('exit', (code, signal) => {
    if (child !== me) return;
    child = null;
    if (!stopping) {
      log(`应用意外退出 (code=${code}, signal=${signal})，2 秒后重启`);
      setTimeout(() => { if (!child && !updating) startApp(childVersion); }, 2000);
    }
  });
}

function stopApp() {
  return new Promise((resolve) => {
    if (!child) return resolve();
    stopping = true;
    const c = child;
    const timer = setTimeout(() => c.kill('SIGKILL'), 5000);
    c.once('exit', () => { clearTimeout(timer); child = null; resolve(); });
    c.kill();
  });
}

function getVersionFromApp() {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: '/api/version', timeout: 2000 }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => { try { resolve(JSON.parse(body).version); } catch { resolve(null); } });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

async function waitHealthy(version) {
  const deadline = Date.now() + config.healthTimeoutSeconds * 1000;
  while (Date.now() < deadline) {
    if (!child) return false; // 进程已经挂了
    if ((await getVersionFromApp()) === version) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

function cleanupOldVersions(keep) {
  const protect = new Set(keep);
  const installed = fs.readdirSync(RELEASES).filter((d) => VERSION_RE.test(d)).sort(compareVersions);
  const removable = installed.filter((v) => !protect.has(v));
  const excess = installed.length - config.keepVersions;
  for (const v of removable.slice(0, Math.max(0, excess))) {
    log(`清理旧版本 ${v}`);
    fs.rmSync(path.join(RELEASES, v), { recursive: true, force: true });
  }
}

async function handleUpdate(version) {
  if (!VERSION_RE.test(String(version))) return setStatus({ state: 'failed', message: `版本号不合法: ${version}` });
  if (updating) return log('已有更新在进行，忽略本次请求');
  if (version === childVersion) return setStatus({ state: 'success', from: version, target: version, message: '已经是该版本' });

  updating = true;
  const from = childVersion;
  try {
    setStatus({ state: 'installing', from, target: version, message: '正在从共享目录复制并解压' });
    await installRelease(version);

    setStatus({ state: 'switching', from, target: version, message: '正在重启应用' });
    await stopApp();
    startApp(version);

    if (await waitHealthy(version)) {
      writeJson(CURRENT_FILE, { version, previous: from, switchedAt: new Date().toISOString() });
      setStatus({ state: 'success', from, target: version, message: `已更新到 ${version}` });
      cleanupOldVersions([version, from]);
    } else {
      log(`新版本 ${version} 健康检查失败，回滚到 ${from}`);
      await stopApp();
      startApp(from);
      setStatus({ state: 'rolledBack', from, target: version, message: `新版本 ${version} 启动失败，已回滚到 ${from}` });
    }
  } catch (err) {
    log('更新失败:', err);
    setStatus({ state: 'failed', from, target: version, message: err.message });
    if (!child && from) startApp(from);
  } finally {
    updating = false;
  }
}

async function main() {
  fs.mkdirSync(RELEASES, { recursive: true });
  log(`发布包共享目录: ${SHARE}`);
  log(`应用端口: ${PORT}`);

  let version = fs.existsSync(CURRENT_FILE) ? readJson(CURRENT_FILE).version : null;
  if (!version || !isInstalled(version)) {
    // 第一次运行：自动安装共享目录里最新的版本
    const latest = shareVersions().pop();
    if (!latest) {
      log(`共享目录里没有 webapp-x.y.z.zip，请先生成发布包。`);
      process.exit(1);
    }
    log(`首次运行，安装最新版本 ${latest}`);
    await installRelease(latest);
    version = latest;
    writeJson(CURRENT_FILE, { version, previous: null, switchedAt: new Date().toISOString() });
  }
  startApp(version);
}

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => { await stopApp(); process.exit(0); });
}

main().catch((err) => { log('启动失败:', err); process.exit(1); });
