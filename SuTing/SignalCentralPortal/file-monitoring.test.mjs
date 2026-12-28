import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { newFileSignal } from './monitoring-settings.mjs';
import { inspectFileSignal } from './file-monitoring.mjs';
import { createApp } from './server.mjs';
import { fileURLToPath } from 'node:url';

test('Windows file impersonation helper rejects invalid credentials', t => {
  if (process.platform !== 'win32') return t.skip('Windows logon is required.');
  const helper = fileURLToPath(new URL('./file-impersonation.ps1', import.meta.url));
  assert.throws(() => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper], {
    input:JSON.stringify({ username:'signal-invalid-user-for-test', password:'invalid', operation:'list', path:'C:\\' }),
    encoding:'utf8', stdio:['pipe', 'pipe', 'pipe'], timeout:30000
  }), error => /Windows logon failed/.test(error.stderr));
});

test('Windows file helper serializes directory entries and file contents', async t => {
  if (process.platform !== 'win32') return t.skip('Windows PowerShell is required.');
  const root = await mkdtemp(join(tmpdir(), 'file-helper-'));
  t.after(() => rm(root, { recursive:true, force:true }));
  const name = 'item-\u4e2d.json';
  await writeFile(join(root, name), '{"text":"\u4e2d"}');
  await mkdir(join(root, 'nested'));
  const helper = fileURLToPath(new URL('./file-impersonation.ps1', import.meta.url));
  const script = "$source=Get-Content -LiteralPath $env:SIGNAL_TEST_HELPER -Raw; $source=$source -replace '(?m)^    \\$context = \\[FileImpersonation\\]::Start\\(.*$', '    $context = $null'; & ([scriptblock]::Create($source))";
  const run = (operation, path) => JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    env:{ ...process.env, SIGNAL_TEST_HELPER:helper }, input:JSON.stringify({ username:'unused', password:'unused', operation, path }), encoding:'utf8', timeout:30000
  }));
  const listing = run('list', root).items;
  assert.equal(listing.find(item => item.name === name).file, true);
  assert.ok(Number.isFinite(listing.find(item => item.name === name).birthtimeMs));
  assert.equal(listing.find(item => item.name === 'nested').directory, true);
  assert.deepEqual(run('list', join(root, 'nested')).items, []);
  assert.equal(Buffer.from(run('read', join(root, name)).content, 'base64').toString('utf8'), '{"text":"\u4e2d"}');
});

