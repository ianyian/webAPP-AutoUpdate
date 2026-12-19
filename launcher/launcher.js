// Launcher：常驻进程，本身不随发布包更新。
// 职责：
//   1. 从 runtime/releases/<版本>/ 启动当前版本的 Node 应用（子进程）
//   2. 收到子进程的 "update" 请求后：从共享目录复制 zip -> 解压到新版本目录 -> 停旧进程 -> 启新进程
//   3. 新版本健康检查失败时自动回滚到上一个版本
//   4. 切换版本时，把 data/protected-files.json 里列出的文件/文件夹从旧版本复制到新版本（Admin 页面勾选“保护”）
//   5. 收到 "restart" 请求后：重启当前版本（改了 configuration.json 等数据后用，不需要服务器管理员）
// 每个版本都在独立目录，正在运行的文件永远不会被覆盖，所以不存在 Windows 文件锁问题。

'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const { fork, execFile } = require('child_process');

// 用法: node launcher/launcher.js [配置文件]
//   不带参数时读取 config.json（没有则读 config.example.json）。
//   一台服务器可以跑多个 launcher，每个应用一个配置文件（不同端口、不同 runtimeDir、不同 packagePrefix）。
const ROOT = path.resolve(__dirname, '..');
const VERSION_RE = /^\d+\.\d+\.\d+$/;

var CONFIG_FILE = null; // 实际读取的配置文件（绝对路径），传给应用，Admin 页面可以编辑它（var：loadConfig 在下面定义前就会调用）
const config = loadConfig(process.argv[2]);
const PREFIX = config.packagePrefix;
// releaseShare 为空表示还没有配置发布包目录：launcher 照常启动已安装的版本，只是没有新包可装。
const SHARE = typeof config.releaseShare === 'string' && config.releaseShare.trim()
  ? path.resolve(ROOT, config.releaseShare.trim()) : null;
const WAIT_FOR_PACKAGE_SECONDS = 30;
const PORT = Number(process.env.PORT || config.port || 3001);
const RUNTIME = path.resolve(ROOT, config.runtimeDir);
const RELEASES = path.join(RUNTIME, 'releases');
const STAGING = path.join(RUNTIME, 'staging');
// 跨版本保留的数据目录（配置文件等），不会随版本切换丢失。可在配置里用 dataDir 指定，默认 <runtimeDir>/data
const DATA_DIR = config.dataDir ? path.resolve(ROOT, config.dataDir) : path.join(RUNTIME, 'data');
const CURRENT_FILE = path.join(RUNTIME, 'current.json');
const STATUS_FILE = path.join(RUNTIME, 'status.json');
const ZIP_RE = new RegExp(`^${PREFIX.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(\\d+\\.\\d+\\.\\d+)\\.zip$`);

let child = null;
let childVersion = null;
let stopping = false;
let updating = false;

function loadConfig(file) {
  const defaults = {
    packagePrefix: 'webapp', releaseShare: './sample-releases', runtimeDir: './runtime',
    port: 3001, keepVersions: 5, healthTimeoutSeconds: 30,
  };
  const candidates = file ? [path.resolve(file)] : ['config.json', 'config.example.json'].map((n) => path.join(ROOT, n));
  for (const f of candidates) {
    if (fs.existsSync(f)) { CONFIG_FILE = f; return { ...defaults, ...readJson(f) }; }
  }
  if (file) throw new Error(`找不到配置文件 ${file}`);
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
  if (!SHARE || !fs.existsSync(SHARE)) return [];
  return fs.readdirSync(SHARE)
    .map((f) => ZIP_RE.exec(f))
    .filter(Boolean)
    .map((m) => m[1])
    .sort(compareVersions);
}

function run(cmd, args) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) =>
      (err ? reject(new Error(stderr || err.message)) : resolve()));
  });
}

async function extractZip(zip, dest) {
  if (process.platform !== 'win32') return run('unzip', ['-q', '-o', zip, '-d', dest]);
  // Windows 10 / Server 2019 起自带 tar.exe，解压含 node_modules 的大包比 Expand-Archive 快很多
  const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  if (fs.existsSync(tar)) return run(tar, ['-xf', zip, '-C', dest]);
  const q = (s) => s.replace(/'/g, "''");
  return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `Expand-Archive -LiteralPath '${q(zip)}' -DestinationPath '${q(dest)}' -Force`]);
}

function entryOf(dir) {
  // 发布包的 version.json 可以用 "entry" 指定启动文件，默认 server/index.js
  const info = readJson(path.join(dir, 'version.json'));
  return path.join(dir, info.entry || path.join('server', 'index.js'));
}

