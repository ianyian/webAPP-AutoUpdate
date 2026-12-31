import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir, userInfo } from 'node:os';
import app, { createApp, firstFlowQueryTable, substituteSqlSignalPlaceholders } from './server.mjs';
import { isAllowedPortalAdmin, isHostAddress, localAdminBoundary } from './local-access.mjs';
import { newFileSignal, newSqlSignal, sqlQueryWriteError, validateConnectionSettings } from './monitoring-settings.mjs';
import { defaultFlowTypes } from './flow-types.mjs';
import { sqlSignalSample } from './sql-signal-sample.mjs';
import { sampleFlowQuery } from './flow-sample-query.mjs';

test('File signal settings persist, validate ranges and survive legacy configuration saves', async t => {
  const directory=await mkdtemp(join(tmpdir(),'signal-monitoring-settings-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const file=join(directory,'configuration.json');
  const api=await serveConfiguration(t,file);
  const config={connection:{server:'SQL',database:'DB',timeout:30},paths:[],flowChecks:[],
    fileSignals:[{...newFileSignal(),code:'ITEM',pattern:'*.xml',autoRefresh:0,frequency:60,maxWip:1440,overdue:0,paths:[{role:'Error',path:'\\\\server\\error',subfolders:true}]}]};
  assert.equal((await api.save(config)).status,200);
  const restarted=await serveConfiguration(t,file);
  assert.deepEqual((await (await restarted.get()).json()).fileSignals,config.fileSignals);
  for(const signal of [
    {...config.fileSignals[0],code:''},{...config.fileSignals[0],pattern:''},
    {...config.fileSignals[0],group:'Other'},{...config.fileSignals[0],direction:'Other'},
    {...config.fileSignals[0],format:'Other'},{...config.fileSignals[0],failedWhen:'Other'},
    {...config.fileSignals[0],frequency:61},
    {...config.fileSignals[0],autoRefresh:-1},{...config.fileSignals[0],maxWip:1441},
    {...config.fileSignals[0],overdue:1.5},{...config.fileSignals[0],enabled:'yes'},
    {...config.fileSignals[0],paths:[{role:'Error',path:'',subfolders:false}]}
  ]) {
    assert.equal((await api.save({...config,fileSignals:[signal]})).status,400);
    assert.deepEqual((await (await api.get()).json()).fileSignals,config.fileSignals);
  }
  assert.equal((await api.save({...config,fileSignals:[config.fileSignals[0],{...config.fileSignals[0],code:' item '}]})).status,400);
  const {fileSignals,...legacySave}=config;
  assert.equal((await api.save(legacySave)).status,200);
  assert.deepEqual((await (await api.get()).json()).fileSignals,fileSignals);
  assert.equal((await api.save({...config,fileSignals:[]})).status,200);
  assert.deepEqual((await (await api.get()).json()).fileSignals,[]);
});

test('SQL and SFTP connection settings persist without exposing protected credentials', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'signal-connection-settings-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'configuration.json');
  const api = await serveConfiguration(t, file);
  const configuration = {
    connection: { server: 'SQL', database: 'DB', timeout: 30 }, paths: [], flowChecks: [], fileSignals: [],
    sqlConnections: [{
      id: 'erp', name: 'BAAN_ERP', server: 'erpdb01', database: 'baan_prd',
      authentication: 'Windows (service account)', username: '', timeout: 30
    }],
    sftpServers: [{
      id: 'customer-a', name: 'CUST_A_SFTP', host: 'sftp.customer-a.com', port: 22,
      username: 'plant01', authentication: 'Private key file', privateKeyFile: 'D:\\SignalPortal\\Keys\\cust_a.ppk'
    }]
  };
  assert.equal((await api.save(configuration)).status, 200);
  const publicConfiguration = await (await api.get()).json();
  assert.deepEqual(publicConfiguration.sqlConnections, [{ ...configuration.sqlConnections[0], hasSecret: false }]);
  assert.deepEqual(publicConfiguration.sftpServers, [{ ...configuration.sftpServers[0], hasSecret: false }]);
  const stored = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(stored.sqlConnections, configuration.sqlConnections);
  assert.deepEqual(stored.sftpServers, configuration.sftpServers);
  assert.equal(validateConnectionSettings([{ ...configuration.sqlConnections[0], authentication: 'Other' }], []), 'Each SQL Server connection requires a server, database, authentication method, and timeout between 1 and 120 seconds.');
  assert.match(validateConnectionSettings([], [{ ...configuration.sftpServers[0], port: 0 }]), /valid port/);
  assert.equal((await api.save({ ...configuration, sqlConnections: [{ ...configuration.sqlConnections[0], name: '' }] })).status, 400);
  assert.deepEqual((await (await api.get()).json()).sqlConnections, publicConfiguration.sqlConnections);
});

test('SQL signal settings persist, validate, and protect connection references', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'signal-sql-settings-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  const file = join(directory, 'configuration.json');
  const api = await serveConfiguration(t, file);
  const sqlConnection = { id:'erp', name:'BAAN_ERP', server:'sql', database:'db', timeout:30, authentication:'Windows (service account)', username:'' };
  const signal = { ...newSqlSignal(), code:'WO_REL', description:'Work order release', connectionId:'erp', keyColumn:'TransId', query:`SELECT 'OK' AS Status,\nNULL AS ErrorMessage -- ${'x'.repeat(600)}`, autoRefresh:15, frequency:15, overdue:60 };
  const configuration = { connection:{ server:'SQL', database:'DB', timeout:30 }, paths:[], flowChecks:[], fileSignals:[], sqlConnections:[sqlConnection], sftpServers:[], sqlSignals:[signal] };
  assert.equal((await api.save(configuration)).status, 200);
  assert.deepEqual((await (await api.get()).json()).sqlSignals, [signal]);
  const restarted = await serveConfiguration(t, file);
  assert.deepEqual((await (await restarted.get()).json()).sqlSignals, [signal]);
  for (const invalid of [
    { ...signal, code:'' }, { ...signal, query:' ' }, { ...signal, query:'x'.repeat(1000001) }, { ...signal, connectionId:'missing' },
    { ...signal, autoRefresh:61 }, { ...signal, frequency:-1 }, { ...signal, overdue:1441 },
    { ...signal, tileOrder:1.5 }, { ...signal, enabled:'true' }, { ...signal, colour:'red' }
  ]) {
    assert.equal((await api.save({ ...configuration, sqlSignals:[invalid] })).status, 400);
  }
  assert.equal((await api.save({ ...configuration, sqlSignals:[signal, { ...signal, code:' wo_rel ' }] })).status, 400);
  assert.equal((await api.save({ ...configuration, sqlConnections:[] })).status, 400);
  const { sqlSignals, ...legacy } = configuration;
  assert.equal((await api.save(legacy)).status, 200);
  assert.deepEqual((await (await api.get()).json()).sqlSignals, sqlSignals);
  assert.equal((await api.save({ ...configuration, sqlConnections:[{ ...sqlConnection, name:'RENAMED' }] })).status, 200);
  assert.equal((await (await api.get()).json()).sqlSignals[0].connectionId, 'erp');
  assert.equal((await api.save({ ...configuration, sqlConnections:[], sqlSignals:[] })).status, 200);
});

test('Legacy SQL procedure settings are migrated to queries and persisted on save', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'signal-procedure-migration-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  const calls = [];
  const file = join(directory, 'configuration.json');
  const api = await serveConfiguration(t, file, { platform:'win32',
    sqlOperation:async (connection, operation, parameters) => { calls.push({ connection, operation, parameters }); return JSON.stringify({ resultSets:[{ columns:['Status','ErrorMessage'], rows:[['OK',null]] }] }); } });
  const sqlConnection = { id:'erp', name:'ERP', server:'SQL', database:'DB', timeout:30, authentication:'Windows (service account)', username:'' };
  const { query, ...legacySignal } = { ...newSqlSignal(), code:'LEGACY', connectionId:'erp', frequency:60, overdue:0 };
  await writeFile(file, JSON.stringify({ connection:{ server:'SQL', database:'DB', timeout:30 }, paths:[], flowChecks:[], fileSignals:[], sqlConnections:[sqlConnection], sqlSignals:[{ ...legacySignal, procedure:"dbo.[pro'c{ExpectedFrequencyInMin}]" }] }));
  const config = await (await api.get()).json();
  assert.match(config.sqlSignals[0].query, /pro''c' \+ NCHAR\(123\) \+ N'ExpectedFrequencyInMin/);
  assert.equal('procedure' in config.sqlSignals[0], false);
  assert.equal((await fetch(`http://127.0.0.1:${api.server.address().port}/api/monitoring-sql/LEGACY`)).status, 200);
  assert.match(calls[0].parameters.query, /@ExpectedFrequencyInMin = 60, @OverdueWhenNothingInMin = 0/);
  assert.match(calls[0].parameters.query, /N'ExpectedFrequencyInMin' \+ NCHAR\(125\)/);
  assert.equal((await api.save(config)).status, 200);
  const stored = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(stored.sqlSignals[0].query, config.sqlSignals[0].query);
  assert.equal('procedure' in stored.sqlSignals[0], false);
});

test('SQL timestamp placeholder uses the selected time window in UTC', () => {
  const now = Date.parse('2026-12-16T07:16:00.000Z');
  for (const hours of [1, 6, 24, 168, 720]) {
    const expected = new Date(now - hours * 3600000).toISOString();
    assert.equal(substituteSqlSignalPlaceholders("SELECT '{LastUTCTimeStamp}', '{LastUTCTimeStamp}', {ExpectedFrequencyInMin}, {OverdueWhenNothingInMin}", 0, 1440, hours, now),
      `SELECT '${expected}', '${expected}', 0, 1440`);
  }
});

test('Generated SQL sample is saved and substituted for monitoring', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'signal-sql-sample-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  let executed;
  const resultSets = [
    { columns:['Status','ErrorMessage'], rows:[['OK',null]] },
    { columns:['EventName','EventTimeUTC','ExpectedFrequencyInMin','OverdueWhenNothingInMin'], rows:[['Example event','2026-01-01','15','60']] }
  ];
  const api = await serveConfiguration(t, join(directory, 'configuration.json'), { platform:'win32',
    sqlOperation:async (_connection, operation, parameters) => {
      assert.equal(operation, 'monitoring-query');
      executed = parameters.query;
      return JSON.stringify({ resultSets });
    } });
  const sqlConnection = { id:'sample', name:'Sample', server:'SQL', database:'DB', timeout:30, authentication:'Windows (service account)', username:'' };
  const signal = { ...newSqlSignal(), code:'SAMPLE', connectionId:'sample', query:sqlSignalSample, frequency:15, overdue:60 };
  assert.equal((await api.save({ connection:{ timeout:30 }, paths:[], flowChecks:[], sqlConnections:[sqlConnection], sqlSignals:[signal] })).status, 200);
  assert.equal((await (await api.get()).json()).sqlSignals[0].query, sqlSignalSample);
  const response = await fetch(`http://127.0.0.1:${api.server.address().port}/api/monitoring-sql/SAMPLE?hours=6`);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).resultSets, resultSets);
  assert.match(executed, /DECLARE @ExpectedFrequencyInMin int = 15;/);
  assert.match(executed, /DECLARE @OverdueWhenNothingInMin int = 60;/);
  assert.match(executed, /DECLARE @LastUTCTimeStamp datetimeoffset = '\d{4}-\d\d-\d\dT[^']+Z';/);
  assert.doesNotMatch(executed, /\{(?:ExpectedFrequencyInMin|OverdueWhenNothingInMin|LastUTCTimeStamp)\}/);
});

test('SQL signal queries may only change table variables and temp tables', () => {
  for (const query of [
    sqlSignalSample,
    'DECLARE @t TABLE (id int); INSERT INTO @t SELECT 1; INSERT @t VALUES (2); UPDATE @t SET id = 3; DELETE FROM @t; DELETE @t; SELECT * FROM @t;',
    'CREATE TABLE #work (id int); INSERT INTO #work SELECT id FROM dbo.Orders; UPDATE TOP (5) #work SET id = 0; DELETE TOP (1) FROM [#work]; TRUNCATE TABLE #work;',
    'SELECT id INTO #copy FROM dbo.Orders; SELECT id INTO ##shared FROM dbo.Orders; INSERT tempdb..#copy VALUES (1);',
    'UPDATE w SET id = o.id FROM #work AS w JOIN dbo.Orders o ON o.id = w.id; DELETE w FROM #work w;',
    '/* outer /* nested */ still a comment */ UPDATE #work SET id = 1;',
    'MERGE #work AS t USING dbo.Orders AS s ON t.id = s.id WHEN MATCHED THEN UPDATE SET id = s.id WHEN NOT MATCHED THEN INSERT (id) VALUES (s.id) WHEN NOT MATCHED BY SOURCE THEN DELETE;',
    "DELETE FROM #t OUTPUT deleted.id INTO @log; SELECT 'DELETE FROM dbo.Orders' AS Note; -- UPDATE dbo.Orders SET id = 1\n/* INSERT INTO dbo.Orders */ SELECT [Update], [Delete] FROM dbo.Audit;",
    'DECLARE c CURSOR FOR SELECT id FROM dbo.Orders; FETCH NEXT FROM c INTO @id;'
  ]) assert.equal(sqlQueryWriteError(query), null, query);
  for (const [query, statement] of [
    ['INSERT INTO dbo.Orders VALUES (1)', 'INSERT INTO dbo.Orders'],
    ['insert Orders values (1)', 'INSERT Orders'],
    ['UPDATE [dbo].[Orders] SET Status = 1', 'UPDATE [dbo].[Orders]'],
    ['DELETE FROM Orders WHERE id = 1', 'DELETE Orders'],
    ['DELETE TOP (10) Orders', 'DELETE Orders'],
    ['UPDATE o SET Status = 1 FROM dbo.Orders o JOIN #work w ON w.id = o.id', 'UPDATE o'],
    ['SELECT * FROM #work AS o; UPDATE o SET Status = 1 FROM dbo.Orders o', 'UPDATE o'],
    ['UPDATE o SET Status = 1 FROM dbo.Orders o; SELECT * FROM #work AS o', 'UPDATE o'],
    ['UPDATE o SET Status = 1 SELECT * FROM #work AS o', 'UPDATE o'],
    ['DELETE FROM [@physical]', 'DELETE [@physical]'],
    ['SELECT * INTO dbo.Copy FROM dbo.Orders', 'INTO dbo.Copy'],
    ['DELETE FROM #t OUTPUT deleted.id INTO dbo.Log', 'INTO dbo.Log'],
    ['MERGE INTO dbo.Orders AS t USING #s AS s ON 1 = 0 WHEN NOT MATCHED THEN INSERT VALUES (1);', 'MERGE INTO dbo.Orders'],
    ['MERGE dbo.Orders AS t USING #s AS s ON 1 = 0 WHEN MATCHED THEN DELETE;', 'MERGE dbo.Orders'],
    ['TRUNCATE TABLE dbo.Orders', 'TRUNCATE dbo.Orders']
  ]) assert.match(sqlQueryWriteError(query) || '', new RegExp(`\\(${statement.replace(/[.[\]()]/g, '\\$&')}\\)`), query);
  assert.match(sqlQueryWriteError('DELETE FROM (SELECT * FROM dbo.Orders) AS d'), /target cannot be verified/);
});