test('Failure messages follow the selected rule instead of unrelated timing rules', async t => {
  const root = await mkdtemp(join(tmpdir(), 'file-monitoring-selected-rule-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'item.json');
  await writeFile(file, '{}');
  const created = (await stat(file)).birthtime.getTime();
  const signal = { ...newFileSignal(), code: 'ITEM', pattern: '*.json', format: 'JSON',
    frequency: 1, maxWip: 1, overdue: 0, failedWhen: 'Parse error',
    paths: [{ role: 'WIP / Active', path: root, subfolders: false }] };
  const result = await inspectFileSignal(signal, 24, created + 120000);
  assert.equal(result.status, 'OK');
  assert.deepEqual(result.reasons, []);
});

test('File monitoring applies time, path, format and error rules without partial success', async t => {
  const root = await mkdtemp(join(tmpdir(), 'file-monitoring-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const wip = join(root, 'wip');
  const archive = join(root, 'archive');
  const errors = join(root, 'error');
  await Promise.all([wip, archive, errors].map(path => mkdir(path)));
  await mkdir(join(wip, 'nested'));
  await writeFile(join(wip, 'nested', 'ITEM-one.json'), '{"valid":true}');
  await writeFile(join(wip, 'ignored.txt'), 'ignored');
  const created = (await stat(join(wip, 'nested', 'ITEM-one.json'))).birthtimeMs;
  const signal = { ...newFileSignal(), code: 'ITEM', pattern: 'item-*.json', format: 'JSON',
    frequency: 5, maxWip: 3, overdue: 2, failedWhen: 'Parse error',
    paths: [{ role: 'WIP / Active', path: wip, subfolders: true }, { role: 'Archive', path: archive, subfolders: false }, { role: 'Error', path: errors, subfolders: false }] };
  let result = await inspectFileSignal(signal, 1, created + 60000);
  assert.equal(result.status, 'OK');
  assert.equal(result.count, 1);
  assert.equal(result.paths[0].files.length, 1);
  result = await inspectFileSignal(signal, 1, created + 2.5 * 60000);
  assert.equal(result.status, 'Overdue');
  assert.deepEqual(result.reasons, ['No matching file arrived within the configured overdue interval of 2 minutes.']);
  result = await inspectFileSignal({ ...signal, failedWhen: 'Stay in WIP too long' }, 1, created + 4 * 60000);
  assert.equal(result.status, 'Failed');
  assert.deepEqual(result.reasons, [
    'A file has stayed in WIP longer than the configured maximum of 3 minutes.',
    'No matching file arrived within the configured overdue interval of 2 minutes.'
  ]);
  result = await inspectFileSignal({ ...signal, maxWip: 0 }, 1, created + 6 * 60000);
  assert.equal(result.status, 'Overdue');
  assert.doesNotMatch(result.reasons.join(' '), /Expected signal/);
  result = await inspectFileSignal({ ...signal, maxWip: 0, frequency: 0, overdue: 0 }, 1, created + 2 * 3600000);
  assert.equal(result.status, 'OK');
  assert.equal(result.count, 0);
  await writeFile(join(wip, 'nested', 'ITEM-one.json'), '{invalid');
  result = await inspectFileSignal(signal, 1, created + 60000);
  assert.equal(result.status, 'Failed');
  assert.match(result.reasons.join(' '), /Parse error/);
  await writeFile(join(wip, 'nested', 'ITEM-one.json'), '{}');
  await writeFile(join(errors, 'item-error.json'), '{}');
  result = await inspectFileSignal({ ...signal, failedWhen: 'File lands in Error path' }, 1);
  assert.equal(result.status, 'Failed');
  assert.match(result.reasons.join(' '), /Error path/);
  result = await inspectFileSignal({ ...signal, paths: [{ role: 'WIP / Active', path: join(root, 'missing'), subfolders: false }] }, 1);
  assert.equal(result.status, 'Unknown');
  assert.equal(result.count, null);
  result = await inspectFileSignal({ ...signal, paths: [{ role: 'WIP / Active', path: archive, subfolders: false }] }, 1);
  assert.equal(result.status, 'Overdue');
  assert.deepEqual(result.reasons, ['No matching file arrived within the configured overdue interval of 2 minutes.']);
  assert.doesNotMatch(result.reasons.join(' '), /Expected signal/);
});

test('Each failure rule reports only selected conditions, including any-of', async t => {
  const root = await mkdtemp(join(tmpdir(), 'file-monitoring-rule-matrix-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const wip = join(root, 'wip');
  const error = join(root, 'error');
  await Promise.all([mkdir(wip), mkdir(error)]);
  const file = join(wip, 'broken.json');
  await writeFile(file, '{invalid');
  const created = (await stat(file)).birthtime.getTime();
  await writeFile(join(error, 'error.json'), '{}');
  const signal = { ...newFileSignal(), code: 'ITEM', pattern: '*.json', format: 'JSON',
    frequency: 1, maxWip: 1, overdue: 0,
    paths: [{ role: 'WIP / Active', path: wip, subfolders: false }, { role: 'Error', path: error, subfolders: false }] };
  for (const [rule, expected] of [
    ['File lands in Error path', ['Error path']],
    ['Stay in WIP too long', ['WIP longer']],
    ['Parse error', ['Parse error']],
    ['Any of the above', ['WIP longer', 'Error path', 'Parse error']]
  ]) {
    const result = await inspectFileSignal({ ...signal, failedWhen: rule }, 24, created + 120000);
    assert.equal(result.status, 'Failed', rule);
    assert.equal(result.reasons.length, expected.length, rule);
    for (const text of expected) assert.ok(result.reasons.some(reason => reason.includes(text)), `${rule}: ${text}`);
    assert.doesNotMatch(result.reasons.join(' '), /Expected signal/);
  }
  const noWipLimit = await inspectFileSignal({ ...signal, maxWip: 0, failedWhen: 'Stay in WIP too long' }, 24, created + 120000);
  assert.equal(noWipLimit.status, 'OK');
  const exact = await inspectFileSignal({ ...signal, failedWhen: 'Stay in WIP too long' }, 24, created + 60000);
  assert.equal(exact.status, 'OK');
  const exceeded = await inspectFileSignal({ ...signal, failedWhen: 'Stay in WIP too long' }, 24, created + 60001);
  assert.equal(exceeded.status, 'Failed');
  assert.deepEqual(exceeded.reasons, ['A file has stayed in WIP longer than the configured maximum of 1 minute.']);
  const overdue = await inspectFileSignal({ ...signal, maxWip: 0, overdue: 1, failedWhen: 'Stay in WIP too long' }, 24, created + 120000);
  assert.deepEqual(overdue.reasons, ['No matching file arrived within the configured overdue interval of 1 minute.']);
});

test('File impersonation credentials apply to monitoring, content search and file viewing', async t => {
  if (process.platform !== 'win32') return t.skip('Windows DPAPI is required.');
  const root = await mkdtemp(join(tmpdir(), 'file-impersonation-api-'));
  t.after(() => rm(root, { recursive:true, force:true }));
  const dir = join(root, 'files');
  await mkdir(dir);
  await writeFile(join(dir, 'item.json'), '{"text":"searchable"}');
  const calls = [];
  let denyAccess = false;
  const fileOperation = async (credential, operation, path) => {
    calls.push({ credential, operation, path });
    if (denyAccess) throw new Error('Access denied');
    if (operation === 'read') return { content:(await readFile(path)).toString('base64') };
    const entries = await readdir(path, { withFileTypes:true });
    return { items:await Promise.all(entries.map(async entry => {
      const info = await stat(join(path, entry.name));
      return { name:entry.name, directory:entry.isDirectory(), file:entry.isFile(), birthtimeMs:info.birthtimeMs, modifiedMs:info.mtimeMs, size:info.size };
    })) };
  };
  const configFile = join(root, 'config.json');
  const server = createApp({ configurationFile:configFile, fileOperation }).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (url, body) => fetch(`${base}${url}`, { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(body) });
  const signal = { ...newFileSignal(), code:'ITEM', pattern:'*.json', format:'JSON', failedWhen:'Parse error',
    impersonationId:'imp', overdue:0, paths:[{ role:'WIP / Active', path:dir, subfolders:false }] };
  const config = { connection:{ timeout:30 }, paths:[], flowChecks:[], fileSignals:[signal], sqlSignals:[], sqlConnections:[], sftpServers:[],
    fileImpersonations:[{ id:'imp', name:'Shared', username:'DOMAIN\\reader', description:'test', password:'private-password' }] };
  assert.equal((await post('/api/admin/configuration', config)).status, 200);
  const stored = JSON.parse(await readFile(configFile, 'utf8'));
  assert.ok(stored.fileImpersonations[0]._secret);
  assert.doesNotMatch(JSON.stringify(stored), /private-password/);
  const visible = await (await fetch(`${base}/api/admin/configuration`)).json();
  assert.equal(visible.fileImpersonations[0].hasSecret, true);
  assert.doesNotMatch(JSON.stringify(visible), /private-password|_secret/);
  assert.equal((await post('/api/admin/test-file-impersonation', { ...visible.fileImpersonations[0], path:dir })).status, 200);
  assert.equal((await post('/api/admin/test-file-impersonation', { ...visible.fileImpersonations[0], username:'other-user', path:dir })).status, 400);
  const result = await (await fetch(`${base}/api/monitoring/ITEM?hours=24`)).json();
  assert.equal(result.status, 'OK');
  assert.equal(result.count, 1);
  const id = result.paths[0].files[0].id;
  assert.deepEqual((await (await fetch(`${base}/api/monitoring/ITEM/search?q=searchable`)).json()).matches, [id]);
  assert.equal(await (await fetch(`${base}/api/monitoring/ITEM/files/${id}`)).text(), '{"text":"searchable"}');
  assert.ok(calls.some(call => call.operation === 'list'));
  assert.ok(calls.some(call => call.operation === 'read'));
  assert.ok(calls.every(call => call.credential.username === 'DOMAIN\\reader' && call.credential.password === 'private-password'));
  denyAccess = true;
  assert.equal((await post('/api/admin/test-file-impersonation', { ...visible.fileImpersonations[0], path:dir })).status, 502);
  assert.equal((await (await fetch(`${base}/api/monitoring/ITEM?hours=24`)).json()).status, 'Unknown');
  assert.equal((await fetch(`${base}/api/monitoring/ITEM/search?q=searchable`)).status, 503);
  assert.equal((await fetch(`${base}/api/monitoring/ITEM/files/${id}`)).status, 503);
  denyAccess = false;
  assert.equal((await post('/api/admin/configuration', { ...visible, fileImpersonations:[] })).status, 400);
  const portable = await (await post('/api/admin/configuration/export', { ...visible, portable:true })).json();
  assert.equal(portable.configuration.fileImpersonations[0].requiresPassword, true);
  assert.doesNotMatch(JSON.stringify(portable), /private-password|protectedSecret/);
  assert.equal((await post('/api/admin/configuration', { ...visible, fileSignals:[], fileImpersonations:[] })).status, 200);
  const imported = await post('/api/admin/configuration/import', portable);
  assert.equal(imported.status, 200);
  const staged = (await imported.json()).configuration;
  assert.equal((await post('/api/admin/configuration', staged)).status, 400);
  staged.fileImpersonations[0].password = 'new-password';
  assert.equal((await post('/api/admin/configuration', staged)).status, 200);
  const backup = await (await post('/api/admin/configuration/export', staged)).json();
  assert.ok(backup.configuration.fileImpersonations[0].protectedSecret);
  assert.equal((await post('/api/admin/configuration/import', backup)).status, 200);
  const before = calls.length;
  assert.equal((await post('/api/admin/configuration', { ...staged, fileSignals:[{ ...signal, impersonationId:'' }] })).status, 200);
  assert.equal((await fetch(`${base}/api/monitoring/ITEM?hours=24`)).status, 200);
  assert.equal(calls.length, before);
});

test('Monitoring API exposes enabled signals and only configured matching files', async t => {
  const root = await mkdtemp(join(tmpdir(), 'file-monitoring-api-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const wip = join(root, 'wip');
  await mkdir(wip);
  await writeFile(join(wip, 'item.txt'), 'searchable content');
  await writeFile(join(wip, 'other.json'), 'private');
  const signal = { ...newFileSignal(), code: 'ITEM', pattern: '*.txt', format: 'TXT', frequency: 0, maxWip: 0, overdue: 0, paths: [{ role: 'WIP / Active', path: wip, subfolders: false }] };
  const config = { connection: { server: 'SQL', database: 'DB', timeout: 30 }, paths: [], flowChecks: [], fileSignals: [signal, { ...signal, code: 'DISABLED', enabled: false }] };
  const configFile = join(root, 'config.json');
  await writeFile(configFile, JSON.stringify(config));
  const server = createApp({ configurationFile: configFile }).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}/api/monitoring`;
  assert.deepEqual((await (await fetch(base)).json()).map(item => item.code), ['ITEM']);
  assert.equal((await fetch(`${base}/ITEM?hours=2`)).status, 400);
  assert.equal((await fetch(`${base}/DISABLED?hours=24`)).status, 404);
  const result = await (await fetch(`${base}/ITEM?hours=24`)).json();
  assert.equal(result.count, 1);
  assert.equal(result.paths[0].files.length, 1);
  assert.equal('absolutePath' in result.paths[0].files[0], false);
  const file = await fetch(`${base}/ITEM/files/${result.paths[0].files[0].id}`);
  assert.equal(await file.text(), 'searchable content');
  assert.deepEqual((await (await fetch(`${base}/ITEM/search?q=searchable`)).json()).matches, [result.paths[0].files[0].id]);
  assert.deepEqual((await (await fetch(`${base}/ITEM/search?q=item`)).json()).matches, [result.paths[0].files[0].id]);
  assert.deepEqual((await (await fetch(`${base}/ITEM/search?q=private`)).json()).matches, []);
  const forged = Buffer.from(JSON.stringify([0, 'other.json'])).toString('base64url');
  assert.equal((await fetch(`${base}/ITEM/files/${forged}`)).status, 404);
  const traversal = Buffer.from(JSON.stringify([0, '..\\config.json'])).toString('base64url');
  assert.equal((await fetch(`${base}/ITEM/files/${traversal}`)).status, 404);
});

test('Parse-error rule validates configured formats', async t => {
  const root = await mkdtemp(join(tmpdir(), 'file-monitoring-formats-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'file.txt');
  const signal = { ...newFileSignal(), code: 'FORMAT', pattern: '*.txt', frequency: 0, maxWip: 0, overdue: 0, failedWhen: 'Parse error', paths: [{ role: 'WIP / Active', path: root, subfolders: false }] };
  for (const [format, valid, invalid] of [
    ['XML', '<root><item/></root>', '<root><item></root>'],
    ['JSON', '{"ok":true}', '{"ok":'],
    ['CSV', 'a,b\n1,2', '"unfinished'],
    ['HTML', '<!doctype html><html><head></head><body>ok</body></html>', '<!doctype html><html><body>\u0000</body></html>']
  ]) {
    await writeFile(path, valid);
    assert.equal((await inspectFileSignal({ ...signal, format }, 24)).status, 'OK', `${format} valid`);
    await writeFile(path, invalid);
    assert.equal((await inspectFileSignal({ ...signal, format }, 24)).status, 'Failed', `${format} invalid`);
  }
  await writeFile(path, 'arbitrary text');
  assert.equal((await inspectFileSignal({ ...signal, format: 'TXT' }, 24)).status, 'OK');
});

test('Parse checks are remembered per file but redone when the file changes', async t => {
  const root = await mkdtemp(join(tmpdir(), 'file-monitoring-parse-cache-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'item.json');
  await writeFile(file, '{"ok":true}');
  const signal = { ...newFileSignal(), code: 'CACHE', pattern: '*.json', format: 'JSON',
    maxWip: 0, overdue: 0, failedWhen: 'Parse error', paths: [{ role: 'WIP / Active', path: root, subfolders: false }] };
  assert.equal((await inspectFileSignal(signal, 24)).status, 'OK');
  assert.equal((await inspectFileSignal(signal, 24)).status, 'OK');
  await writeFile(file, '{"broken":');
  const result = await inspectFileSignal(signal, 24);
  assert.equal(result.status, 'Failed');
  assert.match(result.reasons[0], /^Parse error in item\.json/);
  assert.equal('modifiedMs' in (await import('./file-monitoring.mjs')).publicMonitoringResult(result).paths[0].files[0], false);
});