// 从共享目录安装一个版本到 runtime/releases/<version>（已安装则跳过）
async function installRelease(version) {
  if (isInstalled(version)) return;
  if (!SHARE) throw new Error('没有配置发布包目录 (配置文件里的 releaseShare 为空)');
  const src = path.join(SHARE, `${PREFIX}-${version}.zip`);
  if (!fs.existsSync(src)) throw new Error(`共享目录中找不到 ${src}`);

  fs.mkdirSync(STAGING, { recursive: true });
  const localZip = path.join(STAGING, `${PREFIX}-${version}.zip`);
  fs.copyFileSync(src, localZip); // 先复制到本地，避免网络中断时解压出半个包

  const tmpDir = path.join(RELEASES, `${version}.tmp-${Date.now()}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  try {
    await extractZip(localZip, tmpDir);
    const info = readJson(path.join(tmpDir, 'version.json'));
    if (info.version !== version) throw new Error(`包内 version.json 是 ${info.version}，文件名是 ${version}`);
    if (!fs.existsSync(entryOf(tmpDir))) throw new Error(`包内缺少启动文件 ${info.entry || 'server/index.js'}`);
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
  fs.mkdirSync(DATA_DIR, { recursive: true });
  child = fork(entryOf(dir), [], {
    cwd: dir,
    env: {
      ...process.env, HOST: process.env.HOST || '127.0.0.1', PORT: String(PORT), RUNTIME_DIR: RUNTIME, RELEASE_SHARE: SHARE || '',
      PACKAGE_PREFIX: PREFIX, APP_DATA_DIR: DATA_DIR,
      // 告诉应用这个 launcher 支持哪些请求（旧 launcher 没有这个变量）
      LAUNCHER_CAPABILITIES: 'update,restart,restart-launcher',
      LAUNCHER_CONFIG: CONFIG_FILE || '',
    },
  });
  const me = child;
  child.on('message', (msg) => {
    if (msg && msg.type === 'update') handleUpdate(msg.version);
    if (msg && msg.type === 'restart') handleRestart(msg.id);
    if (msg && msg.type === 'restart-launcher') restartLauncher(msg.id);
  });
  child.on('exit', (code, signal) => {
    if (child !== me) return;
    child = null;
    if (!stopping) {
      log(`应用意外退出 (code=${code}, signal=${signal})，2 秒后重启`);
      setTimeout(() => { if (!child && !updating && !shuttingDown) startApp(childVersion); }, 2000);
    }
  });
}

// 结束子进程及它启动的所有进程（例如 SQL 检查用的 powershell.exe）。
// Windows 上 child.kill() 只结束 node 本身，留下的孙进程还占着服务的输出管道，Windows 服务就一直停不下来。
function killTree(c) {
  if (!c || c.exitCode !== null || c.signalCode !== null) return;
  if (process.platform === 'win32') {
    const taskkill = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');
    execFile(taskkill, ['/F', '/T', '/PID', String(c.pid)], { windowsHide: true }, () => {});
  } else {
    c.kill('SIGKILL');
  }
}

function stopApp() {
  return new Promise((resolve) => {
    if (!child) return resolve();
    stopping = true;
    const c = child;
    if (c.exitCode !== null || c.signalCode !== null) { child = null; return resolve(); }
    const timer = setTimeout(() => killTree(c), 5000);
    c.once('exit', () => { clearTimeout(timer); child = null; resolve(); });
    if (process.platform === 'win32') killTree(c); // Windows 没有温和的 SIGTERM，直接结束整棵进程树
    else c.kill();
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
    carryProtectedFiles(from, version);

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

// 只重启应用子进程（同一版本），launcher 和 Windows 服务本身不动。
// 应用启动时重新读取 data 目录里的 configuration.json，所以改了配置或监控文件夹后点一下就生效。
async function handleRestart(id) {
  const requestId = typeof id === 'string' ? id.slice(0, 64) : null;
  if (updating) return log('正在更新或重启，忽略本次重启请求');
  if (!childVersion) return;
  updating = true;
  const version = childVersion;
  try {
    setStatus({ state: 'restarting', action: 'restart', id: requestId, from: version, target: version, message: '正在重启应用' });
    await stopApp();
    startApp(version);
    if (await waitHealthy(version)) {
      setStatus({ state: 'success', action: 'restart', id: requestId, from: version, target: version, message: `已重启 ${version}` });
    } else {
      setStatus({ state: 'failed', action: 'restart', id: requestId, from: version, target: version,
        message: `重启后 ${config.healthTimeoutSeconds} 秒内没有响应，请查看服务日志` });
      if (!child) startApp(version); // 进程已退出：继续按“意外退出”的方式尝试启动
    }
  } catch (err) {
    log('重启失败:', err);
    setStatus({ state: 'failed', action: 'restart', id: requestId, from: version, target: version, message: err.message });
    if (!child) startApp(version);
  } finally {
    updating = false;
  }
}

// Admin 页面勾选“保护”的文件（相对于版本目录），切换版本时从旧版本复制过去，覆盖发布包里的同名文件。
// 列表在 <dataDir>/protected-files.json，例如 { "paths": ["sql-server.ps1", "dist/logo.png"] }
function carryProtectedFiles(fromVersion, toVersion) {
  const listFile = path.join(DATA_DIR, 'protected-files.json');
  if (!fromVersion || fromVersion === toVersion || !fs.existsSync(listFile)) return;
  let paths = [];
  try { paths = readJson(listFile).paths || []; } catch (err) { log('protected-files.json 读取失败，跳过:', err.message); return; }
  const fromDir = path.join(RELEASES, fromVersion);
  const toDir = path.join(RELEASES, toVersion);
  for (const rel of paths) {
    if (typeof rel !== 'string' || !rel || rel.split(/[\\/]/).some((p) => p === '..' || p === '') || path.isAbsolute(rel)) continue;
    const src = path.join(fromDir, rel);
    if (!fs.existsSync(src)) { log(`受保护的 ${rel} 在 ${fromVersion} 里不存在，跳过`); continue; }
    fs.cpSync(src, path.join(toDir, rel), { recursive: true, force: true });
    log(`保留受保护的 ${rel}（${fromVersion} -> ${toVersion}）`);
  }
}

// launcher 自己的配置文件（端口、发布包目录等）只在启动时读取，改了以后要重启 launcher。
// 做法：停掉应用后退出，由 Windows 服务 (NSSM, AppExit Default Restart) 在几秒后重新启动 launcher。
// 手动在命令行运行 launcher 时，退出后不会自动启动，需要再运行一次。
async function restartLauncher(id) {
  if (updating) return log('正在更新或重启，忽略本次重启请求');
  updating = true;
  const requestId = typeof id === 'string' ? id.slice(0, 64) : null;
  setStatus({ state: 'restarting', action: 'restart-launcher', id: requestId, from: childVersion, target: childVersion,
    message: '重启 launcher（重新读取配置文件），由 Windows 服务重新启动' });
  await stopApp();
  log('launcher 退出，等待服务重新启动');
  process.exit(3);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForFirstPackage() {
  let warned = false;
  for (;;) {
    const latest = shareVersions().pop();
    if (latest) return latest;
    if (!warned) {
      if (!SHARE) log(`还没有配置发布包目录：在配置文件里设置 releaseShare，然后重启服务。`);
      else if (!fs.existsSync(SHARE)) log(`读不到发布包目录 ${SHARE}（不存在或没有权限），每 ${WAIT_FOR_PACKAGE_SECONDS} 秒重试。`);
      else log(`发布包目录里还没有 ${PREFIX}-x.y.z.zip，每 ${WAIT_FOR_PACKAGE_SECONDS} 秒重试。`);
      warned = true;
    }
    await sleep(WAIT_FOR_PACKAGE_SECONDS * 1000);
  }
}

async function main() {
  fs.mkdirSync(RELEASES, { recursive: true });
  log(`应用: ${PREFIX}  运行目录: ${RUNTIME}`);
  log(`发布包共享目录: ${SHARE || '(未配置，配置文件里的 releaseShare 为空)'}`);
  log(`应用端口: ${PORT}`);

  let version = fs.existsSync(CURRENT_FILE) ? readJson(CURRENT_FILE).version : null;
  if (!version || !isInstalled(version)) {
    // 第一次运行：自动安装共享目录里最新的版本
    // 没有可用的包时不退出（否则 Windows 服务会不停重启），每 30 秒再看一次共享目录。
    const latest = await waitForFirstPackage();
    log(`首次运行，安装最新版本 ${latest}`);
    await installRelease(latest);
    version = latest;
    writeJson(CURRENT_FILE, { version, previous: null, switchedAt: new Date().toISOString() });
  }
  startApp(version);
}

// 服务停止 (NSSM 发 Ctrl+C) 或 Ctrl+Break 时：结束应用再退出；无论如何 10 秒内退出，不让服务卡在"正在停止"。
let shuttingDown = false;
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) {
  process.on(sig, async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    stopping = true;
    log(`收到 ${sig}，停止应用`);
    setTimeout(() => process.exit(0), 10000).unref();
    await stopApp();
    process.exit(0);
  });
}

main().catch((err) => { log('启动失败:', err); process.exit(1); });