test('Saving rejects new SQL signal queries that change physical tables but keeps existing ones', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'signal-sql-write-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  const file = join(directory, 'configuration.json');
  const sqlConnection = { id:'erp', name:'ERP', server:'SQL', database:'DB', timeout:30, authentication:'Windows (service account)', username:'' };
  const legacy = { ...newSqlSignal(), code:'LEGACY', connectionId:'erp', query:'DELETE FROM dbo.Log; SELECT 1;' };
  await writeFile(file, JSON.stringify({ connection:{ timeout:30 }, paths:[], flowChecks:[], sqlConnections:[sqlConnection], sqlSignals:[legacy] }));
  const api = await serveConfiguration(t, file, { platform:'win32' });
  const config = { connection:{ timeout:30 }, paths:[], flowChecks:[], sqlConnections:[sqlConnection], sqlSignals:[legacy] };
  assert.equal((await api.save(config)).status, 200);
  const duplicate = await api.save({ ...config, sqlSignals:[legacy, { ...legacy, code:'DUPLICATE' }] });
  assert.equal(duplicate.status, 400);
  const blocked = await api.save({ ...config, sqlSignals:[legacy, { ...legacy, code:'NEW', query:'UPDATE dbo.Orders SET id = 1' }] });
  assert.equal(blocked.status, 400);
  assert.match((await blocked.json()).message, /Signal "NEW".*UPDATE dbo\.Orders/);
  assert.equal((await api.save({ ...config, sqlSignals:[legacy, { ...legacy, code:'NEW', query:'UPDATE #t SET id = 1' }] })).status, 200);
});

test('Run Query executes an unsaved SQL signal query and reports the tile status', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'signal-sql-run-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  const calls = [];
  let resultSets = [{ columns:['Status','ErrorMessage'], rows:[['Failed','Late']] }, { columns:['ID'], rows:[['1']] }];
  const api = await serveConfiguration(t, join(directory, 'configuration.json'), { platform:'win32',
    sqlOperation:async (connection, operation, parameters) => { calls.push({ connection, operation, parameters }); return JSON.stringify({ resultSets }); } });
  const url = `http://127.0.0.1:${api.server.address().port}/api/admin/run-sql-signal-query`;
  const run = body => fetch(url, { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(body) });
  const connection = { id:'new', name:'New', server:'SQL', database:'DB', timeout:30, authentication:'Windows (service account)', username:'' };

  const response = await run({ connection, query:'SELECT {ExpectedFrequencyInMin}, {OverdueWhenNothingInMin}', frequency:15, overdue:60 });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.status, 'Failed');
  assert.equal(body.errorMessage, 'Late');
  assert.deepEqual(body.resultSets, resultSets);
  assert.deepEqual(calls[0].connection, { server:'SQL', database:'DB', timeout:30 });
  assert.equal(calls[0].operation, 'monitoring-query');
  assert.equal(calls[0].parameters.query, 'SELECT 15, 60');

  resultSets = [{ columns:['ID'], rows:[['1']] }];
  const unchecked = await (await run({ connection, query:'SELECT 1', frequency:0, overdue:0 })).json();
  assert.match(unchecked.warning, /Status/);
  assert.deepEqual(unchecked.resultSets, resultSets);

  for (const query of ['INSERT INTO dbo.Orders VALUES (1)', 'UPDATE dbo.Orders SET id = 1', 'DELETE FROM dbo.Orders']) {
    const blocked = await run({ connection, query, frequency:0, overdue:0 });
    assert.equal(blocked.status, 400);
    assert.match((await blocked.json()).message, /must not change physical tables/);
  }
  assert.equal(calls.length, 2);
  const scratchQuery = 'INSERT INTO @items VALUES (1); UPDATE #items SET id = 2; DELETE FROM #items;';
  assert.equal((await run({ connection, query:scratchQuery, frequency:0, overdue:0 })).status, 200);
  assert.equal(calls[2].parameters.query, scratchQuery);

  assert.equal((await run({ connection, query:'  ', frequency:0, overdue:0 })).status, 400);
  assert.equal((await run({ connection:{ ...connection, authentication:'SQL account', username:'sa' }, query:'SELECT 1', frequency:0, overdue:0 })).status, 400);
  assert.equal(calls.length, 3);
});

test('Flow check Run Query and save reject physical table writes', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'flow-sql-run-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  const file = join(directory, 'configuration.json');
  const sqlConnection = { id:'erp', name:'ERP', server:'SQL', database:'DB', timeout:30, authentication:'Windows (service account)', username:'' };
  const legacy = { name:'Legacy', connectionId:'erp', query:'DELETE FROM dbo.Log; SELECT @sn;' };
  const base = { connection:{ timeout:30 }, paths:[], sqlConnections:[sqlConnection], sqlSignals:[] };
  await writeFile(file, JSON.stringify({ ...base, flowChecks:[legacy] }));
  const calls = [];
  const resultSets = [{ columns:['Serial'], rows:[['SN1']] }];
  const api = await serveConfiguration(t, file, { platform:'win32',
    sqlOperation:async (connection, operation, parameters) => { calls.push({ operation, parameters }); return JSON.stringify({ hasRecords:true, resultSets }); } });
  const url = `http://127.0.0.1:${api.server.address().port}/api/admin/run-flow-query`;
  const run = body => fetch(url, { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(body) });

  const scratch = 'INSERT INTO @items VALUES (@sn); SELECT * FROM @items';
  const response = await run({ connection:sqlConnection, query:scratch, serialNumber:' SN1 ' });
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).resultSets, resultSets);
  assert.equal(calls[0].operation, 'flow');
  assert.equal(calls[0].parameters.query, scratch);
  assert.equal(calls[0].parameters.serialNumber, 'SN1');
  const blockedRun = await run({ connection:sqlConnection, query:'UPDATE dbo.Orders SET id = 1', serialNumber:'SN1' });
  assert.equal(blockedRun.status, 400);
  assert.match((await blockedRun.json()).message, /must not change physical tables/);
  assert.equal((await run({ connection:sqlConnection, query:'SELECT 1', serialNumber:' ' })).status, 400);
  assert.equal(calls.length, 1);

  assert.equal((await api.save({ ...base, flowChecks:[legacy] })).status, 200);
  const blocked = await api.save({ ...base, flowChecks:[legacy, { ...legacy, name:'New', query:'UPDATE dbo.Orders SET id = 1' }] });
  assert.equal(blocked.status, 400);
  assert.match((await blocked.json()).message, /Flow check "New".*UPDATE dbo\.Orders/);
});

test('Cache usage counts requests, survives a restart and saves cache contents only when enabled', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'signal-cache-usage-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  let now = Date.parse('2026-06-15T12:00:00Z'), fail = false, app;
  const options = {
    platform:'win32', monitoringNow:() => now,
    sqlOperation:async () => {
      if (fail) throw new Error('Database unavailable');
      return JSON.stringify({ resultSets:[{ columns:['Status','ErrorMessage'], rows:[['OK','']] }] });
    }
  };
  const start = async () => {
    app = createApp({ configurationFile:join(directory, 'configuration.json'), client:false, ...options });
    const server = app.listen(0);
    await new Promise(resolve => server.once('listening', resolve));
    t.after(() => server.close());
    return `http://127.0.0.1:${server.address().port}`;
  };
  let base = await start();
  const post = (path, body) => fetch(`${base}${path}`, { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(body) });
  const connection = { id:'db', name:'DB', server:'SQL', database:'DB', timeout:30, authentication:'Windows (service account)', username:'' };
  const signal = { ...newSqlSignal(), code:'USAGE', connectionId:'db', query:"SELECT '{LastUTCTimeStamp}'", autoRefresh:1 };
  assert.equal((await post('/api/admin/configuration', { connection:{ timeout:30 }, paths:[], flowChecks:[], sqlConnections:[connection], sqlSignals:[signal] })).status, 200);
  const check = suffix => fetch(`${base}/api/monitoring-sql/USAGE?hours=24${suffix || ''}`);
  const usage = async () => (await fetch(`${base}/api/admin/cache-usage?days=7`)).json();
  const contentDirectory = join(directory, 'cache-content');

  await check();
  await check();
  await app.locals.flushCacheUsage();
  await assert.rejects(readdir(contentDirectory), { code:'ENOENT' }, 'Contents are not saved unless enabled');
  assert.equal((await post('/api/admin/cache-usage/settings', { saveContent:'yes' })).status, 400);
  assert.equal((await post('/api/admin/cache-usage/settings', { saveContent:true })).status, 200);
  await check('&refresh=1');
  fail = true;
  assert.equal((await check('&refresh=1')).status, 502);
  await app.locals.flushCacheUsage();

  const files = await readdir(contentDirectory);
  assert.equal(files.length, 1);
  const content = JSON.parse(await readFile(join(contentDirectory, files[0]), 'utf8'));
  assert.equal(content.signal, 'USAGE');
  assert.equal(content.timeWindowHours, 24);
  assert.equal(content.cached, true);
  assert.match(content.input.query, new RegExp(content.input.windowStartUtc));
  assert.equal(content.result.status, 'OK');

  base = await start();
  const restored = await usage();
  assert.equal(restored.saveContent, true);
  assert.equal(restored.entries, 0);
  const { requests, cacheHits, sourceChecks, manualRefreshes, errors, contentFile } = restored.rows[0];
  assert.deepEqual({ requests, cacheHits, sourceChecks, manualRefreshes, errors, contentFile },
    { requests:4, cacheHits:1, sourceChecks:3, manualRefreshes:2, errors:1, contentFile:`cache-content/${files[0]}` });
  now += 31 * 24 * 60 * 60 * 1000;
  assert.deepEqual((await usage()).rows, [], 'Usage older than 30 days is removed');
});

test('Current API requests restart with each cache entry while chart history is kept', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'signal-cache-current-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  let now = new Date(2026, 5, 15, 9, 30).getTime(), calls = 0;
  const { server } = await serveConfiguration(t, join(directory, 'configuration.json'), {
    platform:'win32', monitoringNow:() => now,
    sqlOperation:async () => { calls++; return JSON.stringify({ resultSets:[{ columns:['Status','ErrorMessage'], rows:[['OK','']] }] }); }
  });
  const connection = { id:'db', name:'DB', server:'SQL', database:'DB', timeout:30, authentication:'Windows (service account)', username:'' };
  const signal = { ...newSqlSignal(), code:'LIVE', connectionId:'db', query:'SELECT 1', autoRefresh:1 };
  const api = (path, body) => fetch(`http://127.0.0.1:${server.address().port}${path}`,
    body && { method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(body) });
  const save = autoRefresh => api('/api/admin/configuration', { connection:{ timeout:30 }, paths:[], flowChecks:[], sqlConnections:[connection], sqlSignals:[{ ...signal, autoRefresh }] });
  assert.equal((await save(1)).status, 200);
  const check = () => api('/api/monitoring-sql/LIVE?hours=24');
  const row = async () => (await (await api('/api/admin/cache-usage')).json()).rows[0];

  await check();
  await check();
  await check();
  assert.equal((await row()).currentRequests, 3);
  now += 60 * 60000;
  assert.equal((await row()).currentRequests, 0, 'Expired entries count nothing');
  await check();
  const current = await row();
  assert.equal(current.currentRequests, 1);
  assert.equal(current.requests, 4);
  assert.deepEqual(current.trend.slice(9), [3, 1]);

  const detail = await (await api('/api/admin/cache-usage/detail?type=sql&code=LIVE&hours=24&days=7')).json();
  assert.equal(detail.timeline.length, 6 * 24 + 11);
  assert.deepEqual([detail.byHour[9], detail.byHour[10], detail.byWeekday[1], detail.requests, detail.hourlyRequests], [3, 1, 4, 4, 4]);
  assert.equal((await api('/api/admin/cache-usage/detail?type=sql&code=LIVE&hours=24&days=2')).status, 400);
  assert.equal(calls, 2, 'Viewing usage never runs a source check');

  assert.equal((await save(0)).status, 200);
  assert.equal((await row()).currentRequests, null, 'Disabled caching is known before the next request');
});

test('Cache usage setting API reports write failures without changing the active setting', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'signal-cache-setting-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  const app = createApp({ configurationFile:join(directory, 'configuration.json'), client:false });
  const server = app.listen(0);
  await once(server, 'listening');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}/api/admin/cache-usage`;
  const change = () => fetch(`${base}/settings`, {
    method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify({ saveContent:true })
  });
  const target = join(directory, 'cache-usage.json');
  await mkdir(target);
  assert.equal((await change()).status, 500);
  assert.equal((await (await fetch(base)).json()).saveContent, false);
  await rm(target, { recursive:true });
  assert.equal((await change()).status, 200);
  assert.equal((await (await fetch(base)).json()).saveContent, true);
});

test('Monitoring caches SQL checks by signal and window, shares concurrent checks, and respects expiry and manual refresh', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'signal-sql-cache-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  let now = 1000000, calls = 0, fail = false, release;
  const api = await serveConfiguration(t, join(directory, 'configuration.json'), {
    platform:'win32', monitoringNow:() => now,
    sqlOperation:async () => {
      calls++;
      if (release) await new Promise(resolve => { release.resolve = resolve; });
      if (fail) throw new Error('Database unavailable');
      return JSON.stringify({ resultSets:[{ columns:['Status','ErrorMessage'], rows:[['OK', String(calls)]] }] });
    }
  });
  const connection = { id:'db', name:'DB', server:'SQL', database:'DB', timeout:30, authentication:'Windows (service account)', username:'' };
  const signal = { ...newSqlSignal(), code:'CACHE', connectionId:'db', query:'SELECT 1', autoRefresh:1 };
  const config = { connection:{ timeout:30 }, paths:[], flowChecks:[], sqlConnections:[connection], sqlSignals:[signal] };
  assert.equal((await api.save(config)).status, 200);
  const base = `http://127.0.0.1:${api.server.address().port}/api/monitoring-sql/CACHE`;
  const get = async suffix => { const response = await fetch(`${base}${suffix}`); return { status:response.status, body:await response.json() }; };
  assert.equal(calls, 0, 'No checks run without a request');
  const first = await get('?hours=24');
  assert.equal(calls, 1);
  assert.deepEqual(await get('?hours=24'), first);
  assert.equal(calls, 1);
  await get('?hours=6');
  assert.equal(calls, 2, 'Different windows are cached separately');
  const remaining = async () => (await fetch(`${base}?hours=24`)).headers.get('x-cache-expires-in-ms');
  assert.equal(await remaining(), '60000');
  now += 59999;
  assert.equal(await remaining(), '1', 'An older cached result reports only the time it has left');
  assert.equal(calls, 2);
  now++;
  await get('?hours=24');
  assert.equal(calls, 3, 'A request after expiry triggers a check');

  release = {};
  const firstRefresh = get('?hours=24&refresh=1');
  while (!release.resolve) await new Promise(resolve => setTimeout(resolve, 5));
  const concurrent = get('?hours=24');
  const secondRefresh = get('?hours=24&refresh=1');
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(calls, 4);
  release.resolve();
  release = null;
  const refreshed = await firstRefresh;
  assert.deepEqual(await concurrent, refreshed);
  assert.deepEqual(await secondRefresh, refreshed);
  assert.deepEqual(await get('?hours=24'), refreshed);
  assert.equal(calls, 4);
  fail = true;
  assert.equal((await get('?hours=24&refresh=1')).status, 502);
  assert.equal((await get('?hours=24')).status, 502, 'A failed refresh must not return an old successful result');
  fail = false;
  await get('?hours=24');
  assert.equal(calls, 7);
  assert.equal((await api.save({ ...config, sqlSignals:[{ ...signal, autoRefresh:0 }] })).status, 200);
  await get('?hours=24');
  await get('?hours=24');
  assert.equal(calls, 9, 'Zero interval does not cache page loads');
  assert.equal((await api.save(config)).status, 200);
  await get('?hours=24');
  assert.equal(calls, 10, 'Saving configuration invalidates previous results');
});

