import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import express from 'express';
import { cleanRelative, findLauncherConfig, registerFileAdmin } from './file-admin.mjs';
import { registerAppUpdate } from './app-update.mjs';

async function serve(register) {
  const app = express();
  app.use(express.json());
  register(app);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (path, body, method = body ? 'PUT' : 'GET') => {
    const response = await fetch(base + path, body || method !== 'GET'
      ? { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) } : undefined);
    return { status: response.status, body: await response.json() };
  };
  return { call, close: () => server.close() };
}

test('cleanRelative rejects escapes', () => {
  assert.equal(cleanRelative(''), '');
  assert.equal(cleanRelative('dist\\assets/'), 'dist/assets');
  for (const bad of ['..', 'a/../../x', 'C:/Windows', 'a//b', './a']) {
    assert.throws(() => cleanRelative(bad), /Invalid path/, bad);
  }
});

test('File browser lists, edits with backup, validates JSON and records protected files', async t => {
  const base = await mkdtemp(join(tmpdir(), 'file-admin-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const dataDir = join(base, 'data'), appDir = join(base, 'app'), outside = join(base, 'outside');
  await mkdir(join(appDir, 'dist'), { recursive: true });
  await mkdir(dataDir); await mkdir(outside);
  await writeFile(join(dataDir, 'configuration.json'), '{"a":1}');
  await writeFile(join(appDir, 'sql-server.ps1'), 'Write-Host 1');
  await writeFile(join(appDir, 'dist', 'logo.png'), Buffer.from([137, 80, 78, 71, 0, 1]));
  await writeFile(join(outside, 'secret.txt'), 'secret');
  await symlink(outside, join(appDir, 'escape'), 'junction').catch(() => {});

  const { call, close } = await serve(app => registerFileAdmin(app, { dataDir, appDir }));
  t.after(close);

  const roots = await call('/api/admin/files/roots');
  assert.deepEqual(roots.body.roots.map(r => r.id), ['data', 'app']);

  const data = await call('/api/admin/files/list?root=data&path=');
  assert.deepEqual(data.body.entries.map(e => [e.name, e.protected]), [['configuration.json', true]]);

  const opened = await call('/api/admin/files/content?root=data&path=configuration.json');
  assert.equal(opened.body.text, '{"a":1}');

  const invalid = await call('/api/admin/files/content', { root: 'data', path: 'configuration.json', text: '{"a":', modified: opened.body.modified });
  assert.equal(invalid.status, 400);
  assert.match(invalid.body.message, /JSON is not valid/);

  const saved = await call('/api/admin/files/content', { root: 'data', path: 'configuration.json', text: '{"a":2}', modified: opened.body.modified });
  assert.equal(saved.status, 200);
  assert.equal(await readFile(join(dataDir, 'configuration.json'), 'utf8'), '{"a":2}');
  const backups = await readdir(join(dataDir, 'backups', 'data'));
  assert.equal(backups.length, 1);
  assert.equal(await readFile(join(dataDir, 'backups', 'data', backups[0]), 'utf8'), '{"a":1}');

  const stale = await call('/api/admin/files/content', { root: 'data', path: 'configuration.json', text: '{}', modified: opened.body.modified });
  assert.equal(stale.status, 409);

  assert.equal((await call('/api/admin/files/content?root=app&path=dist/logo.png')).status, 415);
  assert.equal((await call('/api/admin/files/content?root=app&path=../outside/secret.txt')).status, 400);
  assert.equal((await call('/api/admin/files/content?root=other&path=x')).status, 400);
  const escaped = await call('/api/admin/files/content?root=app&path=escape/secret.txt');
  assert.notEqual(escaped.status, 200);

  assert.equal((await call('/api/admin/files/protected', { path: 'dist', protected: true })).status, 200);
  assert.equal((await call('/api/admin/files/protected', { path: 'sql-server.ps1', protected: true })).status, 200);
  const listed = await call('/api/admin/files/list?root=app&path=dist');
  assert.deepEqual(listed.body.entries.map(e => [e.name, e.protected, e.protectedByParent]), [['logo.png', true, true]]);
  assert.deepEqual(JSON.parse(await readFile(join(dataDir, 'protected-files.json'), 'utf8')).paths, ['dist', 'sql-server.ps1']);
  await call('/api/admin/files/protected', { path: 'dist', protected: false });
  assert.deepEqual(JSON.parse(await readFile(join(dataDir, 'protected-files.json'), 'utf8')).paths, ['sql-server.ps1']);
  assert.equal((await call('/api/admin/files/protected', { path: '', protected: true })).status, 400);
});

test('Launcher settings root exposes only the launcher config file', async t => {
  const base = await mkdtemp(join(tmpdir(), 'file-admin-launcher-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const launcherConfig = join(base, 'config.signalcentral.json');
  await writeFile(launcherConfig, '{"port":3002}');
  await writeFile(join(base, 'other.txt'), 'x');
  await mkdir(join(base, 'data')); await mkdir(join(base, 'app'));
  const { call, close } = await serve(app => registerFileAdmin(app, { dataDir: join(base, 'data'), appDir: join(base, 'app'), launcherConfig }));
  t.after(close);

  const roots = (await call('/api/admin/files/roots')).body.roots;
  assert.deepEqual(roots.find(r => r.id === 'launcher'), { id: 'launcher', label: 'Launcher settings', path: launcherConfig, alwaysKept: true, needsServiceRestart: true });
  const list = await call('/api/admin/files/list?root=launcher&path=');
  assert.deepEqual(list.body.entries.map(e => e.name), ['config.signalcentral.json']);
  assert.equal((await call('/api/admin/files/content?root=launcher&path=other.txt')).status, 403);
  assert.equal((await call('/api/admin/files/list?root=launcher&path=data')).status, 403);
  const opened = await call('/api/admin/files/content?root=launcher&path=config.signalcentral.json');
  assert.equal((await call('/api/admin/files/content', { root: 'launcher', path: 'config.signalcentral.json', text: '{"port":', modified: opened.body.modified })).status, 400);
  const saved = await call('/api/admin/files/content', { root: 'launcher', path: 'config.signalcentral.json', text: '{"port":3003}', modified: opened.body.modified });
  assert.equal(saved.status, 200);
  assert.equal(await readFile(launcherConfig, 'utf8'), '{"port":3003}');
  assert.equal((await readdir(join(base, 'data', 'backups', 'launcher'))).length, 1);
});

test('findLauncherConfig uses LAUNCHER_CONFIG, else the file next to the runtime folder', async t => {
  const base = await mkdtemp(join(tmpdir(), 'file-admin-find-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  assert.equal(findLauncherConfig({ LAUNCHER_CONFIG: 'C:/x/config.json', RUNTIME_DIR: base }), 'C:/x/config.json');
  assert.equal(findLauncherConfig({ RUNTIME_DIR: join(base, 'runtime') }), null);
  await writeFile(join(base, 'config.signalcentral.json'), '{}');
  assert.equal(findLauncherConfig({ RUNTIME_DIR: join(base, 'runtime') }), join(base, 'config.signalcentral.json'));
  assert.equal(findLauncherConfig({}), null);
});

test('Restart asks a new launcher, falls back to exiting under an old launcher, refuses when not managed', async t => {
  const saved = { RUNTIME_DIR: process.env.RUNTIME_DIR, LAUNCHER_CAPABILITIES: process.env.LAUNCHER_CAPABILITIES };
  const hadSend = 'send' in process;
  if (!hadSend) process.send = () => true; // isManaged() also needs an IPC channel, as under the launcher
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    if (!hadSend) delete process.send;
  });
  const sent = [], exits = [];
  const { call, close } = await serve(app => registerAppUpdate(app, { send: m => sent.push(m), exit: c => exits.push(c) }));
  t.after(close);

  delete process.env.RUNTIME_DIR;
  assert.equal((await call('/api/admin/app-update/restart', null, 'POST')).status, 409);

  process.env.RUNTIME_DIR = tmpdir();
  process.env.LAUNCHER_CAPABILITIES = 'update,restart';
  const accepted = await call('/api/admin/app-update/restart', null, 'POST');
  assert.equal(accepted.status, 202);
  assert.deepEqual(sent, [{ type: 'restart', id: accepted.body.id }]);

  delete process.env.LAUNCHER_CAPABILITIES;
  assert.equal((await call('/api/admin/app-update/restart', null, 'POST')).status, 202);
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.deepEqual(exits, [0]);
  assert.equal(sent.length, 1);

  // Restart service needs a launcher that supports it.
  assert.equal((await call('/api/admin/app-update/restart-service', null, 'POST')).status, 409);
  process.env.LAUNCHER_CAPABILITIES = 'update,restart,restart-launcher';
  const service = await call('/api/admin/app-update/restart-service', null, 'POST');
  assert.equal(service.status, 202);
  assert.deepEqual(sent[1], { type: 'restart-launcher', id: service.body.id });
});
