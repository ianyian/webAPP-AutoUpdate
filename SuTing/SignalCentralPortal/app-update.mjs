// Auto-update support for running under the launcher (../../launcher/launcher.js).
// - GET  /api/version                     version of the running package (launcher health check)
// - GET  /api/admin/app-update/releases   packages on the release share + installed versions
// - GET  /api/admin/app-update/status     progress of the last update (written by the launcher)
// - POST /api/admin/app-update            { version } -> asks the launcher to switch versions
// - POST /api/admin/app-update/restart    restarts the running version (after editing configuration.json, folders...)
// - POST /api/admin/app-update/restart-service  restarts the launcher too, so it re-reads its own config file
// - serves the built client (dist/) when it exists, so production needs no Vite server.
import express from 'express';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_DIR = dirname(fileURLToPath(import.meta.url));
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const STARTED_AT = new Date().toISOString();

// Repo folder with the fake test packages; used when not started by the launcher (npm run dev / npm start).
const SAMPLE_RELEASES = join(APP_DIR, '..', '..', 'sample-releases');
// Only the launcher sets RUNTIME_DIR. (process.send alone is not enough: 'node --watch' also gives the process an IPC channel.)
const isManaged = () => Boolean(process.env.RUNTIME_DIR) && typeof process.send === 'function';

const readJson = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

export function versionInfo() {
  const file = join(APP_DIR, 'version.json');
  if (!existsSync(file)) return { version: 'dev', notes: 'Development build (not started from a release package)' };
  const { version, builtAt, builtOn, notes } = readJson(file);
  return { version, builtAt, builtOn, notes };
}

export function compareVersions(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

export function listReleases({
  share = process.env.RELEASE_SHARE || (!process.env.RUNTIME_DIR && existsSync(SAMPLE_RELEASES) ? SAMPLE_RELEASES : undefined),
  runtimeDir = process.env.RUNTIME_DIR,
  prefix = process.env.PACKAGE_PREFIX || 'signalcentral',
  current = versionInfo().version
} = {}) {
  const installedDir = runtimeDir ? join(runtimeDir, 'releases') : null;
  const installed = installedDir && existsSync(installedDir)
    ? readdirSync(installedDir).filter(name => VERSION_RE.test(name)) : [];
  const byVersion = new Map();
  let shareError = null;
  if (!share) {
    shareError = runtimeDir
      ? 'Release folder is not configured. Set "releaseShare" in config.signalcentral.json (or run Install-SignalCentral.ps1 again), then restart the service.'
      : 'Release share is not configured. Start the application with the launcher.';
  }
  else {
    try {
      for (const file of readdirSync(share)) {
        if (!file.startsWith(`${prefix}-`) || !file.endsWith('.zip')) continue;
        const version = file.slice(prefix.length + 1, -4);
        if (!VERSION_RE.test(version)) continue;
        const info = statSync(join(share, file));
        byVersion.set(version, { version, file, size: info.size, modified: info.mtime.toISOString(), onShare: true });
      }
    } catch (error) {
      shareError = `Unable to read release share ${share}: ${error.message}`;
    }
  }
  for (const version of installed) if (!byVersion.has(version)) byVersion.set(version, { version, onShare: false });
  const releases = [...byVersion.values()]
    .map(release => ({ ...release, installed: installed.includes(release.version), current: release.version === current }))
    .sort((a, b) => compareVersions(b.version, a.version));
  return {
    share: share || null, shareError, current,
    latest: releases.find(release => release.onShare)?.version ?? null,
    managed: isManaged(),
    releases
  };
}

export function registerAppUpdate(app, { send = process.send?.bind(process), exit = code => process.exit(code) } = {}) {
  app.get('/api/version', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({ ...versionInfo(), pid: process.pid, startedAt: STARTED_AT });
  });

  app.get('/api/admin/app-update/releases', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json(listReleases());
  });

  app.get('/api/admin/app-update/status', (_req, res) => {
    res.set('Cache-Control', 'no-store');
    const file = process.env.RUNTIME_DIR && join(process.env.RUNTIME_DIR, 'status.json');
    try {
      res.json(file && existsSync(file) ? readJson(file) : { state: 'idle' });
    } catch (error) {
      res.status(500).json({ message: `Unable to read update status: ${error.message}` });
    }
  });

  app.post('/api/admin/app-update', (req, res) => {
    const info = listReleases();
    const version = req.body?.version ?? info.latest;
    if (typeof version !== 'string' || !VERSION_RE.test(version) || !info.releases.some(r => r.version === version)) {
      return res.status(400).json({ message: `Version ${version} is not available.` });
    }
    if (typeof send !== 'function' || !isManaged()) {
      return res.status(409).json({ message: 'The application was not started by the launcher, so it cannot update itself.' });
    }
    send({ type: 'update', version });
    res.status(202).json({ accepted: true, version });
  });

  // Restart only the application process; the launcher (Windows service) keeps running and starts it again,
  // and the app re-reads <APP_DATA_DIR>/configuration.json on start-up.
  app.post('/api/admin/app-update/restart', (_req, res) => {
    if (typeof send !== 'function' || !isManaged()) {
      return res.status(409).json({ message: 'The application was not started by the launcher, so it cannot restart itself. Stop it and start it again by hand.' });
    }
    const id = randomUUID();
    const capabilities = (process.env.LAUNCHER_CAPABILITIES || '').split(',');
    if (capabilities.includes('restart')) {
      send({ type: 'restart', id });
      return res.status(202).json({ accepted: true, id, startedAt: STARTED_AT });
    }
    // Older launcher.js without the restart request: exiting makes it start the same version again after ~2 s.
    res.status(202).json({ accepted: true, id, startedAt: STARTED_AT });
    res.on('finish', () => setTimeout(() => exit(0), 200));
  });

  // The launcher exits and the Windows service (NSSM) starts it again a few seconds later with the new settings.
  app.post('/api/admin/app-update/restart-service', (_req, res) => {
    if (typeof send !== 'function' || !isManaged()) {
      return res.status(409).json({ message: 'The application was not started by the launcher.' });
    }
    if (!(process.env.LAUNCHER_CAPABILITIES || '').split(',').includes('restart-launcher')) {
      return res.status(409).json({ message: 'The launcher on this server is too old to restart itself. Copy the new launcher\\launcher.js to the server and restart the SignalCentral service once by hand.' });
    }
    const id = randomUUID();
    send({ type: 'restart-launcher', id });
    res.status(202).json({ accepted: true, id, startedAt: STARTED_AT });
  });
}

// Serve the production build. Call after all /api routes are registered.
export function serveClient(app, distDir = join(APP_DIR, 'dist')) {
  if (!existsSync(join(distDir, 'index.html'))) return;
  app.use(express.static(distDir, {
    setHeaders(res, file) {
      // index.html must never be cached so an update is visible after a reload; hashed assets can be cached.
      res.set('Cache-Control', file.endsWith('index.html') ? 'no-cache, no-store' : 'public, max-age=31536000, immutable');
    }
  }));
  app.get(/^(?!\/api\/).*/, (_req, res) => {
    res.set('Cache-Control', 'no-cache, no-store');
    res.sendFile(join(distDir, 'index.html'));
  });
}