test('SQL monitoring runs the configured query and reports its status independently of file signals', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'signal-sql-monitoring-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  const calls = [];
  let output = JSON.stringify({ resultSets:[
    { columns:['Status','ErrorMessage'], rows:[['Failed','Order missing'], ['OK',null]] },
    { columns:['ID','Value'], rows:[['1',null], ['2','hello']] },
    { columns:['Empty'], rows:[] }
  ] });
  const api = await serveConfiguration(t, join(directory, 'configuration.json'), { platform:'win32',
    sqlOperation:async (connection, operation, parameters) => { calls.push({ connection, operation, parameters }); if (output instanceof Error) throw output; return output; } });
  const sqlConnection = { id:'erp', name:'ERP', server:'SQL', database:'DB', timeout:30, authentication:'Windows (service account)', username:'' };
  const query = 'DECLARE @a int = {ExpectedFrequencyInMin};\nSET @a = {ExpectedFrequencyInMin};\nSELECT {OverdueWhenNothingInMin}, {OverdueWhenNothingInMin};';
  const sqlSignal = { ...newSqlSignal(), code:'ITEM', connectionId:'erp', query, frequency:15, overdue:120 };
  const fileSignal = { ...newFileSignal(), code:'ITEM', pattern:'*.txt' };
  const config = { connection:{ server:'SQL', database:'DB', timeout:30 }, paths:[], flowChecks:[],
    fileSignals:[fileSignal], sqlConnections:[sqlConnection], sqlSignals:[sqlSignal, { ...sqlSignal, code:'DISABLED', enabled:false }] };
  assert.equal((await api.save(config)).status, 200);
  const base = `http://127.0.0.1:${api.server.address().port}/api/monitoring`;
  const list = await (await fetch(base)).json();
  assert.deepEqual(list.map(({ code, type }) => [code, type]), [['ITEM', undefined], ['ITEM', 'sql']]);
  assert.equal(list[1].server, sqlConnection.server);
  assert.equal(list[1].database, sqlConnection.database);
  assert.equal('server' in list[0], false);
  assert.equal('database' in list[0], false);
  assert.equal('username' in list[1], false);
  assert.equal('authentication' in list[1], false);
  assert.equal('_secret' in list[1], false);
  assert.equal(JSON.stringify(list).includes(query), false);
  const sqlBase = base.replace('/api/monitoring', '/api/monitoring-sql');
  for (const suffix of ['?hours=0', '?hours=2', '?hours=1.5', '?hours=1&hours=6', '?hours=abc']) {
    assert.equal((await fetch(`${sqlBase}/ITEM${suffix}`)).status, 400);
  }
  assert.equal(calls.length, 0);
  assert.equal((await fetch(`${sqlBase}/DISABLED`)).status, 404);
  let response = await fetch(`${sqlBase}/ITEM`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  let result = await response.json();
  assert.equal(result.status, 'Failed');
  assert.equal(result.errorMessage, 'Order missing');
  assert.deepEqual(result.resultSets, JSON.parse(output).resultSets);
  assert.ok(Number.isFinite(Date.parse(result.checkedAt)));
  assert.equal(calls[0].operation, 'monitoring-query');
  assert.deepEqual(calls[0].parameters, { authentication:'Windows (service account)', username:'', password:'', query:'DECLARE @a int = 15;\nSET @a = 15;\nSELECT 120, 120;' });
  const updatedSignal = { ...sqlSignal, frequency:0, overdue:1440 };
  assert.equal((await api.save({ ...config, sqlConnections:[{ ...sqlConnection, server:'SQL-NEW', database:'DB-NEW' }], sqlSignals:[updatedSignal] })).status, 200);
  const updatedList = await (await fetch(base)).json();
  assert.equal(updatedList[1].server, 'SQL-NEW');
  assert.equal(updatedList[1].database, 'DB-NEW');
  output = JSON.stringify({ resultSets:[{ columns:['STATUS','errormessage'], rows:[['OK',null]] }] });
  result = await (await fetch(`${sqlBase}/ITEM`)).json();
  assert.equal(result.status, 'OK');
  assert.equal(result.errorMessage, null);
  assert.equal(calls[1].parameters.query, 'DECLARE @a int = 0;\nSET @a = 0;\nSELECT 1440, 1440;');
  const maxFrequency = { ...sqlSignal, frequency:60, overdue:0, query:'SELECT {ExpectedFrequencyInMin}, {OverdueWhenNothingInMin}, {Other};' };
  assert.equal((await api.save({ ...config, sqlSignals:[maxFrequency] })).status, 200);
  await fetch(`${sqlBase}/ITEM`);
  assert.equal(calls[2].parameters.query, 'SELECT 60, 0, {Other};');
  assert.equal((await api.save({ ...config, sqlSignals:[{ ...sqlSignal, query:"SELECT '{LastUTCTimeStamp}';" }] })).status, 200);
  for (const hours of [1, 6, 24, 168, 720]) {
    const before = Date.now();
    assert.equal((await fetch(`${sqlBase}/ITEM?hours=${hours}`)).status, 200);
    const after = Date.now();
    const sent = calls.at(-1).parameters.query;
    const timestamp = Date.parse(sent.match(/SELECT '([^']+)';/)[1]);
    assert.ok(timestamp >= before - hours * 3600000 && timestamp <= after - hours * 3600000);
  }
  for (const resultSets of [
    [], [{ columns:['Status','ErrorMessage'], rows:[] }],
    [{ columns:['Status','ErrorMessage'], rows:[['Other',null]] }],
    [{ columns:['Status','ErrorMessage'], rows:[[null,'error']] }],
    [{ columns:['Status'], rows:[['OK']] }],
    [{ columns:['Status','status','ErrorMessage'], rows:[['OK','OK',null]] }]
  ]) {
    output = JSON.stringify({ resultSets });
    response = await fetch(`${sqlBase}/ITEM?refresh=1`);
    assert.equal(response.status, 502);
    const invalid = await response.json();
    assert.match(invalid.message, /first result table/i);
    assert.deepEqual(invalid.resultSets, resultSets);
  }
  output = JSON.stringify({ resultSets:[{ columns:['Status'], rows:[[42]] }] });
  assert.equal((await fetch(`${sqlBase}/ITEM`)).status, 502);
  output = 'invalid json';
  assert.equal((await fetch(`${sqlBase}/ITEM`)).status, 502);
  output = new Error('SQL execution failed');
  assert.equal((await fetch(`${sqlBase}/ITEM`)).status, 502);
  const script = await readFile(new URL('./sql-server.ps1', import.meta.url), 'utf8');
  assert.match(script, /\$command\.CommandType = \[System\.Data\.CommandType\]::Text/);
  assert.match(script, /\$command\.CommandText = \$configuration\.query/);
  assert.match(script, /Read-SqlResultSets \$reader/);
});

test('SQL result reader serializes all tables, rows, NULLs and binary values', t => {
  if (process.platform !== 'win32') return t.skip('Windows PowerShell is required.');
  const helper = fileURLToPath(new URL('./sql-resultsets.ps1', import.meta.url)).replaceAll("'", "''");
  const script = `
    . '${helper}'
    $data = New-Object System.Data.DataSet
    $first = New-Object System.Data.DataTable
    [void]$first.Columns.Add('Status', [string]); [void]$first.Columns.Add('ErrorMessage', [string])
    $row = $first.NewRow(); $row[0] = 'OK'; $row[1] = [DBNull]::Value; $first.Rows.Add($row)
    [void]$data.Tables.Add($first)
    $second = New-Object System.Data.DataTable
    [void]$second.Columns.Add('Id', [int]); [void]$second.Columns.Add('Data', [byte[]])
    $row = $second.NewRow(); $row[0] = 42; $row[1] = [byte[]](0, 255); $second.Rows.Add($row)
    [void]$data.Tables.Add($second)
    $empty = New-Object System.Data.DataTable; [void]$empty.Columns.Add('Empty', [string]); [void]$data.Tables.Add($empty)
    $reader = $data.CreateDataReader()
    [ordered]@{ resultSets = (Read-SqlResultSets $reader) } | ConvertTo-Json -Depth 6 -Compress
  `;
  const actual = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding:'utf8' }));
  assert.deepEqual(actual.resultSets, [
    { columns:['Status','ErrorMessage'], rows:[['OK',null]] },
    { columns:['Id','Data'], rows:[['42','AP8=']] },
    { columns:['Empty'], rows:[] }
  ]);
});

test('SQL and SFTP authentication credentials are DPAPI-protected and omitted from API reads', async t => {
  if (process.platform !== 'win32') return t.skip('Windows DPAPI is required.');
  const directory = await mkdtemp(join(tmpdir(), 'signal-protected-credentials-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'configuration.json');
  const operations = [];
  const api = await serveConfiguration(t, file, {
    platform: 'win32',
    sqlOperation: async (connection, operation, parameters) => {
      operations.push({ connection, operation, parameters });
      if (operation === 'monitoring-query') return JSON.stringify({ resultSets:[{ columns:['Status','ErrorMessage'], rows:[['OK',null]] }] });
      return 'tested';
    }
  });
  const configuration = {
    connection: { server: 'SQL', database: 'DB', timeout: 30 }, paths: [], flowChecks: [], fileSignals: [],
    sqlConnections: [{
      id: 'erp', name: 'BAAN_ERP', server: 'erpdb01', database: 'baan_prd',
      authentication: 'SQL account', username: 'admin', password: 'sql-secret', timeout: 30
    }],
    sftpServers: [{
      id: 'customer-b', name: 'CUST_B_SFTP', host: 'sftp.customer-b.net', port: 2222,
      username: 'jb_plant', authentication: 'Password', password: 'sftp-secret', privateKeyFile: ''
    }]
  };
  assert.equal((await api.save(configuration)).status, 200);
  const publicConfiguration = await (await api.get()).json();
  assert.equal(publicConfiguration.sqlConnections[0].hasSecret, true);
  assert.equal(publicConfiguration.sftpServers[0].hasSecret, true);
  assert.equal('password' in publicConfiguration.sqlConnections[0], false);
  assert.equal('password' in publicConfiguration.sftpServers[0], false);
  const stored = await readFile(file, 'utf8');
  assert.doesNotMatch(stored, /sql-secret|sftp-secret/);
  const storedConfiguration = JSON.parse(stored);
  assert.ok(storedConfiguration.sqlConnections[0]._secret);
  assert.ok(storedConfiguration.sftpServers[0]._secret);
  const updated = {
    ...configuration,
    sqlConnections: [{ ...publicConfiguration.sqlConnections[0], password: '' }],
    sftpServers: [{ ...publicConfiguration.sftpServers[0], password: '' }]
  };
  assert.equal((await api.save(updated)).status, 200);
  assert.equal((await (await api.get()).json()).sqlConnections[0].hasSecret, true);
  assert.equal((await (await api.get()).json()).sftpServers[0].hasSecret, true);
  const testResult = await api.testSqlConnection({
    id: 'erp', server: 'erpdb01', database: 'baan_prd', timeout: 30,
    authentication: 'SQL account', username: 'admin'
  });
  assert.equal(testResult.status, 200);
  assert.equal((await testResult.json()).success, true);
  assert.deepEqual(operations[0], {
    connection: { server: 'erpdb01', database: 'baan_prd', timeout: 30 },
    operation: 'test',
    parameters: { authentication: 'SQL account', username: 'admin', password: 'sql-secret' }
  });
  const monitoringConfig = { ...updated, sqlSignals:[{ ...newSqlSignal(), code:'SQLMON', connectionId:'erp', query:"SELECT 'OK' AS Status, NULL AS ErrorMessage" }] };
  assert.equal((await api.save(monitoringConfig)).status, 200);
  const monitoringResponse = await fetch(`http://127.0.0.1:${api.server.address().port}/api/monitoring-sql/SQLMON`);
  assert.equal(operations[1].operation, 'monitoring-query');
  assert.equal(operations[1].parameters.password, 'sql-secret');
  assert.equal(monitoringResponse.status, 200);
  assert.equal((await monitoringResponse.json()).status, 'OK');
});

test('Windows impersonation credentials work for saved SQL signals and flow checks', async t => {
  if (process.platform !== 'win32') return t.skip('Windows DPAPI is required.');
  const directory = await mkdtemp(join(tmpdir(), 'signal-windows-credentials-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const operations = [];
  const file = join(directory, 'configuration.json');
  const api = await serveConfiguration(t, file, {
    platform: 'win32',
    sqlOperation: async (_connection, operation, parameters) => {
      operations.push({ operation, parameters });
      if (operation === 'monitoring-query') return JSON.stringify({ resultSets:[{ columns:['Status','ErrorMessage'], rows:[['OK',null]] }] });
      if (operation === 'flow') return JSON.stringify({ hasRecords:true, resultSets:[{ columns:['PartID'], rows:[['123']] }] });
      if (operation === 'drilldown') return JSON.stringify({ hasRecords:true, resultSets:[{ columns:['Name'], rows:[['part']] }] });
      return 'tested';
    }
  });
  const connection = { id:'local', name:'Local', server:'sql', database:'db', timeout:30,
    authentication:'Windows (service account)', username:'DOMAIN\\user', password:'test-secret' };
  const config = { connection:{ timeout:30 }, paths:[], fileSignals:[], sftpServers:[],
    sqlConnections:[connection],
    sqlSignals:[{ ...newSqlSignal(), code:'SFCCOM', connectionId:'local', query:"SELECT 'OK' AS Status, NULL AS ErrorMessage" }],
    flowChecks:[{ name:'Flow', connectionId:'local', query:'SELECT 1', enabled:true }] };
  assert.equal((await api.save(config)).status, 200);
  const base = `http://127.0.0.1:${api.server.address().port}`;
  const publicConnection = (await (await api.get()).json()).sqlConnections[0];
  assert.equal(publicConnection.hasSecret, true);
  assert.equal('password' in publicConnection, false);
  assert.equal('_secret' in publicConnection, false);
  assert.equal((await api.testSqlConnection({ ...connection, password:'' })).status, 200);
  const signalResponse = await fetch(`${base}/api/monitoring-sql/SFCCOM`);
  assert.equal(signalResponse.status, 200);
  assert.equal((await signalResponse.json()).status, 'OK');
  const flowResponse = await fetch(`${base}/api/flow-checking`, {
    method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify({ serialNumber:'SN' })
  });
  const flow = await flowResponse.json();
  assert.equal(flowResponse.status, 200);
  assert.equal(flow.results[0].error, null);
  const cell = flow.results[0].resultSets[0];
  const drilldownResponse = await fetch(`${base}/api/flow-checking/drilldown`, {
    method:'POST', headers:{ 'Content-Type':'application/json' },
    body:JSON.stringify({ index:0, column:'PartID', value:'123', token:cell.drilldowns[0][0] })
  });
  assert.equal(drilldownResponse.status, 200);
  assert.deepEqual(operations.map(({ operation }) => operation), ['test', 'monitoring-query', 'flow', 'drilldown']);
  for (const { parameters } of operations) {
    assert.equal(parameters.username, connection.username);
    assert.equal(parameters.password, connection.password);
  }
  const stored = JSON.parse(await readFile(file, 'utf8'));
  delete stored.sqlConnections[0]._secret;
  await writeFile(file, JSON.stringify(stored));
  assert.equal((await fetch(`${base}/api/monitoring-sql/SFCCOM`)).status, 502);
  assert.equal(operations.length, 4, 'A missing password must not run a SQL operation');
});

test('Configuration export and staged import round-trip all sections without writing until save', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'signal-config-transfer-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  const file = join(directory, 'configuration.json');
  const api = await serveConfiguration(t, file);
  const transfer = (action, body) => fetch(`http://127.0.0.1:${api.server.address().port}/api/admin/configuration/${action}`, {
    method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(body)
  });
  const configuration = {
    connection:{ server:'SQL', database:'DB', timeout:30 },
    paths:[{ name:'Inbox', value:'C:\\signals', monitoring:false, signalType:'Custom', threshold:9 }],
    flowChecks:[{ name:'Flow', server:'OTHER', database:'FlowDB', query:"SELECT N'Unicode \u4e2d' WHERE sn=@sn", enabled:false, checkFileExists:true, filePath:'C:\\flow' }],
    fileSignals:[{ ...newFileSignal(), code:'FILE', pattern:'*.xml' }],
    sqlConnections:[{ id:'sql', name:'SQL connection', server:'SERVER', database:'SIGNALS', timeout:45, authentication:'Windows (service account)', username:'' }],
    sftpServers:[{ id:'sftp', name:'SFTP', host:'files', port:22, username:'reader', authentication:'Private key file', privateKeyFile:'C:\\keys\\reader.ppk' }],
    sqlSignals:[{ ...newSqlSignal(), code:'SQL', connectionId:'sql', query:"SELECT 'OK' AS Status, NULL AS ErrorMessage" }]
  };
  assert.equal((await api.save(configuration)).status, 200);
  const original = await readFile(file, 'utf8');
  const response = await transfer('export', { ...configuration, connection:{ ...configuration.connection, timeout:45 } });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-disposition'), /attachment/);
  const exported = await response.json();
  assert.equal(exported.version, 1);
  assert.deepEqual(exported.configuration.connection, { timeout:45 });
  for (const section of ['paths','flowChecks','fileSignals','sqlSignals']) assert.deepEqual(exported.configuration[section], configuration[section]);
  assert.equal(await readFile(file, 'utf8'), original);
  const imported = await transfer('import', exported);
  assert.equal(imported.status, 200);
  const staged = (await imported.json()).configuration;
  assert.equal(await readFile(file, 'utf8'), original);
  assert.equal((await api.save(staged)).status, 200);
  assert.deepEqual((await (await api.get()).json()).connection, { timeout:45 });
  const legacy = { ...exported, configuration: { ...exported.configuration, connection: { server:'OLD', database:'OLDDB', timeout:17 } } };
  const legacyImport = await transfer('import', legacy);
  assert.equal(legacyImport.status, 200);
  assert.deepEqual((await legacyImport.json()).configuration.connection, { timeout:17 });
  const saved = await readFile(file, 'utf8');
  for (const invalid of [
    {}, { ...exported, version:2 },
    { ...exported, configuration:{ ...exported.configuration, paths:undefined } },
    { ...exported, configuration:{ ...exported.configuration, sqlSignals:[{ ...configuration.sqlSignals[0], connectionId:'missing' }] } }
  ]) {
    assert.equal((await transfer('import', invalid)).status, 400);
    assert.equal(await readFile(file, 'utf8'), saved);
  }
});

test('Import keeps local connections and Portal Admin users, re-links references and adds unknown connections', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'signal-config-keep-local-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  const file = join(directory, 'configuration.json');
  const api = await serveConfiguration(t, file);
  const transfer = (action, body) => fetch(`http://127.0.0.1:${api.server.address().port}/api/admin/configuration${action ? `/${action}` : ''}`, {
    method:'POST', headers:{ 'Content-Type':'application/json', 'X-IIS-User':'DOMAIN\\Me' }, body:JSON.stringify(body)
  });
  const sql = (id, name, server) => ({ id, name, server, database:'DB', timeout:30, authentication:'Windows (service account)', username:'' });
  const flow = (name, connectionId) => ({ name, connectionId, query:'SELECT 1 AS Found WHERE @sn IS NOT NULL', enabled:true, checkFileExists:false, filePath:'' });
  const local = {
    connection:{ timeout:30 }, paths:[], fileSignals:[], sqlSignals:[], fileImpersonations:[], portalAdmins:['DOMAIN\\Me'],
    flowChecks:[flow('Local flow', 'local-prod')],
    sqlConnections:[sql('local-prod', 'Production DB', 'LOCALSQL'), sql('shared-id', 'Local reporting', 'LOCALREPORT')],
    sftpServers:[{ id:'local-sftp', name:'Local SFTP', host:'local-files', port:22, username:'reader', authentication:'Private key file', privateKeyFile:'C:\\keys\\local' }]
  };
  assert.equal((await api.save(local)).status, 200);
  const original = await readFile(file, 'utf8');
  const exported = { format:'signal-central-configuration', version:1, configuration:{
    connection:{ timeout:60 }, paths:[], fileSignals:[], fileImpersonations:[], portalAdmins:['OTHER\\Admin'],
    flowChecks:[flow('By name', 'remote-prod'), flow('By id', 'shared-id'), flow('New connection', 'remote-new')],
    sqlSignals:[{ ...newSqlSignal(), code:'SIG', connectionId:'remote-prod', query:"SELECT 'OK' AS Status, NULL AS ErrorMessage" }],
    sqlConnections:[sql('remote-prod', ' production db ', 'REMOTESQL'), sql('shared-id', 'Remote reporting', 'REMOTEREPORT'), sql('remote-new', 'Archive', 'ARCHIVESQL')],
    sftpServers:[{ id:'remote-sftp', name:'local sftp', host:'remote-files', port:22, username:'other', authentication:'Private key file', privateKeyFile:'C:\\keys\\remote' }]
  } };
  const response = await transfer('import', exported);
  assert.equal(response.status, 200);
  const result = await response.json();
  const staged = result.configuration;
  assert.deepEqual(result.addedConnections, ['Archive']);
  assert.deepEqual(staged.sqlConnections.map(item => [item.id, item.name, item.server]), [
    ['local-prod', 'Production DB', 'LOCALSQL'], ['shared-id', 'Local reporting', 'LOCALREPORT'], ['remote-new', 'Archive', 'ARCHIVESQL']
  ]);
  assert.deepEqual(staged.sftpServers.map(item => [item.id, item.host]), [['local-sftp', 'local-files']]);
  assert.deepEqual(staged.flowChecks.map(check => check.connectionId), ['local-prod', 'shared-id', 'remote-new']);
  assert.equal(staged.sqlSignals[0].connectionId, 'local-prod');
  assert.deepEqual(staged.portalAdmins, ['DOMAIN\\Me']);
  assert.deepEqual(staged.connection, { timeout:60 });
  assert.equal(await readFile(file, 'utf8'), original, 'Import must not write until Save configuration');
  assert.equal((await transfer('', staged)).status, 200);
  const stored = JSON.parse(await readFile(file, 'utf8'));
  assert.deepEqual(stored.portalAdmins, ['DOMAIN\\Me']);
  assert.deepEqual(stored.sqlConnections.map(item => item.server), ['LOCALSQL', 'LOCALREPORT', 'ARCHIVESQL']);
  assert.deepEqual(stored.flowChecks.map(check => check.name), ['By name', 'By id', 'New connection']);
});

test('Configuration transfer preserves DPAPI credentials and rejects undecryptable imports', async t => {
  if (process.platform !== 'win32') return t.skip('Windows DPAPI is required.');
  const directory = await mkdtemp(join(tmpdir(), 'signal-config-secret-transfer-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  const file = join(directory, 'configuration.json');
  const api = await serveConfiguration(t, file, { platform:'win32' });
  const transfer = (action, body) => fetch(`http://127.0.0.1:${api.server.address().port}/api/admin/configuration/${action}`, {
    method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(body)
  });
  const config = {
    connection:{ server:'SQL', database:'DB', timeout:30 }, paths:[], flowChecks:[], fileSignals:[], sqlSignals:[],
    sqlConnections:[{ id:'sql', name:'SQL', server:'SERVER', database:'DB', timeout:30, authentication:'SQL account', username:'reader', password:'sql-export-secret' }],
    sftpServers:[{ id:'sftp', name:'SFTP', host:'files', port:22, username:'reader', authentication:'Private key file', privateKeyFile:'C:\\keys\\id', password:'key-export-secret' }]
  };
  assert.equal((await api.save(config)).status, 200);
  const publicConfig = await (await api.get()).json();
  const response = await transfer('export', publicConfig);
  assert.equal(response.status, 200);
  const exported = await response.json();
  assert.doesNotMatch(JSON.stringify(exported), /sql-export-secret|key-export-secret|"password"/);
  assert.ok(exported.configuration.sqlConnections[0].protectedSecret);
  assert.ok(exported.configuration.sftpServers[0].protectedSecret);
  assert.equal('protectedSecret' in publicConfig.sqlConnections[0], false);
  const matched = structuredClone(exported);
  matched.configuration.sqlConnections[0].protectedSecret = 'not-a-dpapi-secret';
  const before = JSON.parse(await readFile(file, 'utf8'));
  const matchedResponse = await transfer('import', matched);
  assert.equal(matchedResponse.status, 200, 'A connection that exists on this machine is kept, so its imported credential is ignored');
  const keptStaged = (await matchedResponse.json()).configuration;
  assert.equal(keptStaged.sqlConnections[0].hasSecret, true);
  assert.equal('protectedSecret' in keptStaged.sqlConnections[0], false);
  assert.equal((await api.save(keptStaged)).status, 200);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).sqlConnections[0]._secret, before.sqlConnections[0]._secret);
  assert.equal((await api.save({ ...config, sqlConnections:[], sftpServers:[] })).status, 200);
  const invalid = structuredClone(exported);
  invalid.configuration.sqlConnections[0].protectedSecret = 'not-a-dpapi-secret';
  const bad = await transfer('import', invalid);
  assert.equal(bad.status, 400);
  assert.match((await bad.json()).message, /same Windows account and machine/);
  const stagedResponse = await transfer('import', exported);
  assert.equal(stagedResponse.status, 200);
  const staged = (await stagedResponse.json()).configuration;
  assert.equal((await (await api.get()).json()).sqlConnections.length, 0);
  assert.equal((await api.save(staged)).status, 200);
  const stored = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(stored.sqlConnections[0]._secret, exported.configuration.sqlConnections[0].protectedSecret);
  assert.equal(stored.sftpServers[0]._secret, exported.configuration.sftpServers[0].protectedSecret);
  assert.equal('protectedSecret' in stored.sqlConnections[0], false);
});

test('Portable configuration transfer requires credentials to be re-entered on the destination', async t => {
  if (process.platform !== 'win32') return t.skip('Windows DPAPI is required.');
  const directory = await mkdtemp(join(tmpdir(), 'signal-portable-transfer-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  const source = await serveConfiguration(t, join(directory, 'source.json'), { platform:'win32' });
  const destinationFile = join(directory, 'destination.json');
  const destination = await serveConfiguration(t, destinationFile, { platform:'win32' });
  const config = {
    connection:{ timeout:30 }, paths:[], flowChecks:[], fileSignals:[], sqlSignals:[],
    sqlConnections:[
      { id:'sql', name:'SQL', server:'SERVER', database:'DB', timeout:30, authentication:'Windows (service account)', username:'DOMAIN\\reader', password:'source-sql-password' },
      { id:'login', name:'SQL login', server:'SERVER', database:'DB', timeout:30, authentication:'SQL account', username:'reader', password:'source-login-password' },
      { id:'service', name:'Service account', server:'SERVER', database:'DB', timeout:30, authentication:'Windows (service account)', username:'' }
    ],
    sftpServers:[
      { id:'sftp', name:'SFTP', host:'files', port:22, username:'reader', authentication:'Private key file', privateKeyFile:'C:\\keys\\id', password:'source-key-passphrase' },
      { id:'password', name:'SFTP password', host:'files', port:22, username:'reader', authentication:'Password', privateKeyFile:'', password:'source-sftp-password' }
    ]
  };
  assert.equal((await source.save(config)).status, 200);
  assert.equal((await destination.save({ ...config, sqlConnections:[], sftpServers:[] })).status, 200);
  const transfer = (api, action, body) => fetch(`http://127.0.0.1:${api.server.address().port}/api/admin/configuration/${action}`, {
    method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(body)
  });
  const sourcePublic = await (await source.get()).json();
  const response = await transfer(source, 'export', { ...sourcePublic, portable:true });
  assert.equal(response.status, 200);
  const exported = await response.json();
  assert.equal(exported.credentialsOmitted, true);
  assert.doesNotMatch(JSON.stringify(exported), /source-sql-password|source-login-password|source-key-passphrase|source-sftp-password|protectedSecret|"password"\s*:/);
  assert.equal(exported.configuration.sqlConnections[0].requiresPassword, true);
  assert.equal(exported.configuration.sqlConnections[1].requiresPassword, true);
  assert.equal(exported.configuration.sqlConnections[2].requiresPassword, false);
  assert.equal(exported.configuration.sftpServers[0].requiresPassword, true);
  assert.equal(exported.configuration.sftpServers[1].requiresPassword, true);
  const original = await readFile(destinationFile, 'utf8');
  const imported = await transfer(destination, 'import', exported);
  assert.equal(imported.status, 200);
  const staged = (await imported.json()).configuration;
  assert.equal(await readFile(destinationFile, 'utf8'), original);
  assert.equal((await destination.save(staged)).status, 400);
  assert.equal((await destination.testSqlConnection(staged.sqlConnections[0])).status, 400);
  assert.equal(await readFile(destinationFile, 'utf8'), original);
  staged.sqlConnections[0].password = 'new-sql-password';
  staged.sqlConnections[1].password = 'new-login-password';
  assert.equal((await destination.save(staged)).status, 400);
  staged.sftpServers[0].password = 'new-key-passphrase';
  assert.equal((await destination.save(staged)).status, 400);
  staged.sftpServers[1].password = 'new-sftp-password';
  assert.equal((await destination.save(staged)).status, 200);
  const stored = JSON.parse(await readFile(destinationFile, 'utf8'));
  assert.ok(stored.sqlConnections[0]._secret);
  assert.ok(stored.sftpServers[0]._secret);
  assert.equal('requiresPassword' in stored.sqlConnections[0], false);
  assert.equal('requiresPassword' in stored.sftpServers[0], false);
  const again = await transfer(destination, 'import', exported);
  assert.equal(again.status, 200);
  const keptStaged = (await again.json()).configuration;
  assert.ok([...keptStaged.sqlConnections, ...keptStaged.sftpServers].every(item => !item.requiresPassword), 'Connections already on this machine keep their saved passwords');
  assert.equal((await destination.save(keptStaged)).status, 200);
  const kept = JSON.parse(await readFile(destinationFile, 'utf8'));
  assert.deepEqual(kept.sqlConnections.map(item => item._secret), stored.sqlConnections.map(item => item._secret));
  assert.deepEqual(kept.sftpServers.map(item => item._secret), stored.sftpServers.map(item => item._secret));
  const invalid = structuredClone(exported);
  invalid.configuration.sqlConnections[0].protectedSecret = 'not-a-dpapi-secret';
  assert.equal((await transfer(destination, 'import', invalid)).status, 400);
});

test('Flow types migrate legacy checks, persist, export, and execute only the selected type', async t => {
  const directory=await mkdtemp(join(tmpdir(),'signal-flow-types-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const file=join(directory,'configuration.json');
  const calls=[];
  const api=await serveConfiguration(t,file,{platform:'win32',sqlOperation:async (_connection,_operation,parameters)=>{
    calls.push(parameters.query);
    return JSON.stringify({hasRecords:false,resultSets:[]});
  }});
  const legacy={connection:{server:'SQL',database:'DB',timeout:30},paths:[],flowChecks:[
    {name:'Existing',server:'SQL',database:'DB',query:'SELECT * FROM Existing',enabled:true,checkFileExists:false,filePath:''}
  ]};
  await writeFile(file,JSON.stringify(legacy));
  const config=await (await api.get()).json();
  assert.deepEqual(config.flowTypes,[{id:'unit-flow-type',name:'unit flow type',description:'Unit flow checks'}]);
  const next={...config,flowTypes:[...config.flowTypes,{id:'package',name:'Package flow',description:'Package checks'}],
    flowChecks:[...config.flowChecks,{...config.flowChecks[0],flowTypeId:'package',name:'Package',query:'SELECT * FROM Packages'}]};
  assert.equal((await api.save(next)).status,200);
  const post=body=>fetch(`http://127.0.0.1:${api.server.address().port}/api/flow-checking`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await post({serialNumber:'SN',flowTypeId:'package'})).status,200);
  assert.deepEqual(calls,['SELECT * FROM Packages']);
  const unit=await (await post({serialNumber:'SN',flowTypeId:'unit-flow-type'})).json();
  assert.equal(unit.results[0].name,'Existing');
  assert.deepEqual(calls,['SELECT * FROM Packages','SELECT * FROM Existing']);
  assert.equal((await post({serialNumber:'SN',flowTypeId:'missing'})).status,400);
  for(const invalid of [
    {...next,flowTypes:[]},
    {...next,flowTypes:[...next.flowTypes,{id:'duplicate',name:' PACKAGE FLOW ',description:''}]},
    {...next,flowChecks:[{...next.flowChecks[0],flowTypeId:'missing'}]}
  ])assert.equal((await api.save(invalid)).status,400);
  const restarted=await serveConfiguration(t,file);
  assert.deepEqual((await (await restarted.get()).json()).flowTypes,next.flowTypes);
  const exported=await fetch(`http://127.0.0.1:${api.server.address().port}/api/admin/configuration/export`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(next)});
  assert.deepEqual((await exported.json()).configuration.flowTypes,next.flowTypes);
});

test('Flow query table identification handles SQL names, comments and literals', () => {
  for (const [query, expected] of [
    ['SELECT * FROM Units WHERE sn=@sn', 'Units'],
    ['SELECT * FROM [my db].[dbo].[Part Table] AS p JOIN Other o ON 1=1', '[my db].[dbo].[Part Table]'],
    ['SELECT * FROM "dbo"."Unit"', '"dbo"."Unit"'],
    ["SELECT 'FROM fake' AS text -- FROM nope\n FROM dbo.Real", 'dbo.Real'],
    ['/* FROM fake */ SELECT * FROM (SELECT * FROM [Actual]) q', '[Actual]'],
    ['WITH x AS (SELECT * FROM dbo.Source) SELECT * FROM x', 'dbo.Source'],
    ['SELECT 1', null],
    ['SELECT * FROM OPENJSON(@sn)', null],
    ['SELECT * FROM #temp', '#temp']
  ]) assert.equal(firstFlowQueryTable(query), expected, query);
});

test('Flow sample queries bind @sn, ignore their comments and follow the file check mode', () => {
  for (const checkFileExists of [false, true]) {
    const sample = sampleFlowQuery({ checkFileExists });
    const code = sample.slice(sample.indexOf('*/') + 2);
    assert.equal(firstFlowQueryTable(sample), 'dbo.ffSerialNumber');
    assert.match(code, /WHERE sn\.Value = @sn;/);
    assert.doesNotMatch(code, /DECLARE\s+@sn/i);
    assert.doesNotMatch(code, /'[^'\r\n]*@sn/);
  }
  assert.match(sampleFlowQuery(), /Result set 2/);
  assert.match(sampleFlowQuery(), /double-click opens ffUnit/);
  assert.match(sampleFlowQuery({ checkFileExists: true }), /FIRST COLUMN of the FIRST ROW/);
  assert.match(sampleFlowQuery({ checkFileExists: true }), /\\\\server\\share\\ABC123\.xml/);
});

test('Flow execution uses saved queries and bound serial numbers with independent results', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'signal-flow-run-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const calls = [];
  const api = await serveConfiguration(t, join(directory, 'configuration.json'), {
    platform: 'win32',
    sqlOperation: async (...args) => {
      calls.push(args);
      if(args[0].server==='Broken')throw new Error('Query denied.');
      return JSON.stringify({ hasRecords: args[0].server==='Found', resultSets: [{columns:['ID','ID'],rows:args[0].server==='Found'?[['42',null],['43','世界']]:[]}] });
    }
  });
  const post=body=>fetch(`http://127.0.0.1:${api.server.address().port}/api/flow-checking`,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
  });
  assert.equal((await post({serialNumber:' '})).status,400);
  const checks=['Found','Broken','Empty'].map(server=>({name:server,server,database:'FlowDB',query:'SELECT * FROM Units WHERE SN = @sn'}));
  await api.save({connection:{server:'Default',database:'DefaultDB',timeout:15},paths:[],flowChecks:checks});
  const serialNumber="SN'世界; DROP TABLE Units;--";
  const response=await post({serialNumber,query:'untrusted client query'});
  assert.equal(response.status,200);
  assert.deepEqual((await response.json()).results,[
    {name:'Found',hasRecords:true,error:null,resultSets:[{columns:['ID','ID'],rows:[['42',null],['43','世界']]}],source:'Units',checkIndex:0},{name:'Broken',hasRecords:null,error:'Query denied.'},{name:'Empty',hasRecords:false,error:null,resultSets:[{columns:['ID','ID'],rows:[]}],source:'Units'}
  ]);
  assert.equal(calls.length,3);
  assert.deepEqual(calls[0],[{server:'Found',database:'FlowDB',timeout:15},'flow',{query:checks[0].query,serialNumber,includeRows:true}]);
});

test('Disabled flow checks are skipped and drill-down uses the saved check index', async t => {
  const directory=await mkdtemp(join(tmpdir(),'signal-enabled-flow-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const calls=[];
  const api=await serveConfiguration(t,join(directory,'configuration.json'),{
    platform:'win32',
    sqlOperation:async (settings,operation,params)=>{
      calls.push({server:settings.server,operation});
      if(operation==='drilldown')return JSON.stringify({hasRecords:true,resultSets:[{columns:['ID'],rows:[[params.value]]}]});
      return JSON.stringify({hasRecords:true,resultSets:[{columns:['PartID'],rows:[['42']]}]});
    }
  });
  const flowChecks=['First','Disabled','Last'].map((name,index)=>({name,server:name,database:'DB',query:'SELECT 1',enabled:index!==1}));
  const config={connection:{server:'Default',database:'DB',timeout:15},paths:[],flowChecks};
  await api.save(config);
  const post=(path,body)=>fetch(`http://127.0.0.1:${api.server.address().port}/api/flow-checking${path}`,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
  });
  const body=await (await post('',{serialNumber:'SN'})).json();
  assert.deepEqual(body.results.map(item=>item.name),['First','Last']);
  assert.deepEqual(calls.map(call=>call.server),['First','Last']);
  const last=body.results[1];
  assert.equal(last.checkIndex,2);
  const detail=await post('/drilldown',{index:last.checkIndex,column:'PartID',value:'42',token:last.resultSets[0].drilldowns[0][0]});
  assert.equal(detail.status,200);
  assert.equal(calls.at(-1).server,'Last');
  await api.save({...config,flowChecks:flowChecks.map(check=>({...check,enabled:false}))});
  assert.deepEqual((await (await post('',{serialNumber:'SN'})).json()).results,[]);
  assert.equal((await post('/drilldown',{index:2,column:'PartID',value:'42',token:last.resultSets[0].drilldowns[0][0]})).status,400);
});

test('Flow checks run concurrently with a limit and return results in configured order', async t => {
  const directory=await mkdtemp(join(tmpdir(),'signal-flow-concurrency-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const started=[];
  const pending=new Map();
  let cleaningUp=false;
  const api=await serveConfiguration(t,join(directory,'configuration.json'),{
    platform:'win32',
    sqlOperation:settings=>new Promise((resolve,reject)=>{
      if(cleaningUp){reject(new Error('Test cleanup'));return}
      started.push(settings.server);
      pending.set(settings.server,{resolve,reject});
    })
  });
  const checks=Array.from({length:7},(_,i)=>({name:`Check${i}`,server:`Check${i}`,database:'DB',query:'SELECT 1'}));
  assert.equal((await api.save({connection:{server:'Default',database:'DB',timeout:15},paths:[],flowChecks:checks})).status,200);
  const responsePromise=fetch(`http://127.0.0.1:${api.server.address().port}/api/flow-checking`,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({serialNumber:'SN'})
  });
  const waitFor=async condition=>{
    const deadline=Date.now()+1500;
    while(!condition()&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,10));
    assert.ok(condition(),'Expected concurrent checks to start');
  };
  const complete=name=>pending.get(name).resolve(JSON.stringify({hasRecords:true,resultSets:[{columns:['PartID'],rows:[[name]]}]}));
  try {
    await waitFor(()=>started.length>=5);
    assert.deepEqual(started,checks.slice(0,5).map(check=>check.name));
    complete('Check4');
    await waitFor(()=>started.length===6);
    pending.get('Check3').reject(new Error('Query failed.'));
    await waitFor(()=>started.length===7);
    for(const name of ['Check6','Check5','Check2','Check1','Check0'])complete(name);
    const results=(await (await responsePromise).json()).results;
    assert.deepEqual(results.map(result=>result.name),checks.map(check=>check.name));
    assert.equal(results[3].error,'Query failed.');
    assert.ok(results.filter(result=>!result.error).every(result=>result.hasRecords));
    assert.ok(results[6].resultSets[0].drilldowns[0][0]);
  } finally {
    cleaningUp=true;
    for(const entry of pending.values())entry.reject(new Error('Test cleanup'));
    await responsePromise.catch(()=>{});
  }
});

test('Flow file checks search the configured path for the first returned column value',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'signal-flow-files-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const folder=join(directory,'drop');
  await mkdir(folder);
  await mkdir(join(folder,'a-directory'));
  await writeFile(join(folder,'SN-1.xml'),'x');
  await writeFile(join(directory,'outside.xml'),'x');
  const values={Found:'  SN-1.xml  ',Missing:'  SN-2.xml  ',Directory:'a-directory',Blank:null,Escape:'..\\outside.xml',NoRows:undefined,BadPath:'SN-1.xml'};
  const api=await serveConfiguration(t,join(directory,'configuration.json'),{
    platform:'win32',
    sqlOperation:async (settings,operation,parameters)=>JSON.stringify(settings.server==='NoRows'?{hasRecords:false,firstValue:null}:
      {hasRecords:true,firstValue:values[settings.server],...(parameters.includeRows?{resultSets:[{columns:['FileName'],rows:[[values[settings.server]]]}]}:{})})
  });
  const checks=Object.keys(values).map(server=>({name:server,server,database:'FlowDB',query:'SELECT FileName FROM Units WHERE SN = @sn',checkFileExists:true,filePath:server==='BadPath'?join(directory,'missing'):folder}));
  checks.push({name:'Unchecked',server:'Missing',database:'FlowDB',query:'SELECT 1',checkFileExists:false,filePath:''});
  assert.equal((await api.save({connection:{server:'Default',database:'DefaultDB',timeout:15},paths:[],flowChecks:checks})).status,200);
  const response=await fetch(`http://127.0.0.1:${api.server.address().port}/api/flow-checking`,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({serialNumber:'SN-1'})
  });
  const results=Object.fromEntries((await response.json()).results.map(result=>[result.name,result]));
  assert.deepEqual(results.Found,{name:'Found',hasRecords:true,error:null,filePath:join(folder,'SN-1.xml')});
  assert.deepEqual(results.Missing,{name:'Missing',hasRecords:false,error:null,source:join(folder,'SN-2.xml')});
  assert.deepEqual(results.Directory,{name:'Directory',hasRecords:false,error:null,source:join(folder,'a-directory')});
  assert.deepEqual(results.NoRows,{name:'NoRows',hasRecords:false,error:null,source:folder});
  assert.deepEqual(results.Unchecked,{name:'Unchecked',hasRecords:true,error:null,resultSets:[{columns:['FileName'],rows:[['  SN-2.xml  ']]}],source:'the SQL query',checkIndex:checks.length-1});
  assert.match(results.Blank.error,/did not return a file name/);
  assert.match(results.Escape.error,/not a plain file name/);
  assert.match(results.BadPath.error,/Unable to access network path/);
  for(const name of ['Blank','Escape','BadPath'])assert.equal(results[name].hasRecords,null);
});

test('Flow file checks can use a file-based impersonation to access the network path', async t => {
  if (process.platform !== 'win32') return t.skip('Windows DPAPI is required.');
  const directory=await mkdtemp(join(tmpdir(),'signal-flow-impersonation-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const calls=[];
  const api=await serveConfiguration(t,join(directory,'configuration.json'),{
    platform:'win32',
    sqlOperation:async settings=>JSON.stringify({hasRecords:true,firstValue:{Found:'SN-1.xml',Missing:'SN-2.xml',Denied:'denied.xml'}[settings.server]}),
    fileOperation:async (credentials,operation,path,options)=>{
      calls.push({credentials,operation,path,options});
      if(options?.name==='denied.xml')throw new Error('Access denied');
      return {found:options?.name==='SN-1.xml'};
    }
  });
  const share='\\\\fs\\drop';
  const check=(name,extra={})=>({name,server:name,database:'DB',query:'SELECT FileName FROM Units WHERE SN = @sn',checkFileExists:true,filePath:share,impersonationId:'imp',...extra});
  const base={connection:{timeout:30},paths:[],fileSignals:[],sqlSignals:[],sqlConnections:[],sftpServers:[],
    fileImpersonations:[{id:'imp',name:'Share reader',username:'DOMAIN\\reader',description:'',password:'share-password'}]};
  for(const impersonationId of ['missing','__select__']){
    const rejected=await api.save({...base,flowChecks:[check('Found',{impersonationId})]});
    assert.equal(rejected.status,400);
    assert.match((await rejected.json()).message,/Select an existing file-based impersonation for flow check "Found"/);
  }
  assert.equal((await api.save({...base,flowChecks:[check('Found'),check('Missing'),check('Denied'),check('Plain',{checkFileExists:false,filePath:''})]})).status,200);
  const saved=await (await api.get()).json();
  assert.deepEqual(saved.flowChecks.map(item=>item.impersonationId),['imp','imp','imp',undefined],'The impersonation is kept only for file checks');
  const response=await fetch(`http://127.0.0.1:${api.server.address().port}/api/flow-checking`,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({serialNumber:'SN-1'})
  });
  const results=Object.fromEntries((await response.json()).results.map(result=>[result.name,result]));
  assert.deepEqual(results.Found,{name:'Found',hasRecords:true,error:null,filePath:join(share,'SN-1.xml')});
  assert.deepEqual(results.Missing,{name:'Missing',hasRecords:false,error:null,source:join(share,'SN-2.xml')});
  assert.match(results.Denied.error,/Access denied/);
  assert.equal(results.Denied.hasRecords,null);
  assert.equal(calls.length,3);
  assert.ok(calls.every(call=>call.operation==='exists'&&call.path===share&&
    call.credentials.username==='DOMAIN\\reader'&&call.credentials.password==='share-password'));
  const used=await api.save({...base,fileImpersonations:[],flowChecks:[check('Found')]});
  assert.equal(used.status,400,'An impersonation used by a flow check cannot be removed');
});

test('File signal checks share cached scans and manual refresh replaces the result', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'signal-file-cache-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  const folder = join(directory, 'files');
  await mkdir(folder);
  const signal = { ...newFileSignal(), code:'LOCAL', pattern:'*.txt', format:'TXT', autoRefresh:1,
    paths:[{ role:'WIP / Active', path:folder, subfolders:false }] };
  const api = await serveConfiguration(t, join(directory, 'configuration.json'));
  assert.equal((await api.save({ connection:{ timeout:30 }, paths:[], flowChecks:[], fileSignals:[signal] })).status, 200);
  const url = `http://127.0.0.1:${api.server.address().port}/api/monitoring/LOCAL?hours=24`;
  const initial = await (await fetch(url)).json();
  assert.equal(initial.count, 0);
  await writeFile(join(folder, 'new.txt'), 'hello');
  assert.deepEqual(await (await fetch(url)).json(), initial);
  const updated = await (await fetch(`${url}&refresh=1`)).json();
  assert.equal(updated.count, 1);
  assert.deepEqual(await (await fetch(url)).json(), updated);
});

test('SFTP signals persist with their SFTP server and are monitored through an SFTP session', async t => {
  const directory=await mkdtemp(join(tmpdir(),'signal-sftp-signals-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const now=Date.now();
  const sessions=[];
  const tree={
    '/out/wip':[{name:'a.json',file:true,directory:false,size:2,birthtimeMs:now-60000,modifiedMs:now-60000},{name:'sub',file:false,directory:true}],
    '/out/wip/sub':[{name:'b.json',file:true,directory:false,size:8,birthtimeMs:now-30000,modifiedMs:now-30000}]
  };
  const api=await serveConfiguration(t,join(directory,'configuration.json'),{
    sftpAccess:async (server,secret)=>{
      const session={server,secret,closed:false,reads:[]};
      sessions.push(session);
      return {
        posix:true,
        list:async path=>{ if(!tree[path])throw new Error('No such file'); return tree[path]; },
        read:async path=>{ session.reads.push(path); return path.endsWith('b.json')?'{"needle":1}':'{}'; },
        close:()=>{ session.closed=true; }
      };
    }
  });
  const server={id:'partner',name:'Partner',host:'sftp.example',port:2222,username:'svc',authentication:'Private key file',privateKeyFile:'C:\\keys\\id_ed25519',password:''};
  const signal={...newFileSignal(),code:'PARTNER_OUT',pattern:'*.json',format:'JSON',failedWhen:'Parse error',sftpServerId:'partner',
    paths:[{role:'WIP / Active',path:'/out/wip',subfolders:true}]};
  const base={connection:{timeout:30},paths:[],flowChecks:[],fileSignals:[],sqlSignals:[],sqlConnections:[],sftpServers:[server]};
  for(const sftpServerId of ['missing','']){
    const rejected=await api.save({...base,sftpSignals:[{...signal,sftpServerId}]});
    assert.equal(rejected.status,400);
    assert.match((await rejected.json()).message,/Select an existing SFTP server for signal "PARTNER_OUT"/);
  }
  assert.equal((await api.save({...base,sftpSignals:[signal,{...signal,code:'partner_out'}]})).status,400,'SFTP signal codes are unique');
  assert.equal((await api.save({...base,sftpSignals:[signal]})).status,200);
  assert.equal((await (await api.get()).json()).sftpSignals[0].sftpServerId,'partner');
  const used=await api.save({...base,sftpServers:[],sftpSignals:[signal]});
  assert.equal(used.status,400,'An SFTP server used by a signal cannot be removed');

  const root=`http://127.0.0.1:${api.server.address().port}`;
  const list=await (await fetch(`${root}/api/monitoring`)).json();
  assert.deepEqual(list.find(item=>item.code==='PARTNER_OUT'),{code:'PARTNER_OUT',description:'',group:'ERP',direction:'Inbound',tileOrder:0,
    colour:signal.colour,autoRefresh:60,type:'sftp',server:'Partner',host:'sftp.example'});
  assert.equal((await fetch(`${root}/api/monitoring/PARTNER_OUT?hours=24`)).status,404,'SFTP signals are not served as local file signals');

  const result=await (await fetch(`${root}/api/monitoring-sftp/PARTNER_OUT?hours=24`)).json();
  assert.equal(result.status,'OK');
  assert.equal(result.count,2);
  assert.deepEqual(result.paths[0].files.map(file=>file.name),['a.json','sub/b.json']);
  assert.equal(sessions.length,1);
  assert.equal(sessions[0].server.host,'sftp.example');
  assert.equal(sessions[0].server._secret,undefined,'The encrypted secret is not handed to the SFTP client');
  assert.equal(sessions[0].secret,'');
  assert.deepEqual(sessions[0].reads.sort(),['/out/wip/a.json','/out/wip/sub/b.json']);
  assert.ok(sessions.every(session=>session.closed));
  assert.deepEqual(await (await fetch(`${root}/api/monitoring-sftp/PARTNER_OUT?hours=24`)).json(), result);
  assert.equal(sessions.length, 1, 'A cached SFTP check does not open a new session');

  const fileId=result.paths[0].files.find(file=>file.name==='sub/b.json').id;
  const content=await fetch(`${root}/api/monitoring-sftp/PARTNER_OUT/files/${fileId}`);
  assert.equal(await content.text(),'{"needle":1}');
  const search=await (await fetch(`${root}/api/monitoring-sftp/PARTNER_OUT/search?q=needle`)).json();
  assert.deepEqual(search.matches,[fileId]);
  assert.ok(sessions.every(session=>session.closed),'Every SFTP session is closed after use');

  tree['/out/wip']=undefined;
  const unreadable=await (await fetch(`${root}/api/monitoring-sftp/PARTNER_OUT?hours=24&refresh=1`)).json();
  assert.equal(unreadable.status,'Unknown');
  assert.equal(unreadable.paths[0].error,'Unable to read this path or its file details.');
});

test('FTP signals protect credentials, monitor files, and transfer their configuration', async t => {
  if (process.platform !== 'win32') return t.skip('Windows DPAPI is required.');
  const directory = await mkdtemp(join(tmpdir(), 'signal-ftp-signals-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  const sessions = [], now = Date.now();
  const file = join(directory, 'configuration.json');
  const api = await serveConfiguration(t, file, {
    ftpAccess: async (server, secret) => {
      const session = { server, secret, closed:false };
      sessions.push(session);
      return {
        posix:true,
        list:async path => {
          if (path !== '/wip') throw new Error('No such path');
          return [{ name:'a.json', file:true, directory:false, size:12, birthtimeMs:now, modifiedMs:now }];
        },
        read:async () => '{"needle":1}',
        close:() => { session.closed = true; }
      };
    }
  });
  const server = { id:'ftp', name:'Partner FTP', host:'files.example', port:21, username:'reader', password:'ftp-test-secret' };
  const signal = { ...newFileSignal(), code:'REMOTE', pattern:'*.json', format:'JSON', failedWhen:'Parse error',
    ftpServerId:'ftp', paths:[{ role:'WIP / Active', path:'/wip', subfolders:false }] };
  const base = { connection:{ timeout:30 }, paths:[], flowChecks:[], fileSignals:[], sqlSignals:[], sqlConnections:[], sftpServers:[], ftpServers:[server], ftpSignals:[signal] };
  assert.equal((await api.save({ ...base, ftpSignals:[{ ...signal, ftpServerId:'missing' }] })).status, 400);
  assert.equal((await api.save({ ...base, ftpServers:[{ ...server, port:0 }] })).status, 400);
  assert.equal((await api.save(base)).status, 200);
  const saved = await (await api.get()).json();
  assert.equal(saved.ftpServers[0].hasSecret, true);
  assert.equal('password' in saved.ftpServers[0], false);
  assert.equal('_secret' in saved.ftpServers[0], false);
  assert.doesNotMatch(await readFile(file, 'utf8'), /ftp-test-secret/);
  assert.equal((await api.save({ ...saved, ftpServers:[] })).status, 400);
  assert.equal((await api.save({ ...saved, ftpServers:[{ ...saved.ftpServers[0], username:'other' }] })).status, 400);

  const root = `http://127.0.0.1:${api.server.address().port}`;
  const list = await (await fetch(`${root}/api/monitoring`)).json();
  assert.equal(list.find(item => item.code === 'REMOTE').type, 'ftp');
  const result = await (await fetch(`${root}/api/monitoring-ftp/REMOTE?hours=24`)).json();
  assert.equal(result.status, 'OK');
  assert.equal(result.count, 1);
  assert.equal(sessions[0].secret, 'ftp-test-secret');
  assert.equal(sessions[0].server._secret, undefined);
  assert.deepEqual(await (await fetch(`${root}/api/monitoring-ftp/REMOTE?hours=24`)).json(), result);
  assert.equal(sessions.length, 1, 'A cached FTP check does not open a new session');
  await fetch(`${root}/api/monitoring-ftp/REMOTE?hours=24&refresh=1`);
  assert.equal(sessions.length, 2, 'Manual refresh opens a new FTP session');
  const id = result.paths[0].files[0].id;
  assert.equal(await (await fetch(`${root}/api/monitoring-ftp/REMOTE/files/${id}`)).text(), '{"needle":1}');
  assert.deepEqual((await (await fetch(`${root}/api/monitoring-ftp/REMOTE/search?q=needle`)).json()).matches, [id]);
  assert.ok(sessions.every(session => session.closed));

  const transfer = (action, body) => fetch(`${root}/api/admin/configuration/${action}`, {
    method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(body)
  });
  const portable = await (await transfer('export', { ...saved, portable:true })).json();
  assert.equal(portable.configuration.ftpServers[0].requiresPassword, true);
  assert.doesNotMatch(JSON.stringify(portable), /ftp-test-secret|protectedSecret|"password"\s*:/);
  const destination = await serveConfiguration(t, join(directory, 'destination.json'));
  const imported = await (await fetch(`http://127.0.0.1:${destination.server.address().port}/api/admin/configuration/import`, {
    method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(portable)
  })).json();
  assert.equal(imported.configuration.ftpSignals[0].ftpServerId, 'ftp');
  assert.equal((await destination.save(imported.configuration)).status, 400);
  imported.configuration.ftpServers[0].password = 'replacement';
  assert.equal((await destination.save(imported.configuration)).status, 200);
  const renamed = structuredClone(portable);
  renamed.configuration.ftpServers[0].id = 'remote-id';
  renamed.configuration.ftpSignals[0].ftpServerId = 'remote-id';
  const matched = await (await fetch(`http://127.0.0.1:${destination.server.address().port}/api/admin/configuration/import`, {
    method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(renamed)
  })).json();
  assert.equal(matched.configuration.ftpSignals[0].ftpServerId, 'ftp');
  assert.equal(matched.configuration.ftpServers[0].requiresPassword, undefined);
  assert.equal((await destination.save(matched.configuration)).status, 200);
  const legacy = structuredClone(portable);
  delete legacy.configuration.ftpServers;
  delete legacy.configuration.ftpSignals;
  const legacyResult = await fetch(`http://127.0.0.1:${destination.server.address().port}/api/admin/configuration/import`, {
    method:'POST', headers:{ 'Content-Type':'application/json' }, body:JSON.stringify(legacy)
  });
  assert.equal(legacyResult.status, 200);
  assert.equal((await legacyResult.json()).configuration.ftpServers[0].id, 'ftp');
});

test('Empty flow results report the query table or configured file path', async t => {
  const directory=await mkdtemp(join(tmpdir(),'signal-flow-source-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const api=await serveConfiguration(t,join(directory,'configuration.json'),{
    platform:'win32',
    sqlOperation:async (settings,operation,parameters)=>JSON.stringify(parameters.includeRows
      ? {hasRecords:false,resultSets:[{columns:['ID'],rows:[]}]}
      : {hasRecords:settings.server==='MissingFile',firstValue:'absent.xml'})
  });
  const check=(name,query,extra={})=>({name,server:name,database:'DB',query,...extra});
  const flowChecks=[
    check('Table','SELECT * FROM [dbo].[Some Table] WHERE SN=@sn'),
    check('Fallback','SELECT 1 WHERE 1=0'),
    check('EmptyFileQuery','SELECT 1 WHERE 1=0',{checkFileExists:true,filePath:directory}),
    check('MissingFile','SELECT 1',{checkFileExists:true,filePath:directory})
  ];
  assert.equal((await api.save({connection:{server:'Default',database:'DB',timeout:15},paths:[],flowChecks})).status,200);
  const response=await fetch(`http://127.0.0.1:${api.server.address().port}/api/flow-checking`,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({serialNumber:'SN'})
  });
  assert.equal(response.status,200);
  const {results}=await response.json();
  assert.deepEqual(results.map(result=>result.source),['[dbo].[Some Table]','the SQL query',directory,join(directory,'absent.xml')]);
  assert.ok(results.every(result=>result.hasRecords===false&&result.error===null));
});

test('Flow execution rejects malformed result grids without affecting other checks', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'signal-flow-grid-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const api = await serveConfiguration(t, join(directory, 'configuration.json'), {
    platform: 'win32',
    sqlOperation: async settings => JSON.stringify(settings.server === 'Invalid'
      ? {hasRecords:true,resultSets:[{columns:['a','b'],rows:[['one']]}]}
      : {hasRecords:true,resultSets:[{columns:['x'],rows:[]},{columns:['x'],rows:[['ok']]}]})
  });
  const flowChecks=['Invalid','Valid'].map(name=>({name,server:name,database:'DB',query:'SELECT 1'}));
  assert.equal((await api.save({connection:{server:'Default',database:'DB',timeout:15},paths:[],flowChecks})).status,200);
  const response=await fetch(`http://127.0.0.1:${api.server.address().port}/api/flow-checking`,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({serialNumber:'SN'})
  });
  const {results}=await response.json();
  assert.deepEqual(results[0],{name:'Invalid',hasRecords:null,error:'SQL Server returned invalid flow result rows.'});
  assert.deepEqual(results[1],{name:'Valid',hasRecords:true,error:null,resultSets:[{columns:['x'],rows:[]},{columns:['x'],rows:[['ok']]}],source:'the SQL query',checkIndex:1});
});

test('Flow drill-down uses signed result cells, mapped tables and the saved connection', async t => {
  const directory=await mkdtemp(join(tmpdir(),'signal-drilldown-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const calls=[];
  const api=await serveConfiguration(t,join(directory,'configuration.json'),{
    platform:'win32',
    sqlOperation:async (...args)=>{
      calls.push(args);
      if(args[1]==='drilldown'){
        if(args[2].value==='error')throw new Error('Table unavailable.');
        const prefixes=['ffPart','luPart','fbitPart','fsPart'];
        const successAt={second:1,third:2,fourth:3}[args[2].value];
        if(successAt!==undefined && prefixes.indexOf(args[2].table)<successAt)throw new Error('Table not found.');
        if(args[2].value==='empty')return JSON.stringify({hasRecords:false,resultSets:[{columns:['ID'],rows:[]}]});
        return JSON.stringify({hasRecords:true,resultSets:[{columns:['ID','Name'],rows:[[args[2].value,'related']]}]});
      }
      return JSON.stringify({hasRecords:true,resultSets:[{
        columns:['ID','PartID','SignalXMLID','NullID','PartID] injected--','Other'],
        rows:[['1',"9' OR 1=1--",'27',null,'not eligible','text'],['2','error','error',null,'x','y'],
          ...['second','third','fourth','empty'].map(value=>['3',value,'29',null,'x','y'])]
      }]});
    }
  });
  const configuration={connection:{server:'Default',database:'DB',timeout:15},paths:[],flowChecks:[
    {name:'Flow',server:'FlowServer',database:'FlowDB',query:'SELECT @sn'}
  ]};
  await api.save(configuration);
  const post=(path,body)=>fetch(`http://127.0.0.1:${api.server.address().port}/api/flow-checking${path}`,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
  });
  const result=await (await post('',{serialNumber:'SN'})).json();
  const set=result.results[0].resultSets[0];
  assert.equal(set.drilldowns[0][0],null);
  assert.equal(set.drilldowns[0][3],null);
  assert.equal(set.drilldowns[0][4],null);
  assert.equal(set.drilldowns[0][5],null);
  const part={index:0,column:'PartID',value:set.rows[0][1],token:set.drilldowns[0][1]};
  const response=await post('/drilldown',part);
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{table:'ffPart',resultSets:[{columns:['ID','Name'],rows:[[part.value,'related']]}]});
  assert.deepEqual(calls[1],[{server:'FlowServer',database:'FlowDB',timeout:15},'drilldown',{table:'ffPart',value:part.value}]);
  const xml={index:0,column:'SignalXMLID',value:'27',token:set.drilldowns[0][2]};
  assert.equal((await (await post('/drilldown',xml)).json()).table,'fbitSignalXML');
  for(const [rowIndex, expectedTables] of [
    [2,['ffPart','luPart']], [3,['ffPart','luPart','fbitPart']],
    [4,['ffPart','luPart','fbitPart','fsPart']], [5,['ffPart']]
  ]) {
    const before=calls.length;
    const value=set.rows[rowIndex][1];
    const res=await post('/drilldown',{index:0,column:'PartID',value,token:set.drilldowns[rowIndex][1]});
    assert.equal(res.status,200);
    const data=await res.json();
    assert.equal(data.table,expectedTables[expectedTables.length-1]);
    assert.deepEqual(calls.slice(before).map(call=>call[2].table),expectedTables);
    if(value==='empty')assert.deepEqual(data.resultSets[0].rows,[]);
  }
  for(const body of [{...part,column:'ID'},{...part,column:'SecretID'},{...part,value:'different'},{...part,token:'invalid'},{...part,index:1}]){
    assert.equal((await post('/drilldown',body)).status,400);
  }
  const beforeError=calls.length;
  const error=await post('/drilldown',{index:0,column:'PartID',value:'error',token:set.drilldowns[1][1]});
  assert.equal(error.status,500);
  assert.deepEqual(calls.slice(beforeError).map(call=>call[2].table),['ffPart','luPart','fbitPart','fsPart']);
  const message=(await error.json()).message;
  for(const table of ['ffPart','luPart','fbitPart','fsPart'])assert.match(message,new RegExp(`${table}: Table unavailable`));
  const beforeXmlError=calls.length;
  assert.equal((await post('/drilldown',{index:0,column:'SignalXMLID',value:'error',token:set.drilldowns[1][2]})).status,500);
  assert.deepEqual(calls.slice(beforeXmlError).map(call=>call[2].table),['fbitSignalXML']);
  await api.save({...configuration,flowChecks:[{...configuration.flowChecks[0],database:'Different'}]});
  assert.equal((await post('/drilldown',part)).status,400);
});

test('Nested flow drill-downs sign returned cells with the original expiry and configuration', async t => {
  const directory=await mkdtemp(join(tmpdir(),'signal-nested-drilldown-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const calls=[];
  const api=await serveConfiguration(t,join(directory,'configuration.json'),{
    platform:'win32',
    sqlOperation:async (...args)=>{
      calls.push(args);
      if(args[1]==='flow')return JSON.stringify({hasRecords:true,resultSets:[{columns:['PartID'],rows:[['42']]}]});
      if(args[2].table==='ffPart')return JSON.stringify({hasRecords:true,resultSets:[{columns:['ID','SupplierID','SignalXMLID','NullID'],rows:[['42','77','88',null]]}]});
      return JSON.stringify({hasRecords:true,resultSets:[{columns:['ID','Name'],rows:[[args[2].value,'nested']]}]});
    }
  });
  const config={connection:{server:'Default',database:'DB',timeout:15},paths:[],flowChecks:[{name:'Flow',server:'FlowServer',database:'FlowDB',query:'SELECT @sn'}]};
  await api.save(config);
  const post=(path,body)=>fetch(`http://127.0.0.1:${api.server.address().port}/api/flow-checking${path}`,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
  });
  const initial=await (await post('',{serialNumber:'SN'})).json();
  const initialToken=initial.results[0].resultSets[0].drilldowns[0][0];
  const first=await (await post('/drilldown',{index:0,column:'PartID',value:'42',token:initialToken})).json();
  const tokens=first.resultSets[0].drilldowns[0];
  assert.equal(tokens[0],null);
  assert.equal(tokens[3],null);
  assert.equal(tokens[1].split('.')[0],initialToken.split('.')[0]);
  const nestedRequest={index:0,column:'SupplierID',value:'77',token:tokens[1]};
  const nested=await post('/drilldown',nestedRequest);
  assert.equal(nested.status,200);
  assert.deepEqual(await nested.json(),{table:'ffSupplier',resultSets:[{columns:['ID','Name'],rows:[['77','nested']]}]});
  assert.deepEqual(calls.at(-1),[{server:'FlowServer',database:'FlowDB',timeout:15},'drilldown',{table:'ffSupplier',value:'77'}]);
  assert.equal((await post('/drilldown',{...nestedRequest,value:'78'})).status,400);
  await api.save({...config,flowChecks:[{...config.flowChecks[0],database:'Different'}]});
  assert.equal((await post('/drilldown',nestedRequest)).status,400);
});

test('SQL PowerShell execution bypasses script policy for the child process', async()=>{
  const server=await readFile(new URL('./server.mjs',import.meta.url),'utf8');
  assert.match(server,/\'-ExecutionPolicy\', 'Bypass'/);
});

test('Windows SQL impersonation rejects invalid credentials before opening SQL', t => {
  if (process.platform !== 'win32') return t.skip('Windows authentication is required.');
  const script = fileURLToPath(new URL('./sql-server.ps1', import.meta.url));
  const input = JSON.stringify({ server:'invalid.invalid', database:'none', timeout:1, operation:'test',
    authentication:'Windows (service account)', username:'.\\signal-central-nonexistent-test-user', password:'not-a-password' });
  assert.throws(() => execFileSync('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
    { input, encoding:'utf8', stdio:['pipe','pipe','pipe'] }),
  error => {
    assert.match(error.stderr, /Unable to log on Windows user/);
    assert.doesNotMatch(error.stderr, /SQL process is using/);
    return true;
  });
});

test('Flow SQL binds @sn and reads result sets for SQL checks',async()=>{
  const script=await readFile(new URL('./sql-server.ps1',import.meta.url),'utf8');
  assert.match(script, /Parameters\.Add\('@sn', \[System\.Data\.SqlDbType\]::NVarChar, -1\)/);
  assert.match(script, /Parameters\['@sn'\]\.Value = \$configuration\.serialNumber/);
  assert.match(script, /while \(\$reader\.Read\(\)\)/);
  assert.match(script, /while \(\$reader\.NextResult\(\)\)/);
  assert.match(script, /\$firstValue = \[string\]\$reader\.GetValue\(0\)/);
  assert.match(script, /SELECT \* FROM \$quotedTable WHERE id = @id/);
  assert.match(script, /DuplicateTokenEx/);
  assert.match(script, /WindowsIdentity\]::GetCurrent\(\)\.Name/);
  assert.match(script, /Parameters\.Add\('@id', \[System\.Data\.SqlDbType\]::NVarChar, -1\)/);
});

test('Flow checks preserve Unicode SQL, validate fields and persist across API instances', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'signal-flow-checks-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'configuration.json');
  const api = await serveConfiguration(t, file);
  assert.deepEqual((await (await api.get()).json()).flowChecks, []);
  const check = { name: 'x'.repeat(200), server: 's'.repeat(200), database: 'd'.repeat(200),   query: `SELECT N'世界';\n${' '.repeat(120000)}SELECT 1;`, enabled: true, checkFileExists: false, filePath: '' };
    const configuration = { flowTypes:defaultFlowTypes(), connection: { timeout: 30 }, paths: [], fileSignals: [], flowChecks: [check, { ...check, name: 'Second', enabled: false, checkFileExists: true, filePath: 'p'.repeat(200) }] };
  assert.equal((await api.save(configuration)).status, 200);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), configuration);
  const restarted = await serveConfiguration(t, file);
  assert.deepEqual(await (await restarted.get()).json(), configuration);
  for(const invalid of [
    null, {}, { ...check, query: '' }, { ...check, query: 123 },
    ...['name','server','database'].flatMap(field=>[{ ...check, [field]: ' ' },{ ...check, [field]: 'x'.repeat(201) }]),
    { ...check, enabled: 'yes' }, { ...check, enabled: null }, { ...check, checkFileExists: 'yes' }, { ...check, checkFileExists: true, filePath: ' ' },
    { ...check, checkFileExists: true, filePath: 'p'.repeat(201) }, { ...check, checkFileExists: true, filePath: 1 }
  ]){
    assert.equal((await api.save({ ...configuration, flowChecks: [invalid] })).status, 400);
    assert.deepEqual(await (await api.get()).json(), configuration);
  }
  assert.equal((await api.save({ ...configuration, flowChecks: [{ ...check, checkFileExists: false, filePath: ' hidden ' }, { ...check, checkFileExists: true, filePath: ' \\\\fs\\drop ' }] })).status, 200);
  assert.deepEqual((await (await api.get()).json()).flowChecks.map(({ checkFileExists, filePath }) => ({ checkFileExists, filePath })),
    [{ checkFileExists: false, filePath: '' }, { checkFileExists: true, filePath: '\\\\fs\\drop' }]);
  const { enabled, checkFileExists, filePath, ...legacy } = check;
  await writeFile(file, JSON.stringify({ ...configuration, flowChecks: [legacy] }));
  assert.deepEqual((await (await api.get()).json()).flowChecks, [{ ...legacy, enabled: true, checkFileExists: false, filePath: '' }]);
  assert.equal((await api.save({ ...configuration, flowChecks: [] })).status, 200);
  assert.deepEqual((await (await api.get()).json()).flowChecks, []);
});

test('Portal Admin allowlists default to open and match AD usernames', () => {
  assert.equal(isAllowedPortalAdmin('', []), true);
  assert.equal(isAllowedPortalAdmin('DOMAIN\\Alice', ['DOMAIN\\Alice']), true);
  assert.equal(isAllowedPortalAdmin('DOMAIN\\Alice', ['alice']), true);
  assert.equal(isAllowedPortalAdmin('DOMAIN\\Bob', ['DOMAIN\\Alice']), false);
  assert.equal(isAllowedPortalAdmin('', ['DOMAIN\\Alice']), false);
});

test('Portal Admin allowlist persists in saved configuration', async t => {
  const directory=await mkdtemp(join(tmpdir(),'signal-portal-admin-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const file=join(directory,'configuration.json');
  const api=await serveConfiguration(t,file);
  const configuration={connection:{timeout:30},paths:[],flowChecks:[],flowTypes:defaultFlowTypes(),portalAdmins:['DOMAIN\\Alice','DOMAIN\\Bob']};
  const saved=await api.save(configuration);
  assert.equal(saved.status,200);
  assert.deepEqual((await saved.json()).portalAdmins,configuration.portalAdmins);
  assert.deepEqual((await (await api.get()).json()).portalAdmins,configuration.portalAdmins);
  const disk=JSON.parse(await readFile(file,'utf8'));
  assert.deepEqual(disk.portalAdmins,configuration.portalAdmins);
});

test('Portal Admin allowlist saves even when unrelated stored SQL credentials block full configuration save', async t => {
  const directory=await mkdtemp(join(tmpdir(),'signal-portal-admin-independent-save-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const file=join(directory,'configuration.json');
  const invalidConnection={id:'local',name:'Local',server:'SQL',database:'DB',timeout:30,authentication:'Windows (service account)',username:'DOMAIN\\reader'};
  await writeFile(file,JSON.stringify({
    connection:{timeout:30},paths:[],flowTypes:defaultFlowTypes(),flowChecks:[],fileSignals:[],
    sqlConnections:[invalidConnection],sftpServers:[],fileImpersonations:[]
  }));
  const api=await serveConfiguration(t,file);
  const current=await (await api.get()).json();
  const fullSave=await api.save({...current,portalAdmins:['DOMAIN\\Alice']});
  assert.equal(fullSave.status,400);
  assert.match((await fullSave.json()).message,/Windows impersonation requires both a user and password/);

  const portalSave=await api.savePortalAdmins(['DOMAIN\\Alice']);
  assert.equal(portalSave.status,200);
  assert.deepEqual((await portalSave.json()).portalAdmins,['DOMAIN\\Alice']);
  const persisted=JSON.parse(await readFile(file,'utf8'));
  assert.deepEqual(persisted.portalAdmins,['DOMAIN\\Alice']);
  assert.deepEqual(persisted.sqlConnections,[invalidConnection]);
});

test('Temporary Admin access allows remote clients to configure and test connections', () => {
  assert.equal(isHostAddress('127.0.0.1'), true);
  assert.equal(isHostAddress('::1'), true);
  assert.equal(isHostAddress('::ffff:127.0.0.1'), true);
  assert.equal(isHostAddress('203.0.113.45'), false);
  for (const address of ['203.0.113.45', '127.0.0.1']) {
    let status, body;
    localAdminBoundary({ url: '/api/access', method: 'GET', socket: { remoteAddress: address } }, {
      writeHead(code) { status = code; },
      end(value) { body = JSON.parse(value); }
    }, () => assert.fail('Access endpoint must return a response'));
    assert.equal(status, 200);
    assert.equal(body.canAdmin, true);
    for (const [url, method] of [['/api/admin/configuration', 'GET'], ['/api/admin/configuration', 'POST'], ['/api/admin/test-connection', 'POST']]) {
      let allowed = false;
      localAdminBoundary({ url, method, socket: { remoteAddress: address } }, {}, () => { allowed = true; });
      assert.equal(allowed, true, `${method} ${url} from ${address} should pass the boundary`);
    }
  }
});

test('Admin runtime user identifies the API process account', async t => {
  const server = createApp().listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/admin/runtime-user`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { username: userInfo().username });
});

test('Access endpoint reports the identity forwarded by IIS', async t => {
  const server = createApp().listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/access`, {
    headers: { 'X-IIS-User': 'DOMAIN\\Alice' }
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), { canAdmin: true, adUser: 'DOMAIN\\Alice' });
});

test('Portal Admin allowlist blocks other and spoofed identities', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'signal-portal-block-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const configurationFile = join(directory, 'configuration.json');
  await writeFile(configurationFile, JSON.stringify({ portalAdmins: ['DOMAIN\\Alice'] }));
  const server = createApp({ configurationFile }).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const access = async headers => (await fetch(`${base}/api/access`, { headers })).json();

  assert.deepEqual(await access({ 'X-IIS-User': 'DOMAIN\\Alice' }), { canAdmin: true, adUser: 'DOMAIN\\Alice' });
  assert.deepEqual(await access({ 'X-IIS-User': 'DOMAIN\\Bob' }), { canAdmin: false, adUser: 'DOMAIN\\Bob' });
  assert.deepEqual(await access({ 'X-Forwarded-User': 'DOMAIN\\Alice', 'Remote-User': 'DOMAIN\\Alice' }), { canAdmin: false, adUser: null });

  const blocked = await fetch(`${base}/api/admin/runtime-user`, { headers: { 'X-IIS-User': 'DOMAIN\\Bob', 'X-Forwarded-User': 'DOMAIN\\Alice' } });
  assert.equal(blocked.status, 403);
  const allowed = await fetch(`${base}/api/admin/runtime-user`, { headers: { 'X-IIS-User': 'DOMAIN\\Alice' } });
  assert.equal(allowed.status, 200);
  for (const path of ['test-connection', 'test-sql-connection', 'test-sftp-server', 'test-ftp-server', 'run-sql-signal-query', 'run-flow-query', 'Test-SQL-Connection/']) {
    const blockedPost = await fetch(`${base}/api/admin/${path}`, { method:'POST', headers: { 'X-IIS-User': 'DOMAIN\\Bob', 'Content-Type':'application/json' }, body:'{}' });
    assert.equal(blockedPost.status, 403, path);
  }
});

test('Connected users group heartbeats by identity, expire after two minutes, and require Admin access', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'signal-presence-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  const configurationFile = join(directory, 'configuration.json');
  await writeFile(configurationFile, JSON.stringify({ portalAdmins:['DOMAIN\\Alice'] }));
  let now = Date.parse('2026-01-01T00:00:00Z');
  const server = createApp({ configurationFile, presenceNow:() => now }).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const heartbeat = async headers => fetch(`${base}/api/presence`, { method:'POST', headers });
  const list = async headers => fetch(`${base}/api/admin/connected-users`, { headers });
  const alice = { 'X-IIS-User':'DOMAIN\\Alice' };
  assert.equal((await heartbeat(alice)).status, 204);
  now += 1000;
  assert.equal((await heartbeat({ 'X-IIS-User':'domain\\alice' })).status, 204);
  assert.equal((await heartbeat({ 'X-IIS-User':'DOMAIN\\Bob' })).status, 204);
  assert.equal((await heartbeat({})).status, 204);
  assert.equal((await heartbeat({ 'X-Forwarded-User':'DOMAIN\\Mallory' })).status, 204);
  assert.equal((await list({ 'X-IIS-User':'DOMAIN\\Bob' })).status, 403);
  assert.equal((await fetch(`${base}/api/admin/CONNECTED-USERS/`, { headers:{ 'X-IIS-User':'DOMAIN\\Bob' } })).status, 403);
  const response = await list(alice);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await response.json()).users.map(user => user.identity), ['domain\\alice','DOMAIN\\Bob',null]);
  now += 119999;
  assert.equal((await (await list(alice)).json()).users.length, 3);
  await heartbeat(alice);
  now++;
  assert.deepEqual((await (await list(alice)).json()).users, [{ identity:'DOMAIN\\Alice', lastSeen:new Date(now - 1).toISOString() }]);
  now += 119999;
  assert.deepEqual((await (await list(alice)).json()).users, []);
});

test('Configuration history records portal and named file saves, redacts secrets and requires Admin access', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'signal-history-api-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  const configurationFile = join(directory, 'configuration.json');
  await writeFile(configurationFile, JSON.stringify({ connection:{timeout:30}, paths:[], flowChecks:[], portalAdmins:['DOMAIN\\Alice'] }));
  await writeFile(join(directory, 'config.signalcentral.json'), '{"port":3002,"token":"old-secret"}');
  await writeFile(join(directory, 'web.config'), '<configuration><add name="password" value="old-secret"/></configuration>');
  const server = createApp({ configurationFile }).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const alice = { 'X-IIS-User':'DOMAIN\\Alice', 'Content-Type':'application/json' };
  const post = (path, body, headers = alice, method = 'POST') => fetch(`${base}${path}`, { method, headers, body:JSON.stringify(body) });
  const save = await post('/api/admin/configuration', { connection:{timeout:45}, paths:[], flowChecks:[], portalAdmins:['DOMAIN\\Alice'] });
  assert.equal(save.status, 200);
  assert.equal((await save.json()).historyWarning, undefined);
  const file = await post('/api/admin/files/content', { root:'data', path:'config.signalcentral.json', text:'{"port":3003,"token":"new-secret"}' }, alice, 'PUT');
  assert.equal(file.status, 200);
  const xml = await post('/api/admin/files/content', { root:'data', path:'web.config', text:'<configuration><add name="password" value="new-secret"/></configuration>' }, alice, 'PUT');
  assert.equal(xml.status, 200);
  const admins = await post('/api/admin/portal-admins', {portalAdmins:['DOMAIN\\Alice','DOMAIN\\Carol']});
  assert.equal(admins.status, 200);
  const editedConfiguration = JSON.parse(await readFile(configurationFile, 'utf8'));
  editedConfiguration.connection.timeout = 50;
  const configurationEdit = await post('/api/admin/files/content',
    {root:'data',path:'configuration.json',text:JSON.stringify(editedConfiguration)}, alice, 'PUT');
  assert.equal(configurationEdit.status, 200);
  const denied = await fetch(`${base}/api/admin/CONFIGURATION-HISTORY/`, { headers:{'X-IIS-User':'DOMAIN\\Bob'} });
  assert.equal(denied.status, 403);
  const response = await fetch(`${base}/api/admin/configuration-history`, { headers:alice });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const { entries } = await response.json();
  assert.equal(entries.length, 5);
  assert.deepEqual(entries.map(entry => entry.source), ['Files: data/configuration.json', 'Portal Admin accounts',
    'Files: data/web.config', 'Files: data/config.signalcentral.json', 'Portal configuration']);
  assert.ok(entries.every(entry => entry.user === 'DOMAIN\\Alice'));
  assert.deepEqual(entries[4].changes.find(change => change.setting === 'connection.timeout'),
    {setting:'connection.timeout', before:'30', after:'45'});
  assert.deepEqual(entries[3].changes.find(change => change.setting === 'port'),
    {setting:'port', before:'3002', after:'3003'});
  assert.deepEqual(entries[0].changes.find(change => change.setting === 'connection.timeout'),
    {setting:'connection.timeout', before:'45', after:'50'});
  assert.ok(entries[1].changes.some(change => change.after === '"DOMAIN\\\\Carol"'));
  assert.doesNotMatch(JSON.stringify(entries), /old-secret|new-secret/);
});

test('Configuration and file saves succeed with a warning when history cannot be written', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'signal-history-warning-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  const configurationFile = join(directory, 'configuration.json');
  await writeFile(configurationFile, JSON.stringify({connection:{timeout:30}, paths:[], flowChecks:[]}));
  const server = createApp({ configurationFile, configurationHistoryFile:directory }).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (path, body, method) => fetch(`${base}${path}`, { method, headers:{'Content-Type':'application/json'}, body:JSON.stringify(body) });
  const response = await request('/api/admin/configuration', {connection:{timeout:45}, paths:[], flowChecks:[]}, 'POST');
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.match(result.historyWarning, /saved.*history could not be recorded/i);
  assert.equal(JSON.parse(await readFile(configurationFile, 'utf8')).connection.timeout, 45);
  const file = await request('/api/admin/files/content', {root:'data',path:'configuration.json',text:'{"connection":{"timeout":60}}'}, 'PUT');
  assert.equal(file.status, 200);
  assert.match((await file.json()).historyWarning, /saved.*history could not be recorded/i);
  assert.equal(JSON.parse(await readFile(configurationFile, 'utf8')).connection.timeout, 60);
});

test('Concurrent configuration saves record the actual previous value for each change', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'signal-history-concurrent-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  const configurationFile = join(directory, 'configuration.json');
  await writeFile(configurationFile, JSON.stringify({connection:{timeout:30}, paths:[], flowChecks:[]}));
  const server = createApp({configurationFile}).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const save = timeout => fetch(`${base}/api/admin/configuration`, {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({connection:{timeout}, paths:[], flowChecks:[]})
  });
  const responses = await Promise.all([save(40), save(50)]);
  assert.ok(responses.every(response => response.status === 200));
  const {entries} = await (await fetch(`${base}/api/admin/configuration-history`)).json();
  assert.equal(entries.length, 2);
  const newest = entries[0].changes.find(change => change.setting === 'connection.timeout');
  const oldest = entries[1].changes.find(change => change.setting === 'connection.timeout');
  assert.equal(oldest.before, '30');
  assert.equal(newest.before, oldest.after);
  assert.equal(Number(newest.after), JSON.parse(await readFile(configurationFile, 'utf8')).connection.timeout);
});

  async function serveConfiguration(t, configurationFile, options = {}) {
    const server = createApp({
      configurationFile,
      sqlOperation: async () => JSON.stringify({ creationStale: false, xmlTimeGap: false }),
      ...options
    }).listen(0, '127.0.0.1');
    t.after(() => new Promise(resolve => server.close(resolve)));
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}/api/admin/configuration`;
    return {
      server,
      get: () => fetch(url),
      folders: () => fetch(url.replace('/api/admin/configuration', '/api/folder-monitoring')),
      testSqlConnection: body => fetch(url.replace('/api/admin/configuration', '/api/admin/test-sql-connection'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      }),
      save: configuration => fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(configuration)
      }),
      savePortalAdmins: portalAdmins => fetch(url.replace('/api/admin/configuration', '/api/admin/portal-admins'), {
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({portalAdmins})
      })
    };
  }

test('Folder monitoring uses saved paths, counts direct files and reports errors independently', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'signal-central-folders-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const folder = join(directory, 'files');
  const empty = join(directory, 'empty');
  const nested = join(folder, 'nested');
  await mkdir(nested, { recursive: true });
  await mkdir(empty);
  const first = join(folder, 'first.txt');
  const second = join(folder, 'second.txt');
  await writeFile(first, 'first');
  await writeFile(second, 'second');
  await writeFile(join(nested, 'excluded.txt'), 'nested');
  const expectedTime = new Date(Math.min((await stat(first)).birthtimeMs, (await stat(second)).birthtimeMs)).toISOString();
  let sqlCalls = 0;
  const api = await serveConfiguration(t, join(directory, 'configuration.json'), {
    sqlOperation: async () => { sqlCalls++; throw new Error('Folder monitoring must not query SQL'); }
  });
  assert.deepEqual((await (await api.folders()).json()).folders, []);
  const paths = [
    { name: 'Files', value: folder },
    { name: 'Empty', value: empty },
    { name: 'Missing', value: join(directory, 'missing') }
  ];
  assert.equal((await api.save({ connection: { server: 'SQL-TEST', database: 'TestDB', timeout: 30 }, paths })).status, 200);
  const response = await api.folders();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const result = await response.json();
  assert.equal(result.health, undefined);
  assert.equal(sqlCalls, 0);
  assert.deepEqual(result.folders[0], { name: 'Files', path: folder, signalType: 'SFCCOM', threshold: 100, fileCount: 2, earliestCreated: expectedTime, error: null });
  assert.deepEqual(result.folders[1], { name: 'Empty', path: empty, signalType: 'SFCCOM', threshold: 100, fileCount: 0, earliestCreated: null, error: null });
  assert.equal(result.folders[2].name, 'Missing');
  assert.equal(result.folders[2].fileCount, null);
  assert.equal(result.folders[2].earliestCreated, null);
  assert.match(result.folders[2].error, /Unable to read folder/);
  await writeFile(join(folder, 'third.txt'), 'third');
  assert.equal((await (await api.folders()).json()).folders[0].fileCount, 3);
  assert.equal((await api.save({ connection: { server: 'SQL-TEST', database: 'TestDB', timeout: 30 }, paths: [] })).status, 200);
  assert.deepEqual((await (await api.folders()).json()).folders, []);
});

test('Retired SFCCOM APIs are unavailable', async t => {
  const server = createApp().listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  for (const endpoint of ['overview', 'statuses']) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/signals/sfccom/${endpoint}`);
    assert.equal(response.status, 404);
  }
});

test('Folder monitoring reports invalid saved configuration', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'signal-central-folders-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'configuration.json');
  await writeFile(file, JSON.stringify({ paths: [{ name: 'Invalid' }] }));
  const api = await serveConfiguration(t, file);
  const response = await api.folders();
  assert.equal(response.status, 500);
  assert.match((await response.json()).message, /Unable to load folder monitoring/);
});

test('Legacy paths migrate and Monitoring excludes disabled paths independently of SignalType', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'signal-central-path-settings-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'configuration.json');
  const connection = { server: 'SQL-TEST', database: 'TestDB', timeout: 30 };
  await writeFile(file, JSON.stringify({ connection, paths: [{ name: 'Legacy', value: directory }] }));
  const api = await serveConfiguration(t, file);
  const migrated = await (await api.get()).json();
  assert.deepEqual(migrated.paths, [{ name: 'Legacy', value: directory, monitoring: true, signalType: 'SFCCOM', threshold: 100 }]);
  const paths = [
    { name: 'Disabled', value: join(directory, 'missing'), monitoring: false, signalType: 'SFCCOM' },
    { name: 'Other signal', value: directory, monitoring: true, signalType: 'PackMan', threshold: 0 }
  ];
  assert.equal((await api.save({ connection, paths })).status, 200);
  const folders = (await (await api.folders()).json()).folders;
  assert.equal(folders.length, 1);
  assert.equal(folders[0].name, 'Other signal');
  assert.equal(folders[0].error, null);
  assert.equal(folders[0].threshold, 0);
  const boundary = { name: 'n'.repeat(200), value: 'v'.repeat(200), monitoring: false, signalType: 's'.repeat(200), threshold: Number.MAX_SAFE_INTEGER };
  assert.equal((await api.save({ connection, paths: [boundary] })).status, 200);
  assert.deepEqual((await (await api.get()).json()).paths, [boundary]);
});

  test('Saved configuration survives a fresh API instance and can be updated', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'signal-central-config-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const file = join(directory, 'configuration.json');
    const first = await serveConfiguration(t, file);
    const configuration = {
      flowTypes:defaultFlowTypes(),
      flowChecks: [],
      fileSignals: [],
      connection: { timeout: 15 },
      paths: [{ name: 'Production', value: '\\\\server\\signals', monitoring: false, signalType: 'PackMan', threshold: 20 }]
    };
    const response = await first.save(configuration);
    assert.equal(response.status, 200);
    assert.equal((await response.json()).success, true);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), configuration);
    await new Promise(resolve => first.server.close(resolve));

    const restarted = await serveConfiguration(t, file);
    assert.deepEqual(await (await restarted.get()).json(), configuration);
    const updated = { flowTypes:defaultFlowTypes(), connection: { timeout: 45 }, paths: [], flowChecks: [], fileSignals: [] };
    assert.equal((await restarted.save(updated)).status, 200);
    assert.deepEqual(await (await restarted.get()).json(), updated);
  });

  test('Invalid configuration does not overwrite previously saved settings', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'signal-central-config-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const api = await serveConfiguration(t, join(directory, 'configuration.json'));
    const configuration = {
      flowTypes:defaultFlowTypes(),
      flowChecks: [],
      fileSignals: [],
      connection: { timeout: 30 },
      paths: [{ name: 'Archive', value: '\\\\server\\archive', monitoring: true, signalType: 'SFCCOM', threshold: 100 }]
    };
    assert.equal((await api.save(configuration)).status, 200);
    for (const invalid of [
      { ...configuration, paths: [{ name: 'Empty', value: '' }] },
      { ...configuration, paths: [{ ...configuration.paths[0], monitoring: 'true' }] },
      { ...configuration, paths: [{ ...configuration.paths[0], signalType: 123 }] },
      ...[-1,1.5,'100',null,Number.MAX_SAFE_INTEGER+1].map(threshold=>({ ...configuration, paths: [{ ...configuration.paths[0], threshold }] })),
      ...['name','value','signalType'].map(field=>({ ...configuration, paths: [{ ...configuration.paths[0], [field]: 'x'.repeat(201) }] })),
      { ...configuration, paths: [...configuration.paths, { name: ' archive ', value: '\\\\other\\share' }] }
    ]) {
      const response = await api.save(invalid);
      assert.equal(response.status, 400);
      assert.equal((await response.json()).success, false);
      assert.deepEqual(await (await api.get()).json(), configuration);
    }
  });

  test('Disk write errors and corrupt saved files are reported explicitly', async t => {
    const directory = await mkdtemp(join(tmpdir(), 'signal-central-config-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const parentFile = join(directory, 'not-a-directory');
    await writeFile(parentFile, 'fixture');
    const unwritable = await serveConfiguration(t, join(parentFile, 'configuration.json'));
    const response = await unwritable.save({
      connection: { server: 'SQL-TEST', database: 'TestDB', timeout: 30 }, paths: []
    });
    assert.equal(response.status, 500);
    assert.equal((await response.json()).success, false);

    const corruptFile = join(directory, 'corrupt.json');
    await writeFile(corruptFile, 'invalid json');
    const corrupt = await serveConfiguration(t, corruptFile);
    const loaded = await corrupt.get();
    assert.equal(loaded.status, 500);
    assert.equal((await loaded.json()).success, false);
  });

test('SQL connection API rejects invalid settings and unreachable servers', async t => {
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/api/admin/test-connection`;
  const post = body => fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });

  await t.test('Missing server or database is not a successful connection', async () => {
    const response = await post({ server: ' ', database: 'TestDB' });
    assert.equal(response.status, 400);
    const result = await response.json();
    assert.equal(result.success, false);
    assert.match(result.message, /required/);
  });

  await t.test('Invalid timeout is rejected before connecting', async () => {
    const response = await post({ server: 'localhost', database: 'TestDB', timeout: 0 });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).success, false);
  });

  await t.test('Real SQL connection failure is reported, never simulated success', async () => {
    const response = await post({ server: '127.0.0.1,1', database: 'DefinitelyMissingDatabase', timeout: 1 });
    assert.equal(response.status, process.platform === 'win32' ? 502 : 501);
    const result = await response.json();
    assert.equal(result.success, false);
    assert.ok(result.message.length > 0);
    assert.doesNotMatch(result.message, /Connection successful/);
    if (process.platform === 'win32') {
      assert.match(result.message, /network-related|server was not found|timed out|timeout|TCP Provider|actively refused/i);
    }
  });
});
