import { expect, test } from '@playwright/test';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { createApp } from '../server.mjs';
import { localAdminPlugin } from '../local-access.mjs';
import { newFileSignal, newSqlSignal } from '../monitoring-settings.mjs';
import { defaultFlowTypes, defaultFlowTypeId } from '../flow-types.mjs';

let directory;
let configurationFile;
let api;
let vite;
let url;

test.beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'signal-central-browser-'));
  configurationFile = join(directory, 'configuration.json');
  api = createApp({ configurationFile }).listen(0, '127.0.0.1');
  await once(api, 'listening');
  vite = await createServer({
    configFile: false,
    root: fileURLToPath(new URL('..', import.meta.url)),
    plugins: [localAdminPlugin, react()],
    server: {
      host: '127.0.0.1',
      port: 0,
      proxy: { '/api': `http://127.0.0.1:${api.address().port}` }
    }
  });
  await vite.listen();
  url = `http://127.0.0.1:${vite.httpServer.address().port}`;
});

test.afterAll(async () => {
  if (vite) await vite.close();
  if (api) await new Promise(resolve => api.close(resolve));
  if (directory) await rm(directory, { recursive: true, force: true });
});

test('Monitoring navigation shows configured tiles, filters and searchable file contents', async ({ page }) => {
  const signals = [
    { code: 'SECOND', description: 'Second signal', group: 'ERP', direction: 'Outbound', tileOrder: 2, colour: '#315d88', autoRefresh: 0 },
    { code: 'FIRST', description: 'First signal', group: 'ERP', direction: 'Inbound', tileOrder: 1, colour: '#3d747e', autoRefresh: 0 }
  ];
  await page.route('**/api/monitoring', route => route.fulfill({ json: signals }));
  await page.route('**/api/monitoring/*?hours=*', route => {
    const first = route.request().url().includes('/FIRST?');
    return route.fulfill({ json: { status: first ? 'Failed' : 'OK', count: first ? 2 : 1, latest: new Date().toISOString(), checkedAt: new Date().toISOString(), reasons: first ? ['Expected signal coming in but not received.'] : [],
      paths: [{ role: 'WIP / Active', path: 'C:\\signals', error: null, files: [{ id: 'file1', name: 'one.txt', created: new Date().toISOString(), size: 12 }] }] } });
  });
  await page.route('**/api/monitoring/*/files/*', route => route.fulfill({ contentType: 'text/plain', body: 'Unique content value' }));
  await page.route('**/api/monitoring/*/search?*', route => route.fulfill({ json: { matches: ['file1'] } }));
  await page.goto(`${url}/#/`);
  const nav = page.locator('.sidebar nav');
  await expect(page.locator('.signals-monitoring h1')).toBeVisible();
  await expect(nav.getByRole('button', { name:'Monitoring', exact:true })).toHaveClass(/active/);
  await expect(nav.getByRole('button', { name:'Overview', exact:true })).toHaveCount(0);
  await expect(page.locator('.signal-tile-main')).toHaveCount(2);
  await expect(nav.getByRole('button', { name: 'Flow Checking' })).toBeVisible();
  await nav.getByRole('button', { name: 'Monitoring', exact: true }).click();
  await expect(page).toHaveURL(/#\/monitoring$/);
  await expect(page.locator('.signals-monitoring h1')).toBeVisible();
  await expect(page.locator('.signal-tile-main')).toHaveCount(2);
  await expect(page.locator('.signal-tile-main').first()).toContainText('FIRST');
  await expect(page.locator('.signal-tile-main').first()).toContainText('Failed');
  await page.getByLabel('Time window').selectOption('6');
  await expect(page.locator('.signal-tile-main').first()).toContainText('Failed');
  await page.getByLabel('Find signal').fill('First');
  await expect(page.locator('.signal-tile-main')).toHaveCount(1);
  await page.getByLabel('Find signal').clear();
  await page.getByRole('button', { name: /^Failed/ }).click();
  await expect(page.locator('.signal-tile-main')).toHaveCount(1);
  await page.getByRole('button', { name: 'Open FIRST files' }).click();
  const dialog = page.getByRole('dialog', { name: 'FIRST files' });
  await expect(dialog.getByText('C:\\signals')).toBeVisible();
  await dialog.getByLabel('Search files and contents').fill('unique content');
  await expect(dialog.getByRole('button', { name: 'one.txt' })).toBeVisible();
  await dialog.getByRole('button', { name: 'one.txt' }).click();
  const preview = page.getByRole('dialog', { name: 'one.txt' });
  await expect(preview.locator('pre')).toHaveText('Unique content value');
  await expect(dialog.locator('pre')).toHaveCount(0);
  await preview.getByRole('button', { name: 'Close preview' }).click();
  await expect(preview).toHaveCount(0);
  await expect(dialog.getByLabel('Search files and contents')).toHaveValue('unique content');
  await expect(dialog.getByRole('button', { name: 'one.txt' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
});

test('File preview shows errors separately and Escape returns to the list', async ({ page }) => {
  await page.route('**/api/monitoring', route => route.fulfill({ json: [
    { code: 'FILE', description: 'File signal', group: 'ERP', direction: 'Inbound', tileOrder: 1, colour: '#315d88', autoRefresh: 0 }
  ] }));
  await page.route('**/api/monitoring/FILE?hours=*', route => route.fulfill({ json: {
    status: 'OK', count: 1, checkedAt: new Date().toISOString(), reasons: [],
    paths: [{ role: 'WIP / Active', path: 'C:\\signals', error: null, files: [{ id: 'one', name: 'one.txt', created: new Date().toISOString() }] },
      { role: 'Error', path: 'C:\\offline', error: 'Path unavailable.' }]
  } }));
  await page.route('**/api/monitoring/FILE/files/one', route => route.fulfill({ status: 500, json: { message: 'File unavailable.' } }));
  await page.goto(`${url}/#/monitoring`);
  await page.getByRole('button', { name: 'Open FILE files' }).click();
  const list = page.getByRole('dialog', { name: 'FILE files' });
  await expect(list.getByRole('alert')).toHaveText('Path unavailable.');
  await list.getByRole('button', { name: 'one.txt' }).click();
  const preview = page.getByRole('dialog', { name: 'one.txt' });
  await expect(preview.getByRole('alert')).toHaveText('File unavailable.');
  await page.keyboard.press('Escape');
  await expect(preview).toHaveCount(0);
  await expect(list.getByRole('button', { name: 'one.txt' })).toBeFocused();
});

test('Monitoring fills the available workspace at wide viewports', async ({ page }) => {
  await page.route('**/api/monitoring', route => route.fulfill({ json:[] }));
  for (const width of [1440, 1920]) {
    await page.setViewportSize({ width, height:900 });
    await page.goto(`${url}/#/monitoring`);
    const main = await page.locator('.main').boundingBox();
    const content = await page.locator('.signals-monitoring').boundingBox();
    expect(content.x - main.x).toBeLessThanOrEqual(40);
    expect(main.x + main.width - content.x - content.width).toBeLessThanOrEqual(40);
    expect(content.width).toBeGreaterThan(main.width - 81);
  }
});

test('Flow Checking and Folder monitoring fill the available workspace at wide viewports', async ({ page }) => {
  await page.route('**/api/flow-types', route => route.fulfill({ json: [{ id: 'unit', name: 'Unit', description: '' }] }));
  await page.route('**/api/flow-checking', route => route.fulfill({ json: {
    serialNumber: 'SN', results: [{ name: 'Check', hasRecords: false, error: null, source: 'Units' }]
  } }));
  await page.route('**/api/folder-monitoring', route => route.fulfill({ json: { folders: [] } }));
  for (const width of [1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [hash, selector] of [['#/flow-checking', '.flow-search'], ['#/folder-monitoring', '.folder-monitoring-table']]) {
      await page.goto(`${url}/${hash}`);
      const main = await page.locator('.main').boundingBox();
      const content = await page.locator(selector).boundingBox();
      expect(content.x - main.x).toBeLessThanOrEqual(40);
      expect(main.x + main.width - content.x - content.width).toBeLessThanOrEqual(40);
      expect(content.width).toBeGreaterThan(main.width - 81);
      if (hash === '#/flow-checking') {
        await page.getByLabel('Serial Number').fill('SN');
        await page.getByRole('button', { name: 'Search', exact: true }).click();
        const canvas = await page.locator('.flow-canvas-scroll').boundingBox();
        expect(canvas.width).toBeGreaterThan(main.width - 81);
      }
    }
  }
});

test('Monitoring automatically refreshes enabled intervals and keeps manual tiles idle', async ({ page }) => {
  await page.clock.install();
  const requests = { AUTO: 0, MANUAL: 0 };
  const queryStrings = { AUTO: [], MANUAL: [] };
  let finishAutoRefresh;
  await page.route('**/api/monitoring', route => route.fulfill({ json: ['AUTO', 'MANUAL'].map(code => ({
    code, description: code, group: 'ERP', direction: 'Inbound', tileOrder: 0, colour: '#315d88', autoRefresh: code === 'AUTO' ? 1 : 0
  })) }));
  await page.route('**/api/monitoring/*?hours=*', async route => {
    const code = new URL(route.request().url()).pathname.split('/').pop();
    requests[code]++;
    queryStrings[code].push(new URL(route.request().url()).searchParams.get('refresh'));
    if (code === 'AUTO' && requests[code] === 2) await new Promise(resolve => { finishAutoRefresh = resolve; });
    return route.fulfill({ json: { status: 'OK', count: 0, latest: null, checkedAt: new Date().toISOString(), reasons: [], paths: [] } });
  });
  await page.goto(`${url}/#/monitoring`);
  await expect(page.getByRole('button', { name: 'Open AUTO files' })).toHaveAccessibleName(/, OK$/);
  await expect(page.getByRole('button', { name: 'Open MANUAL files' })).toHaveAccessibleName(/, OK$/);
  expect(requests).toEqual({ AUTO: 1, MANUAL: 1 });
  await page.clock.fastForward(61000);
  await expect.poll(() => requests.AUTO).toBe(2);
  const autoTile = page.locator('.monitoring-tile').filter({ hasText: 'AUTO' }).first();
  await expect(autoTile.locator('.tile-refreshing')).toBeVisible();
  await expect(autoTile.locator('.signal-tile-main')).toHaveAccessibleName(/, OK$/);
  finishAutoRefresh();
  await expect(autoTile.locator('.tile-refreshing')).toHaveCount(0);
  expect(requests.MANUAL).toBe(1);
  await page.getByRole('button', { name: 'Refresh MANUAL' }).click();
  await expect.poll(() => requests.MANUAL).toBe(2);
  expect(queryStrings.AUTO).toEqual([null, null]);
  expect(queryStrings.MANUAL).toEqual([null, '1']);
  await page.getByRole('button', { name:'Refresh all' }).click();
  await expect.poll(() => requests).toEqual({ AUTO:3, MANUAL:3 });
  expect(queryStrings.AUTO[2]).toBe('1');
  expect(queryStrings.MANUAL[2]).toBe('1');
  await page.getByLabel('Time window').selectOption('6');
  await expect.poll(() => requests).toEqual({ AUTO:4, MANUAL:4 });
  expect(queryStrings.AUTO[3]).toBeNull();
  expect(queryStrings.MANUAL[3]).toBeNull();
});

test('Monitoring refreshes a tile when its cached server result expires', async ({ page }) => {
  await page.clock.install();
  let requests = 0;
  await page.route('**/api/monitoring', route => route.fulfill({ json:[
    { code:'AGED', description:'Aged', group:'ERP', direction:'Inbound', tileOrder:0, colour:'#315d88', autoRefresh:5 }
  ] }));
  await page.route('**/api/monitoring/AGED?hours=*', route => {
    requests++;
    return route.fulfill({ headers:{ 'X-Cache-Expires-In-Ms':requests === 1 ? '60000' : '300000' },
      json:{ status:'OK', count:0, latest:null, checkedAt:new Date().toISOString(), reasons:[], paths:[] } });
  });
  await page.goto(`${url}/#/monitoring`);
  await expect(page.getByRole('button', { name:'Open AGED files' })).toHaveAccessibleName(/, OK$/);
  await page.clock.fastForward(61000);
  await expect.poll(() => requests).toBe(2);
});

test('Monitoring shows independent refresh indicators for file and SQL tiles', async ({ page }) => {
  const pending = { file: [], sql: [] };
  await page.route('**/api/monitoring', route => route.fulfill({ json: [
    { code:'ITEM', description:'File signal', group:'ERP', direction:'Inbound', tileOrder:0, colour:'#315d88', autoRefresh:0 },
    { code:'ITEM', description:'SQL signal', group:'ERP', direction:'Inbound', tileOrder:1, colour:'#315d88', autoRefresh:0, type:'sql' }
  ] }));
  const delay = type => async route => {
    const response = await new Promise(resolve => pending[type].push(resolve));
    await route.fulfill(response);
  };
  await page.route('**/api/monitoring/ITEM?hours=*', delay('file'));
  await page.route('**/api/monitoring-sql/ITEM?hours=*', delay('sql'));
  const success = { json: { status:'OK', count:1, latest:null, checkedAt:new Date().toISOString(), reasons:[], paths:[] } };
  await page.goto(`${url}/#/monitoring`);
  const file = page.locator('.monitoring-tile').filter({ has:page.locator('[title*="File signal"]') });
  const sql = page.locator('.monitoring-tile').filter({ has:page.locator('[title*="SQL signal"]') });
  await expect(file.locator('.tile-refreshing')).toBeVisible();
  await expect(sql.locator('.tile-refreshing')).toBeVisible();
  await expect(file.getByRole('status')).toHaveText('Refreshing ITEM file signal');
  await expect(sql.getByRole('status')).toHaveText('Refreshing ITEM SQL signal');
  await expect(file.getByRole('button', { name:'Refresh ITEM' })).toBeDisabled();
  await expect.poll(() => pending.file.length).toBe(1);
  await expect.poll(() => pending.sql.length).toBe(1);
  pending.file.shift()(success);
  await expect(file.locator('.tile-refreshing')).toHaveCount(0);
  await expect(file.locator('.signal-tile-main')).toHaveAccessibleName(/, OK$/);
  await expect(sql.locator('.tile-refreshing')).toBeVisible();
  pending.sql.shift()(success);
  await expect(sql.locator('.tile-refreshing')).toHaveCount(0);

  await sql.getByRole('button', { name:'Refresh ITEM SQL signal' }).click();
  await expect(sql.locator('.tile-refreshing')).toBeVisible();
  await expect(sql.locator('.signal-tile-main')).toHaveAccessibleName(/, OK$/);
  await expect(file.locator('.tile-refreshing')).toHaveCount(0);
  await expect.poll(() => pending.sql.length).toBe(1);
  pending.sql.shift()({ status:500, json:{ message:'Procedure failed' } });
  await expect(sql.locator('.tile-refreshing')).toHaveCount(0);
  await expect(sql).toContainText('Unknown');
  await expect(sql).toContainText('Procedure failed');
  await expect(sql.getByRole('button', { name:'Refresh ITEM SQL signal' })).toBeEnabled();

  await page.getByRole('button', { name:'Refresh all' }).click();
  await expect(file.locator('.tile-refreshing')).toBeVisible();
  await expect(sql.locator('.tile-refreshing')).toBeVisible();
  await expect.poll(() => pending.file.length).toBe(1);
  await expect.poll(() => pending.sql.length).toBe(1);
  pending.file.shift()(success);
  pending.sql.shift()(success);
  await expect(page.locator('.tile-refreshing')).toHaveCount(0);
});

test('Monitoring tile background follows status and updates on refresh', async ({ page }) => {
  let status = 'Failed';
  await page.route('**/api/monitoring', route => route.fulfill({ json: [{
    code: 'STATUS', description: 'Status signal', group: 'ERP', direction: 'Inbound', tileOrder: 0, colour: '#315d88', autoRefresh: 0
  }] }));
  await page.route('**/api/monitoring/*?hours=*', route => route.fulfill({ json: {
    status, count: 0, latest: null, checkedAt: new Date().toISOString(), reasons: [], paths: []
  } }));
  await page.goto(`${url}/#/monitoring`);
  const tile = page.locator('.monitoring-tile');
  const lamp = tile.locator('.tile-lamp');
  await expect(tile).toContainText('Failed');
  await expect(tile).toHaveCSS('background-color', 'rgb(195, 18, 47)');
  // A problem colours the whole tile; a healthy tile stays white with a green lamp.
  for (const [next, colour, part] of [['OK', 'rgb(27, 122, 69)', lamp], ['Overdue', 'rgb(245, 168, 0)', tile], ['Unknown', 'rgb(89, 99, 110)', tile], ['Failed', 'rgb(195, 18, 47)', tile]]) {
    status = next;
    await page.getByRole('button', { name: 'Refresh STATUS' }).click();
    await expect(tile.locator('.signal-tile-main')).toHaveAccessibleName(new RegExp(`, ${next}$`));
    await expect(part).toHaveCSS('background-color', colour);
  }
});

test('SQL tile displays all cached query tables without rerunning the query on click', async ({ page }) => {
  await page.clock.install();
  const pending = [];
  let requests = 0;
  await page.route('**/api/monitoring', route => route.fulfill({ json:[{
    code:'QUERY', description:'Query signal', group:'ERP', direction:'Inbound',
    tileOrder:0, colour:'#315d88', autoRefresh:1, type:'sql'
  }] }));
  await page.route('**/api/monitoring-sql/QUERY?hours=*', async route => {
    requests++;
    await route.fulfill(await new Promise(resolve => pending.push(resolve)));
  });
  await page.goto(`${url}/#/monitoring`);
  const open = page.getByRole('button', { name:'Open QUERY SQL query results' });
  await open.click();
  const dialog = page.getByRole('dialog', { name:'QUERY - Query results' });
  await expect(dialog.getByText('Waiting for query results.')).toBeVisible();
  await expect.poll(() => pending.length).toBe(1);
  const resultSets = [
    { columns:['Status','ErrorMessage'], rows:[['OK',null]] },
    { columns:['ID','Value'], rows:[['1','first'], ['2','second']] },
    { columns:['Empty'], rows:[] }
  ];
  pending.shift()({ json:{ status:'OK', errorMessage:null, checkedAt:new Date().toISOString(), resultSets } });
  await expect(dialog.getByRole('heading', { name:'Result set 1 (1 record)', exact:true })).toBeVisible();
  await expect(dialog.getByRole('heading', { name:'Result set 2 (2 records)', exact:true })).toBeVisible();
  await expect(dialog.getByRole('heading', { name:'Result set 3 (0 records)', exact:true })).toBeVisible();
  await expect(dialog.getByRole('region', { name:'SQL query result set 1' })).toContainText('NULL');
  await expect(dialog.getByRole('region', { name:'SQL query result set 2' })).toContainText('second');
  await expect(dialog.getByRole('region', { name:'SQL query result set 3' })).toContainText('No records.');
  expect(requests).toBe(1);
  await dialog.getByRole('button', { name:'Close' }).click();
  await open.click();
  await expect(dialog.getByRole('region', { name:'SQL query result set 2' })).toContainText('first');
  expect(requests).toBe(1);

  await page.clock.fastForward(61000);
  await expect(dialog.getByText('Refreshing results...')).toBeVisible();
  await expect(dialog.getByRole('region', { name:'SQL query result set 2' })).toContainText('first');
  await expect.poll(() => pending.length).toBe(1);
  pending.shift()({ status:502, json:{ message:'Invalid status result.', checkedAt:new Date().toISOString(),
    resultSets:[{ columns:['Other'], rows:[['still visible']] }] } });
  await expect(dialog.getByRole('alert')).toContainText('Invalid status result.');
  await expect(dialog.getByRole('heading', { name:'Result set 1 (1 record)', exact:true })).toBeVisible();
  await expect(dialog.getByRole('region', { name:'SQL query result set 1' })).toContainText('still visible');
  await expect(dialog.getByRole('region', { name:'SQL query result set 2' })).toHaveCount(0);
  await expect(page.locator('.monitoring-tile')).toContainText('Unknown');
  expect(requests).toBe(2);
  await dialog.getByRole('button', { name:'Close' }).click();
  await page.getByRole('button', { name:'Refresh QUERY SQL signal' }).click();
  await expect.poll(() => pending.length).toBe(1);
  pending.shift()({ status:502, json:{ message:'SQL connection failed.' } });
  await expect(page.locator('.monitoring-tile')).toContainText('SQL connection failed.');
  await open.click();
  await expect(dialog.getByRole('alert')).toContainText('SQL connection failed.');
  await expect(dialog.getByText('No query result tables available.')).toBeVisible();
  expect(requests).toBe(3);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('Monitoring displays SQL and file signals with the same code independently', async ({ page }) => {
  let sqlStatus = 'Failed';
  let sqlRequests = 0;
  const server = `SQL-${'longservername'.repeat(10)}`;
  const database = `DB-${'longdatabasename'.repeat(10)}`;
  await page.route('**/api/monitoring', route => route.fulfill({ json:[
    { code:'ITEM', description:'File signal', group:'ERP', direction:'Inbound', tileOrder:0, colour:'#315d88', autoRefresh:0 },
    { code:'ITEM', description:'SQL signal', group:'ERP', direction:'Outbound', tileOrder:1, colour:'#3d747e', autoRefresh:0, type:'sql', server, database }
  ] }));
  await page.route('**/api/monitoring/ITEM?hours=*', route => route.fulfill({ json:{
    status:'OK', count:1, latest:null, checkedAt:new Date().toISOString(), reasons:[], paths:[]
  } }));
  await page.route('**/api/monitoring-sql/ITEM?hours=*', route => {
    sqlRequests++;
    return route.fulfill({ json:{ status:sqlStatus, errorMessage:sqlStatus === 'Failed' ? 'SQL failed detail' : null, checkedAt:new Date().toISOString() } });
  });
  await page.goto(`${url}/#/monitoring`);
  const file = page.getByRole('button', { name:'Open ITEM files' });
  const sql = page.locator('.monitoring-tile').filter({ has:page.locator('[title*="SQL signal"]') });
  await expect(file).toHaveAccessibleName(/, OK$/);
  await expect(file).toContainText('In WIP, last 24 h1');
  await expect(sql).toContainText('SQL out');
  await expect(sql).toContainText(`${server} / ${database}`);
  await expect(file).not.toContainText(server);
  const layout = await sql.evaluate(tile => {
    return { scrollWidth:tile.scrollWidth, clientWidth:tile.clientWidth };
  });
  expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth);
  await expect(sql).toContainText('Failed');
  await expect(sql).toContainText('SQL failed detail');
  await expect(sql).toHaveCSS('background-color', 'rgb(195, 18, 47)');
  await expect(sql.getByRole('button', { name:'Open ITEM files' })).toHaveCount(0);
  sqlStatus = 'OK';
  await sql.getByRole('button', { name:'Refresh ITEM SQL signal' }).click();
  await expect(sql.locator('.signal-tile-main')).toHaveAccessibleName(/, OK$/);
  await expect(sql).not.toContainText('SQL failed detail');
  await expect(sql.locator('.tile-lamp')).toHaveCSS('background-color', 'rgb(27, 122, 69)');
  // With one shared SQL source the heading names it, not every tile.
  await page.getByLabel('Dashboard layout').selectOption('category');
  await expect(page.locator('.signal-group-heading')).toContainText(`${server} / ${database}`);
  await expect(sql.locator('.tile-connection')).toHaveCount(0);
  expect(sqlRequests).toBe(2);
  await file.click();
  await expect(page.getByRole('dialog', { name:'ITEM files' })).toBeVisible();
});

test('SQL monitoring passes the selected time window on load and refresh', async ({ page }) => {
  await page.clock.install();
  const windows = [];
  await page.route('**/api/monitoring', route => route.fulfill({ json:[{
    code:'WINDOW', description:'Window signal', group:'ERP', direction:'Inbound',
    tileOrder:0, colour:'#315d88', autoRefresh:1, type:'sql'
  }] }));
  await page.route('**/api/monitoring-sql/WINDOW?hours=*', route => {
    windows.push(new URL(route.request().url()).searchParams.get('hours'));
    return route.fulfill({ json:{ status:'OK', errorMessage:null, checkedAt:new Date().toISOString() } });
  });
  await page.goto(`${url}/#/monitoring`);
  const refresh = page.getByRole('button', { name:'Refresh WINDOW SQL signal' });
  await expect.poll(() => windows.length).toBe(1);
  expect(windows).toEqual(['24']);
  await page.getByLabel('Time window').selectOption('6');
  await expect.poll(() => windows.length).toBe(2);
  await expect(refresh).toBeEnabled();
  await refresh.click();
  await expect.poll(() => windows.length).toBe(3);
  await expect(refresh).toBeEnabled();
  await page.clock.fastForward(61000);
  await expect.poll(() => windows.length).toBe(4);
  expect(windows).toEqual(['24', '6', '6', '6']);
});

test('SQL monitoring auto-refreshes and surfaces procedure failures as Unknown', async ({ page }) => {
  await page.clock.install();
  let requests = 0;
  await page.route('**/api/monitoring', route => route.fulfill({ json:[{
    code:'SQLMON', description:'Database signal', group:'ERP', direction:'Inbound',
    tileOrder:0, colour:'#315d88', autoRefresh:1, type:'sql'
  }] }));
  await page.route('**/api/monitoring-sql/SQLMON?hours=*', route => {
    requests++;
    return route.fulfill(requests === 1
      ? { json:{ status:'Overdue', errorMessage:'Not received', checkedAt:new Date().toISOString() } }
      : { status:502, json:{ message:'Unable to load SQL Server signal.' } });
  });
  await page.goto(`${url}/#/monitoring`);
  const tile = page.locator('.monitoring-tile');
  await expect(tile).toContainText('Overdue');
  await expect(tile).toContainText('Not received');
  await page.clock.fastForward(61000);
  await expect(tile).toContainText('Unknown');
  await expect(tile).toContainText('Unable to load SQL Server signal.');
  await expect(tile).not.toContainText('Not received');
  expect(requests).toBe(2);
  await page.getByRole('button', { name:/^Unknown/ }).click();
  await expect(tile).toBeVisible();
});

test('Monitoring reads configured files through the real API', async ({ page }) => {
  let original;
  try { original = await readFile(configurationFile); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const folder = join(directory, 'monitoring-live');
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'signal.txt'), 'actual file content');
  const signal = { ...newFileSignal(), code: 'LIVE', description: 'Live signal', pattern: '*.txt', format: 'TXT',
    frequency: 0, maxWip: 0, overdue: 0, autoRefresh: 0,
    paths: [{ role: 'WIP / Active', path: folder, subfolders: false }] };
  await writeFile(configurationFile, JSON.stringify({ connection: { server: 'SQL', database: 'DB', timeout: 1 }, paths: [], flowChecks: [], fileSignals: [signal] }));
  try {
    await page.goto(`${url}/#/monitoring`);
    const tile = page.getByRole('button', { name: 'Open LIVE files' });
    await expect(tile).toContainText('In WIP, last 24 h1');
    await tile.click();
    const dialog = page.getByRole('dialog', { name: 'LIVE files' });
    await dialog.getByLabel('Search files and contents').fill('actual file content');
    await dialog.getByRole('button', { name: 'signal.txt' }).click();
    await expect(page.getByRole('dialog', { name: 'signal.txt' }).locator('pre')).toHaveText('actual file content');
  } finally {
    if (original) await writeFile(configurationFile, original);
    else await rm(configurationFile, { force: true });
  }
});

test('Browsers share file signal results and manual refreshes update the server cache', async ({ page }) => {
  let original;
  try { original = await readFile(configurationFile); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const folder = join(directory, 'monitoring-shared-cache');
  await mkdir(folder, { recursive:true });
  await writeFile(join(folder, 'one.txt'), 'one');
  const signal = { ...newFileSignal(), code:'SHARED', pattern:'*.txt', format:'TXT', frequency:0, maxWip:0, overdue:0, autoRefresh:60,
    paths:[{ role:'WIP / Active', path:folder, subfolders:false }] };
  await writeFile(configurationFile, JSON.stringify({ connection:{ timeout:1 }, paths:[], flowChecks:[], fileSignals:[signal] }));
  const other = await page.context().newPage();
  try {
    await page.goto(`${url}/#/monitoring`);
    await expect(page.getByRole('button', { name:'Open SHARED files' })).toContainText('In WIP, last 24 h1');
    await writeFile(join(folder, 'two.txt'), 'two');
    await other.goto(`${url}/#/monitoring`);
    await expect(other.getByRole('button', { name:'Open SHARED files' })).toContainText('In WIP, last 24 h1');
    await page.getByRole('button', { name:'Refresh SHARED' }).click();
    await expect(page.getByRole('button', { name:'Open SHARED files' })).toContainText('In WIP, last 24 h2');
    await other.reload();
    await expect(other.getByRole('button', { name:'Open SHARED files' })).toContainText('In WIP, last 24 h2');
    await writeFile(join(folder, 'three.txt'), 'three');
    await other.getByRole('button', { name:'Refresh all' }).click();
    await expect(other.getByRole('button', { name:'Open SHARED files' })).toContainText('In WIP, last 24 h3');
    await page.reload();
    await expect(page.getByRole('button', { name:'Open SHARED files' })).toContainText('In WIP, last 24 h3');
  } finally {
    await other.close();
    if (original) await writeFile(configurationFile, original);
    else await rm(configurationFile, { force:true });
  }
});

test('Folder monitoring shows saved folders and refreshes counts', async ({ page }) => {
  await page.clock.install();
  let requests = 0;
  const folders = [
    { name: 'Archive', path: '\\\\server\\archive', threshold: 2, fileCount: 2, earliestCreated: '2026-12-13T04:30:00.000Z', error: null },
    { name: 'Empty', path: '\\\\server\\empty', threshold: 0, fileCount: 0, earliestCreated: null, error: null },
    { name: 'Offline', path: '\\\\server\\offline', threshold: 100, fileCount: null, earliestCreated: null, error: 'Unable to read folder.' }
  ];
  await page.route('**/api/folder-monitoring', route => {
    requests++;
    return route.fulfill({ json: { folders} });
  });
  await page.goto(`${url}/#/folder-monitoring`);
  const section = page.locator('.folder-monitoring');
  await expect(section.getByRole('heading', { name: 'Folder monitoring' })).toBeVisible();
  const rows = section.locator('tbody tr');
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0).locator('td')).toHaveText(['Archive', '\\\\server\\archive', '2', new Date(folders[0].earliestCreated).toLocaleString()]);
  await expect(rows.nth(1).locator('td')).toHaveText(['Empty', '\\\\server\\empty', '0', 'No files']);
  await expect(rows.nth(2).getByRole('alert')).toHaveText('Unable to read folder.');
  await expect(rows.first().locator('td').nth(2)).not.toHaveClass('file-count-over-threshold');
  await expect(rows.nth(1).locator('td').nth(2)).not.toHaveClass('file-count-over-threshold');
  folders[0].fileCount = 3;
  const initial = requests;
  await section.getByRole('button', { name: 'Refresh' }).click();
  await expect(rows.first().locator('td').nth(2)).toHaveText('3');
  await expect(rows.first().locator('td').nth(2)).toHaveCSS('color','rgb(169, 15, 40)');
  expect(requests).toBeGreaterThan(initial);
  const afterRefresh = requests;
  folders[1].fileCount = 10;
  folders[1].earliestCreated = folders[0].earliestCreated;
  await page.clock.fastForward(60000);
  await expect.poll(() => requests).toBeGreaterThan(afterRefresh);
  await expect(rows).toHaveCount(3);
  await expect(rows.locator('td:first-child')).toHaveText(['Empty','Archive','Offline']);
  const afterTimer = requests;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect.poll(() => requests).toBeGreaterThan(afterTimer);
});

test('Folder monitoring shows empty configuration and reports API failures', async ({ page }) => {
  let fail = false;
  await page.route('**/api/folder-monitoring', route => route.fulfill(fail
    ? { status: 500, json: { message: 'Folder configuration unavailable.' } }
    : { json: { folders: [] } }));
  await page.goto(`${url}/#/folder-monitoring`);
  const section = page.locator('.folder-monitoring');
  await expect(section.getByText('No network paths configured.')).toBeVisible();
  fail = true;
  await section.getByRole('button', { name: 'Refresh' }).click();
  await expect(section.getByRole('alert')).toHaveText('Folder configuration unavailable.');
  await expect(section.getByText('No network paths configured.')).toHaveCount(0);
});

test('Retired FAI routes fall back to Monitoring without sidebar entries', async ({ page }) => {
  for (const hash of ['#/sfccom', '#/packsn', '#/invmov']) {
    await page.goto(`${url}/${hash}`);
    await expect(page.locator('.signals-monitoring h1')).toBeVisible();
    await expect(page.locator('.sidebar nav').getByRole('button', { name: /SFCCOM|PACKSN|INVMOV/ })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Signal Overview' })).toHaveCount(0);
  }
});

async function openSection(page, label) {
  await page.locator('.admin-nav').getByRole('button', { name:label, exact:true }).click();
  await expect(page.locator('.admin-section:visible').getByRole('heading', { name:label, exact:true })).toBeVisible();
}

test('Monitoring settings add, edit, save, cancel and delete file signals', async ({page}) => {
  await page.goto(`${url}/#/admin`);
  await openSection(page, 'Signals and connections');
  const card=page.locator('.admin-section').first();
  await expect(card).toBeVisible();
  await card.getByRole('tab',{name:'Connections',exact:true}).click();
  await expect(card.getByRole('heading',{name:'SQL Server connections'})).toBeVisible();
  await expect(card.getByRole('heading',{name:'SFTP servers'})).toBeVisible();
  await card.getByRole('tab',{name:'File-based signals'}).click();
  await card.getByRole('button',{name:'+ Add file Signal'}).click();
  let dialog=page.getByRole('dialog',{name:'Add File-based Signal'});
  await expect(dialog.getByLabel('Record node / path')).toHaveCount(0);
  await expect(dialog.getByLabel('Key field (for existence check)')).toHaveCount(0);
  await dialog.getByLabel('Signal code').fill('ITM_XML');
  await dialog.getByLabel('Description (shown on tile)').fill('Item master');
  await dialog.getByLabel('Tile group').selectOption('Customer');
  await dialog.getByLabel('Direction').selectOption('Outbound');
  await dialog.getByLabel('File name pattern').fill('ITM_*.xml');
  await dialog.getByLabel('Format').selectOption('JSON');
  await dialog.getByLabel('Tile auto-refresh (minutes)').fill('61');
  await dialog.getByRole('button',{name:'Apply',exact:true}).click();
  await expect(dialog.getByRole('alert')).toContainText('allowed range');
  await dialog.getByLabel('Tile auto-refresh (minutes)').fill('0');
  await dialog.getByLabel('Expected frequency (minutes)').fill('60');
  await dialog.getByLabel('Max time in WIP (minutes)').fill('1440');
  await dialog.getByLabel('Overdue when nothing within (minutes)').fill('0');
  await dialog.getByLabel('Failed when').selectOption('Parse error');
  await dialog.getByRole('button',{name:'+ Add path'}).click();
  await dialog.getByLabel('Role 1').selectOption('WIP / Active');
  await dialog.getByLabel('Signal path 1',{exact:true}).fill('\\\\server\\out');
  await dialog.getByLabel('Sub-folders 1').selectOption('Yes');
  await dialog.getByRole('button',{name:'Apply',exact:true}).click();
  await expect(card.locator('tbody tr')).toContainText(['ITM_XML']);
  await card.getByRole('button',{name:'+ Add file Signal'}).click();
  dialog=page.getByRole('dialog',{name:'Add File-based Signal'});
  await dialog.getByLabel('Signal code').fill('itm_xml');
  await dialog.getByLabel('File name pattern').fill('*.xml');
  await dialog.getByRole('button',{name:'Apply',exact:true}).click();
  await expect(dialog.getByRole('alert')).toContainText('unique');
  await dialog.getByRole('button',{name:'Cancel'}).click();
  await page.getByRole('button',{name:'Save configuration'}).click();
  await expect(page.getByText('Configuration saved',{exact:true})).toBeVisible();
  await page.reload();
  await openSection(page, 'Signals and connections');
  await expect(card.locator('tbody tr')).toContainText(['ITM_XML']);
  await card.getByRole('button',{name:'Edit'}).click();
  dialog=page.getByRole('dialog',{name:'Edit File-based Signal'});
  await expect(dialog.getByLabel('Tile group')).toHaveValue('Customer');
  await expect(dialog.getByLabel('Sub-folders 1')).toHaveValue('Yes');
  await dialog.getByLabel('Signal code').fill('CHANGED');
  await dialog.getByRole('button',{name:'Cancel'}).click();
  await expect(card.locator('tbody tr')).toContainText(['ITM_XML']);
  await card.getByRole('checkbox',{name:'Enable ITM_XML'}).uncheck();
  await page.getByRole('button', { name:'Discard', exact:true }).click();
  await expect(card.getByRole('checkbox',{name:'Enable ITM_XML'})).toBeChecked();
  await card.getByRole('checkbox',{name:'Enable ITM_XML'}).uncheck();
  await page.getByRole('button',{name:'Save configuration'}).click();
  await expect(page.getByText('Configuration saved',{exact:true})).toBeVisible();
  await page.reload();
  await openSection(page, 'Signals and connections');
  await expect(card.getByRole('checkbox',{name:'Enable ITM_XML'})).not.toBeChecked();
  await card.getByRole('button',{name:'Edit'}).click();
  dialog=page.getByRole('dialog',{name:'Edit File-based Signal'});
  await dialog.getByLabel('Signal code').fill('CHANGED');
  await dialog.getByRole('button',{name:'Apply',exact:true}).click();
  await page.getByRole('button',{name:'Save configuration'}).click();
  await expect(page.getByText('Configuration saved',{exact:true})).toBeVisible();
  await page.reload();
  await openSection(page, 'Signals and connections');
  await expect(card.getByRole('checkbox',{name:'Enable CHANGED'})).not.toBeChecked();
  await card.getByRole('button',{name:'Edit'}).click();
  page.once('dialog',dialog=>dialog.accept());
  await page.getByRole('dialog',{name:'Edit File-based Signal'}).getByRole('button',{name:'Delete'}).click();
  await expect(card.getByText('No file-based signals configured.')).toBeVisible();
  await page.getByRole('button',{name:'Save configuration'}).click();
  await expect(page.getByText('Configuration saved',{exact:true})).toBeVisible();
  await page.reload();
  await openSection(page, 'Signals and connections');
  await card.getByRole('tab',{name:'File-based signals',exact:true}).click();
  await expect(card.getByText('No file-based signals configured.')).toBeVisible();
});

test('SQL signal editor blocks physical writes but allows temporary table writes', async ({ page }) => {
  const connection = { id:'erp', name:'ERP', server:'sql', database:'db', timeout:30, authentication:'Windows (service account)', username:'' };
  const signal = { ...newSqlSignal(), code:'TEST', connectionId:'erp', query:'SELECT 1' };
  const runRequests = [];
  await page.route('**/api/admin/run-sql-signal-query', route => {
    runRequests.push(route.request().postDataJSON());
    return route.fulfill({ json:{ success:true, status:'OK', errorMessage:null, checkedAt:new Date().toISOString(),
      resultSets:[{ columns:['Status','ErrorMessage'], rows:[['OK',null]] }] } });
  });
  await writeFile(configurationFile, JSON.stringify({ connection:{ timeout:30 }, paths:[], flowChecks:[], sqlConnections:[connection], sqlSignals:[signal] }));
  await page.goto(`${url}/#/admin`);
  await openSection(page, 'Signals and connections');
  const card = page.locator('.admin-section').first();
  await card.getByRole('tab', { name:'SQL Server signals' }).click();
  await card.getByRole('button', { name:'Edit' }).click();
  const dialog = page.getByRole('dialog', { name:'Edit SQL Server Signal' });
  for (const query of ['INSERT INTO dbo.Orders VALUES (1)', 'UPDATE dbo.Orders SET id = 1', 'DELETE FROM dbo.Orders']) {
    await dialog.getByLabel('SQL Query').fill(query);
    await dialog.getByRole('button', { name:'Apply', exact:true }).click();
    await expect(dialog.getByRole('alert')).toContainText('must not change physical tables');
    await dialog.getByRole('button', { name:'Run Query' }).click();
    const results = page.getByRole('dialog', { name:'Run Query - Results' });
    await expect(results.getByRole('alert')).toContainText('must not change physical tables');
    await results.getByRole('button', { name:'Close' }).click();
  }
  expect(runRequests).toHaveLength(0);
  const allowed = 'INSERT INTO @items VALUES (1); UPDATE #items SET id = 2; DELETE FROM #items;';
  await dialog.getByLabel('SQL Query').fill(allowed);
  await dialog.getByRole('button', { name:'Run Query' }).click();
  const results = page.getByRole('dialog', { name:'Run Query - Results' });
  await expect(results.getByText('Tile status: OK')).toBeVisible();
  expect(runRequests).toHaveLength(1);
  expect(runRequests[0].query).toBe(allowed);
  await results.getByRole('button', { name:'Close' }).click();
  await dialog.getByRole('button', { name:'Apply', exact:true }).click();
  await expect(dialog).toHaveCount(0);
  await card.getByRole('button', { name:'Edit' }).click();
  await expect(page.getByRole('dialog', { name:'Edit SQL Server Signal' }).getByLabel('SQL Query')).toHaveValue(allowed);
});

test('SQL Server signal settings stage, validate, persist and link to connections', async ({ page }) => {
  let original;
  try { original = await readFile(configurationFile); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const connection = { id:'erp', name:'BAAN_ERP', server:'sql', database:'db', timeout:30, authentication:'Windows (service account)', username:'' };
  await writeFile(configurationFile, JSON.stringify({ connection:{ server:'SQL', database:'DB', timeout:30 }, paths:[], flowChecks:[], fileSignals:[], sqlConnections:[connection], sftpServers:[] }));
  try {
    await page.goto(`${url}/#/admin`);
    await openSection(page, 'Signals and connections');
    const card = page.locator('.admin-section').first();
    await card.getByRole('tab', { name:'SQL Server signals' }).click();
    await expect(card.getByText('No SQL Server signals configured.')).toBeVisible();
    await card.getByRole('button', { name:'+ Add SQL Server Signal' }).click();
    let dialog = page.getByRole('dialog', { name:'Add SQL Server Signal' });
    await dialog.getByLabel('Signal code').fill('WO_REL');
    await dialog.getByLabel('Description (shown on tile)').fill('Work order release');
    await dialog.getByLabel('SQL Server connection').selectOption({ label:'BAAN_ERP' });
    await expect(dialog.getByLabel('Key column')).toHaveCount(0);
    await dialog.getByRole('button', { name:'Generate Sample Script' }).click();
    const sample = await dialog.getByLabel('SQL Query').inputValue();
    expect(sample).toContain('{ExpectedFrequencyInMin}');
    expect(sample).toContain('{OverdueWhenNothingInMin}');
    expect(sample).toContain('{LastUTCTimeStamp}');
    expect(sample).toContain('AS Status');
    expect(sample).toContain('AS ErrorMessage');
    await dialog.getByLabel('SQL Query').fill('existing query');
    page.once('dialog', confirmation => confirmation.dismiss());
    await dialog.getByRole('button', { name:'Generate Sample Script' }).click();
    await expect(dialog.getByLabel('SQL Query')).toHaveValue('existing query');
    page.once('dialog', confirmation => confirmation.accept());
    await dialog.getByRole('button', { name:'Generate Sample Script' }).click();
    await expect(dialog.getByLabel('SQL Query')).toHaveValue(sample);
    let runRequest;
    await page.route('**/api/admin/run-sql-signal-query', route => {
      runRequest = route.request().postDataJSON();
      return route.fulfill({ json:{ success:true, status:'OK', errorMessage:null, checkedAt:new Date().toISOString(),
        resultSets:[{ columns:['Status','ErrorMessage'], rows:[['OK',null]] }, { columns:['EventName'], rows:[['Example event']] }] } });
    });
    await dialog.getByRole('button', { name:'Run Query' }).click();
    const results = page.getByRole('dialog', { name:'Run Query - Results' });
    await expect(results.getByText('Tile status: OK')).toBeVisible();
    await expect(results.getByRole('region', { name:'SQL query result set 2' })).toContainText('Example event');
    expect(runRequest.query).toBe(sample);
    expect(runRequest.connection.id).toBe('erp');
    await results.getByRole('button', { name:'Close' }).click();
    await expect(results).toHaveCount(0);
    await expect(dialog).toBeVisible();
    const query = sample;
    await expect(dialog.getByRole('button', { name:'Test procedure' })).toHaveCount(0);
    await dialog.getByLabel('Tile auto-refresh (minutes)').fill('61');
    await dialog.getByRole('button', { name:'Apply', exact:true }).click();
    await expect(dialog.getByRole('alert')).toContainText('allowed range');
    await dialog.getByLabel('Tile auto-refresh (minutes)').fill('15');
    await dialog.getByLabel('Expected frequency (minutes)').fill('15');
    await dialog.getByLabel('Overdue when nothing within (minutes)').fill('60');
    await dialog.getByRole('button', { name:'Apply', exact:true }).click();
    await expect(card.locator('tbody tr')).toContainText(['WO_REL']);
    await expect(card.locator('tbody tr')).toContainText(['BAAN_ERP']);
    await page.getByRole('button', { name:'Save configuration', exact:true }).click();
    await expect(page.getByText('Configuration saved', { exact:true })).toBeVisible();
    await page.reload();
    await openSection(page, 'Signals and connections');
    await card.getByRole('tab', { name:'SQL Server signals' }).click();
    await card.getByRole('button', { name:'Edit' }).click();
    dialog = page.getByRole('dialog', { name:'Edit SQL Server Signal' });
    await expect(dialog.getByLabel('Key column')).toHaveCount(0);
    await expect(dialog.getByLabel('SQL Server connection')).toHaveValue('erp');
    await expect(dialog.getByLabel('Overdue when nothing within (minutes)')).toHaveValue('60');
    await expect(dialog.getByLabel('SQL Query')).toHaveValue(query);
    await dialog.getByLabel('SQL Query').fill('changed');
    await dialog.getByRole('button', { name:'Cancel' }).click();
    await card.getByRole('button', { name:'Edit' }).click();
    await expect(page.getByRole('dialog', { name:'Edit SQL Server Signal' }).getByLabel('SQL Query')).toHaveValue(query);
    await page.getByRole('dialog', { name:'Edit SQL Server Signal' }).getByRole('button', { name:'Cancel' }).click();
    await card.getByRole('checkbox', { name:'Enable WO_REL' }).uncheck();
    await page.getByRole('button', { name:'Discard', exact:true }).click();
    await expect(card.getByRole('checkbox', { name:'Enable WO_REL' })).toBeChecked();
    await card.getByRole('tab', { name:'Connections', exact:true }).click();
    await card.locator('.connection-settings-table').nth(1).getByRole('button', { name:'Edit' }).click();
    const connectionDialog = page.getByRole('dialog', { name:'Edit SQL Server connection' });
    await connectionDialog.getByRole('button', { name:'Delete' }).click();
    await expect(connectionDialog.getByRole('alert')).toContainText('used by a SQL Server signal');
    await connectionDialog.getByLabel('Name').fill('ERP_RENAMED');
    await connectionDialog.getByRole('button', { name:'Apply', exact:true }).click();
    await card.getByRole('tab', { name:'SQL Server signals' }).click();
    await expect(card.locator('tbody tr')).toContainText(['ERP_RENAMED']);
    await page.getByRole('button', { name:'Save configuration', exact:true }).click();
    await expect(page.getByText('Configuration saved', { exact:true })).toBeVisible();
    await page.reload();
    await openSection(page, 'Signals and connections');
    await card.getByRole('tab', { name:'SQL Server signals' }).click();
    await expect(card.locator('tbody tr')).toContainText(['ERP_RENAMED']);
    await card.getByRole('button', { name:'Edit' }).click();
    page.once('dialog', confirmation => confirmation.accept());
    await page.getByRole('dialog', { name:'Edit SQL Server Signal' }).getByRole('button', { name:'Delete' }).click();
    await page.getByRole('button', { name:'Save configuration', exact:true }).click();
    await expect(page.getByText('Configuration saved', { exact:true })).toBeVisible();
    await page.reload();
    await openSection(page, 'Signals and connections');
    await card.getByRole('tab', { name:'SQL Server signals' }).click();
    await expect(card.getByText('No SQL Server signals configured.')).toBeVisible();
  } finally {
    if (original) await writeFile(configurationFile, original);
    else await rm(configurationFile, { force:true });
  }
});

test('SFTP signal settings select an SFTP server, persist and appear on Monitoring', async ({ page }) => {
  let original;
  try { original = await readFile(configurationFile); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const servers = [
    { id:'partner', name:'Partner', host:'sftp.partner', port:22, username:'svc', authentication:'Private key file', privateKeyFile:'C:\\keys\\partner' },
    { id:'bank', name:'Bank', host:'sftp.bank', port:2222, username:'svc', authentication:'Private key file', privateKeyFile:'C:\\keys\\bank' }
  ];
  await writeFile(configurationFile, JSON.stringify({ connection:{ timeout:30 }, paths:[], flowChecks:[], fileSignals:[], sqlConnections:[], sftpServers:servers }));
  try {
    await page.goto(`${url}/#/admin`);
    await openSection(page, 'Signals and connections');
    const card = page.locator('.admin-section').first();
    await card.getByRole('tab', { name:'SFTP signals', exact:true }).click();
    await expect(card.getByText('No SFTP signals configured.')).toBeVisible();
    await card.getByRole('button', { name:'+ Add SFTP Signal' }).click();
    let dialog = page.getByRole('dialog', { name:'Add SFTP Signal' });
    await expect(dialog.getByLabel('Use file-based impersonation for all paths')).toHaveCount(0);
    await expect(dialog.getByLabel('SFTP server')).toHaveValue('partner');
    await dialog.getByLabel('SFTP server').selectOption('');
    await dialog.getByLabel('Signal code').fill('BANK_OUT');
    await dialog.getByLabel('File name pattern').fill('*.csv');
    await dialog.getByRole('button', { name:'+ Add path' }).click();
    await dialog.getByLabel('Signal path 1', { exact:true }).fill('/outbound/wip');
    await dialog.getByRole('button', { name:'Apply', exact:true }).click();
    await expect(dialog.getByRole('alert')).toContainText('Select an existing SFTP server');
    await dialog.getByLabel('SFTP server').selectOption({ label:'Bank (sftp.bank)' });
    await dialog.getByRole('button', { name:'Apply', exact:true }).click();
    await expect(card.locator('tbody tr')).toContainText(['BANK_OUT']);
    await expect(card.locator('tbody tr')).toContainText(['Bank']);
    await page.getByRole('button', { name:'Save configuration', exact:true }).click();
    await expect(page.getByText('Configuration saved', { exact:true })).toBeVisible();
    expect(JSON.parse(await readFile(configurationFile, 'utf8')).sftpSignals.map(signal => [signal.code, signal.sftpServerId])).toEqual([['BANK_OUT', 'bank']]);
    await page.reload();
    await openSection(page, 'Signals and connections');
    await card.getByRole('tab', { name:'SFTP signals', exact:true }).click();
    await card.getByRole('button', { name:'Edit' }).click();
    dialog = page.getByRole('dialog', { name:'Edit SFTP Signal' });
    await expect(dialog.getByLabel('SFTP server')).toHaveValue('bank');
    await expect(dialog.getByLabel('Signal path 1', { exact:true })).toHaveValue('/outbound/wip');
    await dialog.getByRole('button', { name:'Cancel' }).click();
    await card.getByRole('tab', { name:'Connections', exact:true }).click();
    await card.locator('.connection-settings-card').filter({ has:page.getByRole('heading', { name:'SFTP servers' }) }).getByRole('button', { name:'Edit' }).nth(1).click();
    await page.getByRole('dialog', { name:'Edit SFTP server' }).getByRole('button', { name:'Delete' }).click();
    await expect(card.getByRole('alert')).toContainText('used by an SFTP signal');
    await page.goto(`${url}/#/monitoring`);
    const tile = page.locator('.monitoring-tile').filter({ hasText:'BANK_OUT' });
    await expect(tile).toContainText('SFTP in');
    await expect(tile).toContainText('SFTP: Bank');
  } finally {
    if (original) await writeFile(configurationFile, original);
    else await rm(configurationFile, { force:true });
  }
});

test('FTP servers and signals can be configured and monitored', async ({ page }) => {
  test.skip(process.platform !== 'win32', 'Windows DPAPI is required.');
  let original;
  try { original = await readFile(configurationFile); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  await writeFile(configurationFile, JSON.stringify({ connection:{ timeout:30 }, paths:[], flowChecks:[], fileSignals:[], sqlConnections:[], sftpServers:[] }));
  try {
    await page.route('**/api/monitoring-ftp/FTP_IN?hours=*', route => route.fulfill({ json:{
      status:'OK', count:1, checkedAt:new Date().toISOString(), reasons:[],
      paths:[{ role:'WIP / Active', path:'/inbound', error:null, files:[{ id:'one', name:'one.txt', created:new Date().toISOString(), size:4 }] }]
    } }));
    await page.route('**/api/monitoring-ftp/FTP_IN/files/one', route => route.fulfill({ contentType:'text/plain', body:'test' }));
    await page.goto(`${url}/#/admin`);
    await openSection(page, 'Signals and connections');
    const card = page.locator('.admin-section').first();
    await card.getByRole('tab', { name:'Connections' }).click();
    await expect(card.getByRole('heading', { name:'FTP configurations' })).toBeVisible();
    await card.getByRole('button', { name:'+ Add FTP server' }).click();
    let dialog = page.getByRole('dialog', { name:'Add FTP server' });
    await expect(dialog.getByText('FTP sends passwords and files unencrypted.', { exact:false })).toBeVisible();
    await expect(dialog.getByLabel('Port')).toHaveValue('21');
    await dialog.getByLabel('Name').fill('Partner');
    await dialog.getByLabel('Host').fill('ftp.partner');
    await dialog.getByLabel('User').fill('reader');
    await dialog.getByLabel('Password').fill('ftp-test-secret');
    await dialog.getByRole('button', { name:'Apply' }).click();
    await card.getByRole('tab', { name:'FTP signals', exact:true }).click();
    await card.getByRole('button', { name:'+ Add FTP Signal' }).click();
    dialog = page.getByRole('dialog', { name:'Add FTP Signal' });
    await expect(dialog.getByLabel('FTP server')).not.toHaveValue('');
    await dialog.getByLabel('Signal code').fill('FTP_IN');
    await dialog.getByLabel('File name pattern').fill('*.txt');
    await dialog.getByRole('button', { name:'+ Add path' }).click();
    await dialog.getByLabel('Signal path 1', { exact:true }).fill('/inbound');
    await dialog.getByRole('button', { name:'Apply' }).click();
    await page.getByRole('button', { name:'Save configuration', exact:true }).click();
    await expect(page.getByText('Configuration saved', { exact:true })).toBeVisible();
    const saved = JSON.parse(await readFile(configurationFile, 'utf8'));
    expect(saved.ftpSignals[0].ftpServerId).toBe(saved.ftpServers[0].id);
    expect(JSON.stringify(saved)).not.toContain('ftp-test-secret');
    await page.reload();
    await openSection(page, 'Signals and connections');
    await card.getByRole('tab', { name:'FTP signals', exact:true }).click();
    await expect(card.locator('tbody tr')).toContainText(['FTP_IN']);
    await card.getByRole('tab', { name:'Connections' }).click();
    await card.locator('.connection-settings-card').filter({ has:page.getByRole('heading', { name:'FTP configurations' }) }).getByRole('button', { name:'Edit' }).click();
    dialog = page.getByRole('dialog', { name:'Edit FTP server' });
    await dialog.getByRole('button', { name:'Delete' }).click();
    await expect(dialog.getByRole('alert')).toContainText('used by an FTP signal');
    await dialog.getByRole('button', { name:'Cancel' }).click();
    await page.goto(`${url}/#/monitoring`);
    const tile = page.locator('.monitoring-tile').filter({ hasText:'FTP_IN' });
    await expect(tile).toContainText('FTP in');
    await expect(tile).toContainText('FTP: Partner');
    await tile.locator('.signal-tile-main').click();
    dialog = page.getByRole('dialog', { name:'FTP_IN files' });
    await expect(dialog).toContainText('FTP server Partner');
    await dialog.getByRole('button', { name:'one.txt' }).click();
    await expect(page.getByRole('dialog', { name:'one.txt' }).locator('pre')).toHaveText('test');
  } finally {
    if (original) await writeFile(configurationFile, original);
    else await rm(configurationFile, { force:true });
  }
});

test('Admin signal tables can be searched and paged without losing row identity', async ({ page }) => {
  const fileSignals = Array.from({ length:12 }, (_, index) => ({ ...newFileSignal(), code:`ROW_${String(index + 1).padStart(2, '0')}`, description:`Signal ${index + 1}`, pattern:'*.txt' }));
  await page.route('**/api/admin/configuration', route => route.fulfill({ json:{ connection:{ timeout:30 }, paths:[], flowChecks:[], fileSignals } }));
  await page.goto(`${url}/#/admin`);
  await openSection(page, 'Signals and connections');
  const card = page.locator('.admin-section').first();
  await card.getByRole('tab', { name:'File-based signals' }).click();
  const rows = card.locator('tbody tr');
  await expect(rows).toHaveCount(10);
  await card.getByRole('button', { name:'Next' }).click();
  await expect(rows).toHaveCount(2);
  await expect(card.getByText('Showing 11–12 of 12')).toBeVisible();

  const search = card.getByRole('searchbox', { name:'Search file-based signals' });
  await search.fill('row_12');
  await expect(rows).toHaveCount(1);
  await rows.getByRole('button', { name:'Edit' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Signal code')).toHaveValue('ROW_12');
  await dialog.getByRole('button', { name:'Cancel' }).click();
  await search.fill('missing');
  await expect(rows).toHaveCount(0);
  await expect(card.getByText('No file-based signals match the search "missing".')).toBeVisible();

  await search.fill('');
  await card.getByLabel('Rows per page').selectOption('25');
  await expect(rows).toHaveCount(12);

  await rows.first().getByRole('checkbox').uncheck();
  await card.getByLabel('Filter by enabled').selectOption('Disabled');
  await expect(rows).toHaveCount(1);
  await card.getByLabel('Filter by direction').selectOption('Outbound');
  await expect(card.getByText('No file-based signals match the filters.')).toBeVisible();
  await card.getByRole('button', { name:'+ Add file Signal' }).click();
  await dialog.getByLabel('Signal code').fill('ADDED');
  await dialog.getByLabel('File name pattern').fill('*.txt');
  await dialog.getByRole('button', { name:'Apply' }).click();
  await expect(rows).toHaveCount(13);
  await expect(card.getByLabel('Filter by direction')).toHaveValue('');

  await page.setViewportSize({ width:800, height:900 });
  const table = card.locator('.monitoring-table');
  for (const scroll of [0, 10000]) {
    await table.evaluate((element, left) => { element.scrollLeft = left; }, scroll);
    await expect(rows.first().locator('td').first()).toBeInViewport({ ratio:.9 });
    await expect(rows.first().getByRole('button', { name:'Edit' })).toBeInViewport({ ratio:1 });
  }
});

test('Connection Add actions work when randomUUID is unavailable on an HTTP origin', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(globalThis.crypto, 'randomUUID', { value:undefined, configurable:true });
  });
  let configuration = { connection:{ server:'SQL', database:'DB', timeout:30 }, paths:[], flowChecks:[], fileSignals:[], sqlSignals:[], sqlConnections:[], sftpServers:[] };
  await page.route('**/api/admin/configuration', async route => {
    if (route.request().method() === 'POST') {
      configuration = route.request().postDataJSON();
      await route.fulfill({ json:{ success:true, portalAdmins:configuration.portalAdmins } });
    } else await route.fulfill({ json:configuration });
  });
  await page.goto(`${url}/#/admin`);
  await openSection(page, 'Signals and connections');
  const card = page.locator('.admin-section').first();
  await card.getByRole('tab', { name:'Connections', exact:true }).click();
  await card.getByRole('button', { name:'+ Add connection' }).click();
  const sql = page.getByRole('dialog', { name:'Add SQL Server connection' });
  await expect(sql).toBeVisible();
  await sql.getByLabel('Name').fill('HTTP SQL');
  await sql.getByLabel('Server').fill('sql-http');
  await sql.getByLabel('Database').fill('db-http');
  await sql.getByRole('button', { name:'Apply', exact:true }).click();
  await expect(card.locator('.connection-settings-table').nth(1)).toContainText('HTTP SQL');
  await card.getByRole('button', { name:'+ Add SFTP server' }).click();
  const sftp = page.getByRole('dialog', { name:'Add SFTP server' });
  await expect(sftp).toBeVisible();
  await sftp.getByLabel('Name').fill('HTTP SFTP');
  await sftp.getByLabel('Host').fill('sftp-http');
  await sftp.getByLabel('User').fill('reader');
  await sftp.getByLabel('Authentication').selectOption('Private key file');
  await sftp.getByLabel('Private key file', { exact:true }).fill('C:\\keys\\reader.ppk');
  await sftp.getByRole('button', { name:'Apply', exact:true }).click();
  await expect(card.locator('.connection-settings-table').nth(2)).toContainText('HTTP SFTP');
  await page.getByRole('button', { name:'Save configuration', exact:true }).click();
  await expect(page.getByText('Configuration saved', { exact:true })).toBeVisible();
  const sqlId = configuration.sqlConnections[0].id;
  const sftpId = configuration.sftpServers[0].id;
  expect(sqlId).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  expect(sftpId).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  expect(sqlId).not.toBe(sftpId);
  await page.reload();
  await openSection(page, 'Signals and connections');
  await card.getByRole('tab', { name:'Connections', exact:true }).click();
  await expect(card.locator('.connection-settings-table').nth(1)).toContainText('HTTP SQL');
  await expect(card.locator('.connection-settings-table').nth(2)).toContainText('HTTP SFTP');
});

test('Connection settings save credentials protected and never return them to the page', async ({ page }) => {
  test.skip(process.platform !== 'win32', 'Credential storage uses Windows DPAPI.');
  let originalConfiguration;
  try { originalConfiguration = await readFile(configurationFile); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  await page.goto(`${url}/#/admin`);
  await openSection(page, 'Signals and connections');
  const card=page.locator('.admin-section').first();
  await card.getByRole('tab',{name:'Connections',exact:true}).click();
  await card.getByRole('button',{name:'+ Add connection'}).click();
  let dialog=page.getByRole('dialog',{name:'Add SQL Server connection'});
  await dialog.getByLabel('Name').fill('BAAN_ERP');
  await dialog.getByLabel('Server').fill('erpdb01');
  await dialog.getByLabel('Database').fill('baan_prd');
  await dialog.getByLabel('Authentication').selectOption('SQL account');
  await dialog.getByLabel('SQL login user').fill('baan_reader');
  await dialog.getByLabel('Password').fill('sql-secret');
  await dialog.getByRole('button',{name:'Apply',exact:true}).click();
  await expect(card.locator('.connection-settings-table').nth(1)).toContainText('BAAN_ERP');
  await card.getByRole('button',{name:'+ Add SFTP server'}).click();
  dialog=page.getByRole('dialog',{name:'Add SFTP server'});
  await dialog.getByLabel('Name').fill('CUST_B_SFTP');
  await dialog.getByLabel('Host').fill('sftp.customer-b.net');
  await dialog.getByLabel('Port').fill('2222');
  await dialog.getByLabel('User').fill('jb_plant');
  await dialog.getByLabel('Password / key passphrase').fill('sftp-secret');
  await dialog.getByRole('button',{name:'Apply',exact:true}).click();
  await expect(card.locator('.connection-settings-table').nth(2)).toContainText('CUST_B_SFTP');
  await page.getByRole('button',{name:'Save configuration',exact:true}).click();
  await expect(page.getByText('Configuration saved',{exact:true})).toBeVisible();
  const saved=JSON.parse(await readFile(configurationFile,'utf8'));
  expect(JSON.stringify(saved)).not.toContain('sql-secret');
  expect(JSON.stringify(saved)).not.toContain('sftp-secret');
  expect(saved.sqlConnections[0]._secret).toBeTruthy();
  expect(saved.sftpServers[0]._secret).toBeTruthy();
  await page.reload();
  await openSection(page, 'Signals and connections');
  const reloadedCard=page.locator('.admin-section').first();
  await reloadedCard.getByRole('tab',{name:'Connections',exact:true}).click();
  await reloadedCard.locator('.connection-settings-table').nth(1).getByRole('button',{name:'Edit'}).first().click();
  dialog=page.getByRole('dialog',{name:'Edit SQL Server connection'});
  await expect(dialog.getByLabel('Password')).toHaveValue('');
  await expect(dialog.getByLabel('Password')).toHaveAttribute('placeholder','Saved in server secret store');
  if (originalConfiguration) await writeFile(configurationFile, originalConfiguration);
  else await rm(configurationFile, { force: true });
});

test('Admin exports current settings and stages validated imports until Save configuration', async ({ page }) => {
  let original;
  try { original = await readFile(configurationFile); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const config = {
    connection:{ server:'ORIGINAL', database:'DB', timeout:30 }, paths:[{ name:'Archive', value:'\\\\server\\archive', monitoring:true, signalType:'SFCCOM', threshold:30 }], flowChecks:[], fileSignals:[], sqlSignals:[], sqlConnections:[], sftpServers:[]
  };
  await writeFile(configurationFile, JSON.stringify(config));
  try {
    await page.goto(`${url}/#/admin`);
    await openSection(page, 'Network file paths');
    await page.getByLabel('Threshold 1', { exact:true }).fill('45');
    await openSection(page, 'Export and import');
    const downloading = page.waitForEvent('download');
    await page.getByRole('button', { name:'Export settings', exact:true }).click();
    const download = await downloading;
    expect(download.suggestedFilename()).toBe('signal-central-configuration.json');
    const content = await readFile(await download.path());
    const backup = JSON.parse(content.toString());
    expect(backup.configuration.paths[0].threshold).toBe(45);
    expect(JSON.parse(await readFile(configurationFile, 'utf8')).paths[0].threshold).toBe(30);
    await openSection(page, 'Network file paths');
    await page.getByLabel('Threshold 1', { exact:true }).fill('60');
    page.once('dialog', dialog => dialog.accept());
    await page.getByLabel('Import settings file').setInputFiles({ name:'backup.json', mimeType:'application/json', buffer:content });
    await expect(page.getByRole('status')).toContainText('Settings imported.');
    await expect(page.getByLabel('Threshold 1', { exact:true })).toHaveValue('45');
    expect(JSON.parse(await readFile(configurationFile, 'utf8')).paths[0].threshold).toBe(30);
    await page.getByRole('button', { name:'Discard', exact:true }).click();
    await expect(page.getByLabel('Threshold 1', { exact:true })).toHaveValue('30');
    page.once('dialog', dialog => dialog.accept());
    await page.getByLabel('Import settings file').setInputFiles({ name:'broken.json', mimeType:'application/json', buffer:Buffer.from('not json') });
    await expect(page.getByRole('alert')).toContainText('Unable to read configuration JSON');
    await expect(page.getByLabel('Threshold 1', { exact:true })).toHaveValue('30');
    page.once('dialog', dialog => dialog.accept());
    await page.getByLabel('Import settings file').setInputFiles({ name:'backup.json', mimeType:'application/json', buffer:content });
    await expect(page.getByLabel('Threshold 1', { exact:true })).toHaveValue('45');
    await page.getByRole('button', { name:'Save configuration', exact:true }).click();
    await expect(page.getByText('Configuration saved', { exact:true })).toBeVisible();
    await page.reload();
    await openSection(page, 'Network file paths');
    await expect(page.getByLabel('Threshold 1', { exact:true })).toHaveValue('45');
  } finally {
    if (original) await writeFile(configurationFile, original);
    else await rm(configurationFile, { force:true });
  }
});

test('Admin save restores all settings on reload, reopen, and API restart', async ({ page }) => {
  const configuration = {
    fileSignals: [],
    sqlSignals: [],
    sqlConnections: [{ id: 'flow', name: 'FLOW', server: 'SQL-FLOW', database: 'FlowDB', authentication: 'Windows (service account)', username: '', timeout: 15 }],
    sftpServers: [],
    flowTypes: defaultFlowTypes(),
    flowChecks: [{ flowTypeId: defaultFlowTypeId, name: 'SFCCOM flow', connectionId: 'flow', query: 'SELECT N\'ä¸–ç•Œ\' AS message;\nSELECT 1;', enabled: false, checkFileExists: true, filePath: '\\\\signal-test\\flow' }],
    connection: { timeout: 15 },
    paths: [{ name: 'Browser archive', value: '\\\\signal-test\\archive', monitoring: false, signalType: 'PackMan', threshold: 25 }]
  };
  await writeFile(configurationFile, JSON.stringify({ ...configuration, flowChecks: [], paths: [] }));
  await page.goto(`${url}/#/admin`);
  await openSection(page, 'Network file paths');
  await page.getByRole('button', { name: '+ Add path', exact: true }).click();
  await page.getByPlaceholder('Enter display name').fill(configuration.paths[0].name);
  await page.locator('.path-row input').nth(1).fill(configuration.paths[0].value);
  await page.getByRole('checkbox', { name: 'Monitoring 1', exact: true }).uncheck();
  await page.getByLabel('SignalType 1', { exact: true }).fill('PackMan');
  await expect(page.getByLabel('Threshold 1', { exact: true })).toHaveValue('100');
  await page.getByLabel('Threshold 1', { exact: true }).fill('25');
  await openSection(page, 'Flow checks');
  await page.getByRole('button', { name: '+ Add flow check', exact: true }).click();
  const enabled=page.getByRole('checkbox',{name:'Enable flow check 1'});
  await expect(enabled).toBeChecked();
  await enabled.uncheck();
  for(const [label,field] of [['Flow Checking Name','name'],['SQL Query','query']]){
    await page.getByLabel(`${label} 1`,{exact:true}).fill(configuration.flowChecks[0][field]);
  }
  await page.getByLabel('SQL Server connection 1', { exact: true }).selectOption({ label: 'FLOW' });
  const fileCheck = page.getByRole('checkbox', { name: 'check file exists in path', exact: true });
  const filePath = page.getByLabel('File network path 1', { exact: true });
  await expect(fileCheck).not.toBeChecked();
  await expect(filePath).toHaveCount(0);
  await fileCheck.check();
  await filePath.fill(configuration.flowChecks[0].filePath);
  await fileCheck.uncheck();
  await expect(filePath).toHaveCount(0);
  await fileCheck.check();
  await expect(filePath).toHaveValue(configuration.flowChecks[0].filePath);

  const saved = page.waitForResponse(response =>
    response.url().endsWith('/api/admin/configuration') &&
    response.request().method() === 'POST');
  await page.getByRole('button', { name: 'Save configuration', exact: true }).click();
  expect((await saved).status()).toBe(200);
  await expect(page.getByText('Configuration saved', { exact: true })).toBeVisible();
  const stored = JSON.parse(await readFile(configurationFile, 'utf8'));
  expect(stored.paths).toEqual(configuration.paths);
  expect(stored.flowChecks).toMatchObject(configuration.flowChecks);
  expect(stored.flowTypes).toEqual(configuration.flowTypes);

  await page.reload();
  await openSection(page, 'Network file paths');
  await expect(page.getByPlaceholder('Enter display name')).toHaveValue(configuration.paths[0].name);
  await expect(page.locator('.path-row input').nth(1)).toHaveValue(configuration.paths[0].value);
  await expect(page.getByRole('checkbox', { name: 'Monitoring 1', exact: true })).not.toBeChecked();
  await expect(page.getByLabel('SignalType 1', { exact: true })).toHaveValue('PackMan');
  await expect(page.getByLabel('Threshold 1', { exact: true })).toHaveValue('25');
  await openSection(page, 'Flow checks');
  await expect(page.getByLabel('SQL Query 1', { exact: true })).toHaveValue(configuration.flowChecks[0].query);
  await expect(page.getByRole('checkbox',{name:'Enable flow check 1'})).not.toBeChecked();

  const port = api.address().port;
  await new Promise(resolve => api.close(resolve));
  api = createApp({ configurationFile }).listen(port, '127.0.0.1');
  await once(api, 'listening');
  await page.goto(url);
  await page.getByRole('button', { name: 'Admin', exact: true }).click();
  // Administration opens in the same tab.
  await expect(page).toHaveURL(/#\/admin$/);
  await openSection(page, 'Network file paths');
  await expect(page.getByPlaceholder('Enter display name')).toHaveValue(configuration.paths[0].name);
  await expect(page.getByRole('checkbox', { name: 'Monitoring 1', exact: true })).not.toBeChecked();
  await expect(page.getByLabel('SignalType 1', { exact: true })).toHaveValue('PackMan');
  await expect(page.getByLabel('Threshold 1', { exact: true })).toHaveValue('25');
  await openSection(page, 'Flow checks');
  await expect(page.getByLabel('Flow Checking Name 1', { exact: true })).toHaveValue('SFCCOM flow');
  await expect(page.getByLabel('SQL Query 1', { exact: true })).toHaveValue(configuration.flowChecks[0].query);
  await expect(page.getByRole('checkbox',{name:'Enable flow check 1'})).not.toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'check file exists in path', exact: true })).toBeChecked();
  await expect(page.getByLabel('File network path 1', { exact: true })).toHaveValue(configuration.flowChecks[0].filePath);
});

test('Admin remains hidden if the access API explicitly denies access', async ({ page }) => {
  await page.route('**/api/access', route => route.fulfill({ json: { canAdmin: false } }));
  await page.goto(url);
  await expect(page.locator('.signals-monitoring h1')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Admin', exact: true })).toHaveCount(0);
  await page.goto(`${url}/#/folder-monitoring`);
  await expect(page.getByRole('heading', { name: 'Folder monitoring', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Admin', exact: true })).toHaveCount(0);
  await page.goto(`${url}/#/admin`);
  await expect(page.getByRole('alert')).toHaveText('You are not authorized to access the administration page.');
  await expect(page.getByRole('button', { name: 'Save configuration' })).toHaveCount(0);
});

test('Admin sidebar shows the API process account instead of a placeholder', async ({ page }) => {
  await page.goto(`${url}/#/admin`);
  const profile = page.locator('.admin-profile');
  await expect(profile.locator('strong')).toHaveText(userInfo().username);
  await expect(profile).toContainText('API process account');
  await expect(profile).not.toContainText('John Doe');
  await expect(profile).not.toContainText('Administrator');
});

test('Admin sidebar reports an unavailable API process account', async ({ page }) => {
  await page.route('**/api/admin/runtime-user', route => route.fulfill({ status: 500, json: { message: 'User lookup failed.' } }));
  await page.goto(`${url}/#/admin`);
  await expect(page.locator('.admin-profile strong')).toHaveText('User unavailable');
  await expect(page.locator('.admin-profile [role="alert"]')).toHaveText('User lookup failed.');
});

test('Admin is available on workspace pages with temporary open access', async ({ page }) => {
  for (const hash of ['#/', '#/flow-checking', '#/folder-monitoring']) {
    await page.goto(`${url}/${hash}`);
    await expect(page.getByRole('button', { name: 'Admin', exact: true })).toBeVisible();
  }
  await page.goto(`${url}/#/admin`);
  await expect(page.getByRole('heading', { name: 'Administration' })).toBeVisible();
  await expect(page.locator('.admin-nav button')).toHaveCount(10);
});

test('Flow types group Admin checks and select workspace execution', async ({ page }) => {
  let original;
  try { original=await readFile(configurationFile); }
  catch(error){if(error.code!=='ENOENT')throw error}
  await writeFile(configurationFile,JSON.stringify({
    connection:{server:'SQL',database:'DB',timeout:30},paths:[],
    sqlConnections:[{id:'flow',name:'FLOW',server:'SQL',database:'DB',authentication:'Windows (service account)',username:'',timeout:30}],flowChecks:[
      {name:'Legacy check',connectionId:'flow',query:'SELECT 1',enabled:true,checkFileExists:false,filePath:''}
    ]
  }));
  try{
    await page.goto(`${url}/#/admin`);
    await openSection(page, 'Flow checks');
    const types=page.locator('.flow-type');
    const picker=page.getByLabel('Flow type to edit',{exact:true});
    await expect(types).toHaveCount(1);
    await expect(page.getByLabel('Flow type 1',{exact:true})).toHaveValue('unit flow type');
    await expect(types).toContainText('Flow check 1');
    await page.getByRole('button',{name:'+ Add flow type',exact:true}).click();
    await page.getByLabel('Flow type 2',{exact:true}).fill('Package flow');
    await page.getByLabel('Flow type description 2',{exact:true}).fill('Package checks');
    await page.getByRole('button',{name:'+ Add flow check',exact:true}).click();
    await page.getByLabel('Flow Checking Name 2',{exact:true}).fill('Package check');
    await page.getByLabel('SQL Server connection 2',{exact:true}).selectOption({label:'FLOW'});
    await page.getByLabel('SQL Query 2',{exact:true}).fill('SELECT 2');
    await picker.selectOption({label:'unit flow type'});
    await expect(page.getByLabel('Flow Checking Name 1',{exact:true})).toHaveValue('Legacy check');
    await expect(page.getByLabel('SQL Query 2',{exact:true})).toHaveCount(0);
    await picker.selectOption({label:'Package flow'});
    await expect(page.getByLabel('SQL Query 2',{exact:true})).toHaveValue('SELECT 2');
    await page.getByRole('button',{name:'+ Add flow check',exact:true}).click();
    await expect(page.getByLabel('SQL Query 3',{exact:true})).toBeVisible();
    await expect(page.locator('.flow-list-row')).toHaveCount(2);
    await page.getByRole('button',{name:'Remove flow check 3',exact:true}).click();
    await expect(page.getByLabel('SQL Query 2',{exact:true})).toHaveValue('SELECT 2');
    await page.getByRole('button',{name:'Save configuration',exact:true}).click();
    await expect(page.getByText('Configuration saved',{exact:true})).toBeVisible();
    await page.reload();
    await openSection(page, 'Flow checks');
    await picker.selectOption({label:'Package flow'});
    await expect(page.getByLabel('Flow Checking Name 2',{exact:true})).toHaveValue('Package check');
    const saved=JSON.parse(await readFile(configurationFile,'utf8'));
    let selected;
    await page.route('**/api/flow-checking',route=>{
      selected=route.request().postDataJSON().flowTypeId;
      return route.fulfill({json:{serialNumber:'SN',results:[]}});
    });
    await page.goto(`${url}/#/flow-checking`);
    await page.getByLabel('Flow type',{exact:true}).selectOption({label:'Package flow'});
    await expect(page.getByText('Package checks',{exact:true})).toBeVisible();
    await page.getByLabel('Serial Number',{exact:true}).fill('SN');
    await page.getByRole('button',{name:'Search',exact:true}).click();
    await expect.poll(()=>selected).toBe(saved.flowTypes[1].id);
    await expect(page.getByText('Results for SN',{exact:true})).toBeVisible();
    await page.getByLabel('Flow type',{exact:true}).selectOption({label:'unit flow type'});
    await expect(page.getByText('Results for SN',{exact:true})).toHaveCount(0);
  }finally{
    if(original)await writeFile(configurationFile,original);
    else await rm(configurationFile,{force:true});
  }
});

test('Flow Checking adds removes and cancels unsaved entries', async ({ page }) => {
  await page.goto(`${url}/#/admin`);
  await openSection(page, 'Flow checks');
  await expect(page.getByRole('button', { name: '+ Add flow check', exact: true })).toBeEnabled();
  const original = await page.locator('.flow-list-row').count();
  await page.getByRole('button', { name: '+ Add flow check', exact: true }).click();
  await expect(page.locator('.flow-list-row')).toHaveCount(original+1);
  await page.getByLabel(`Flow Checking Name ${original+1}`, { exact: true }).fill('Unsaved');
  await page.getByRole('button', { name: `Remove flow check ${original+1}`, exact: true }).click();
  await expect(page.locator('.flow-list-row')).toHaveCount(original);
  await page.getByRole('button', { name: '+ Add flow check', exact: true }).click();
  await page.getByRole('button', { name:'Discard', exact:true }).click();
  await expect(page.locator('.flow-list-row')).toHaveCount(original);
});

test('Admin configuration fills the available workspace at wide viewports', async ({page}) => {
  for (const width of [1440, 1920]) {
    await page.setViewportSize({ width, height:900 });
    await page.goto(`${url}/#/admin`);
    const main = await page.locator('.main').boundingBox();
    const panel = await page.locator('.admin-page').boundingBox();
    expect(panel.x - main.x).toBeLessThanOrEqual(40);
    expect(main.x + main.width - panel.x - panel.width).toBeLessThanOrEqual(40);
    expect(panel.width).toBeGreaterThan(main.width - 81);
  }
});

test('Admin shows one section at a time and keeps edits when switching',async({page})=>{
  await page.goto(`${url}/#/admin`);
  await expect(page.locator('.admin-section:visible')).toHaveCount(1);
  await expect(page.locator('.save-bar')).toHaveCount(0);
  await openSection(page,'Network file paths');
  const rows=page.locator('.path-row');
  const before=await rows.count();
  await page.getByRole('button',{name:'+ Add path',exact:true}).click();
  await page.getByLabel(`Display name ${before+1}`,{exact:true}).fill('Kept');
  for(const label of ['Flow checks','Who can open Admin','Application update','Files','Export and import','Signals and connections'])await openSection(page,label);
  await openSection(page,'Network file paths');
  await expect(page.getByLabel(`Display name ${before+1}`,{exact:true})).toHaveValue('Kept');
  await expect(page.locator('.save-bar')).toContainText('1 unsaved change');
  await expect(page.locator('.save-bar')).toContainText('Added network path Kept');
  await page.getByRole('button',{name:'Discard',exact:true}).click();
  await expect(rows).toHaveCount(before);
  await expect(page.locator('.save-bar')).toHaveCount(0);
});

test('Configuration settings history groups saves, shows details and filters all changes', async ({ page }) => {
  let original;
  try { original = await readFile(configurationFile); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const historyFile = join(directory, 'configuration-history.json');
  await rm(historyFile, { force:true });
  try {
    await writeFile(configurationFile, JSON.stringify({ connection:{timeout:30}, paths:[], flowChecks:[], portalAdmins:['DOMAIN\\Alice'] }));
    await page.setExtraHTTPHeaders({ 'X-IIS-User':'DOMAIN\\Alice' });
    const save = async (timeout, paths) => {
      const response = await page.request.post(`${url}/api/admin/configuration`, {
        headers:{'X-IIS-User':'DOMAIN\\Alice'},
        data:{connection:{timeout}, paths, flowChecks:[], portalAdmins:['DOMAIN\\Alice']}
      });
      expect(response.status()).toBe(200);
      expect((await response.json()).historyWarning).toBeUndefined();
    };
    await save(45, [{name:'Archive',value:'\\\\server\\archive'}]);
    await page.goto(`${url}/#/admin`);
    await openSection(page, 'Configuration settings history');
    const section = page.locator('.admin-section:visible');
    const rows = section.locator('.configuration-history-table tbody tr');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('DOMAIN\\Alice');
    await expect(rows.first()).toContainText('changes');
    await expect(rows.first()).not.toContainText('connection.timeout');
    await rows.first().locator('td').first().click();
    const dialog = page.getByRole('dialog', {name:'Configuration change details'});
    const firstChange = dialog.locator('tbody tr').filter({hasText:'connection.timeout'});
    await expect(firstChange.locator('td').nth(1)).toHaveText('30');
    await expect(firstChange.locator('td').nth(2)).toHaveText('45');
    await expect(dialog).toContainText('Archive');
    await dialog.getByRole('button',{name:'Close',exact:true}).click();
    const nav = await page.locator('.admin-nav button').allTextContents();
    expect(nav.indexOf('Configuration settings history')).toBe(nav.indexOf('Export and import') + 1);
    const search = section.getByRole('searchbox',{name:'Search configuration history'});
    await search.fill('aLiCe');
    await save(60, []);
    await section.getByRole('button', {name:'Refresh', exact:true}).click();
    await expect(search).toHaveValue('aLiCe');
    await expect(rows).toHaveCount(2);
    await rows.first().getByRole('button',{name:'View details'}).click();
    const latestChange = dialog.locator('tbody tr').filter({hasText:'connection.timeout'});
    await expect(latestChange.locator('td').nth(1)).toHaveText('45');
    await expect(latestChange.locator('td').nth(2)).toHaveText('60');
    await dialog.getByRole('button',{name:'Close',exact:true}).click();
    await search.fill('60');
    await expect(rows).toHaveCount(1);
    await rows.first().getByRole('button',{name:'View details'}).focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await search.fill('archive');
    await expect(rows).toHaveCount(2);
    await search.fill('no-such-setting');
    await expect(rows).toHaveCount(0);
    await expect(section.getByRole('status')).toContainText('No configuration history match');
    await search.clear();
    await expect(rows).toHaveCount(2);
  } finally {
    if (original) await writeFile(configurationFile, original);
    else await rm(configurationFile, { force:true });
  }
});

test('Admin Cache usage shows real request counts and turns on content saving', async ({ page }) => {
  let original;
  try { original = await readFile(configurationFile); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const watched = join(directory, 'cache-usage-signal');
  await mkdir(watched, { recursive:true });
  try {
    await writeFile(configurationFile, JSON.stringify({ connection:{timeout:30}, paths:[], flowChecks:[], fileSignals:[
      { ...newFileSignal(), code:'CACHED', pattern:'*.txt', autoRefresh:5, paths:[{ role:'WIP / Active', path:watched, subfolders:false }] }
    ] }));
    const check = async () => expect((await page.request.get(`${url}/api/monitoring/CACHED?hours=24`)).status()).toBe(200);
    await check();
    await check();
    await page.goto(`${url}/#/admin`);
    await openSection(page, 'Cache usage');
    const section = page.locator('.admin-section:visible');
    await expect(section.getByRole('columnheader', { name:'Total API requests', exact:true })).toBeVisible();
    await expect(section.getByRole('columnheader', { name:'Current cache API requests', exact:true })).toBeVisible();
    const row = section.locator('.cache-usage-table tbody tr').filter({ hasText:'CACHED' });
    await expect(row.locator('td')).toContainText(['CACHEDFile, last 24 hours', '2', '1', '0', '1', '0', '2', 'Until', '—']);
    await row.getByRole('button', { name:'Request charts for CACHED, File, last 24 hours' }).click();
    const charts = page.getByRole('dialog');
    await expect(charts.locator('.cache-metrics > div').first()).toContainText('Current cache API requests2');
    await expect(charts.locator('.cache-metrics > div').nth(1)).toContainText('Total API requests2');
    await expect(charts.getByRole('region', { name:'Cache entry details' })).toContainText('Active');
    await expect(charts.getByRole('img', { name:'Requests over time' })).toBeVisible();
    await expect(charts.locator('.cache-line circle title').last()).toContainText('2 API requests');
    await expect(charts.locator('.cache-bars').first().locator('li')).toHaveCount(24);
    await page.screenshot({ path:'test-results/cache-usage-charts.png' });
    await page.evaluate(()=>document.documentElement.dataset.theme='dark');
    await page.screenshot({ path:'test-results/cache-usage-charts-dark.png' });
    await charts.locator('.cache-bars').last().scrollIntoViewIfNeeded();
    await page.screenshot({ path:'test-results/cache-usage-charts-breakdown.png' });
    await page.setViewportSize({ width:600, height:800 });
    expect(await charts.evaluate(element=>element.scrollWidth<=element.clientWidth)).toBe(true);
    await page.screenshot({ path:'test-results/cache-usage-charts-mobile.png' });
    await page.setViewportSize({ width:1280, height:720 });
    await page.evaluate(()=>document.documentElement.dataset.theme='light');
    await charts.getByRole('button', { name:'Close' }).click();
    await expect(charts).toHaveCount(0);
    const save = section.getByLabel('Save cache contents to the data folder');
    await expect(save).not.toBeChecked();
    await save.click();
    await expect(save).toBeChecked();
    expect((await page.request.get(`${url}/api/monitoring/CACHED?hours=24&refresh=1`)).status()).toBe(200);
    await expect.poll(async () => {
      await section.getByRole('button', { name:'Refresh', exact:true }).click();
      return row.locator('td').last().textContent();
    }).toContain('cache-content/file-CACHED-');
    await page.screenshot({ path:'test-results/cache-usage.png', fullPage:true });
    await save.click();
    await expect(save).not.toBeChecked();
  } finally {
    if (original) await writeFile(configurationFile, original);
    else await rm(configurationFile, { force:true });
  }
});

test('Configuration history opens on the newest page and searches paged details', async ({ page }) => {
  const entries = Array.from({length:12}, (_,index) => ({
    when:new Date(Date.UTC(2026,0,12-index)).toISOString(), user:'DOMAIN\\Alice', source:`Save ${12-index}`,
    changes:[{setting:`setting-${12-index}`,before:'old',after:'new'}]
  }));
  await page.route('**/api/admin/configuration-history', route => route.fulfill({json:{entries}}));
  await page.goto(`${url}/#/admin`);
  await openSection(page, 'Configuration settings history');
  const section = page.locator('.admin-section:visible');
  const rows = section.locator('.configuration-history-table tbody tr');
  await expect(rows).toHaveCount(10);
  await expect(rows.first()).toContainText('Save 12');
  await section.getByRole('button',{name:'Next',exact:true}).click();
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('Save 2');
  await section.getByRole('searchbox',{name:'Search configuration history'}).fill('setting-3');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Save 3');
});

test('File editor shows a warning when configuration history could not be recorded', async ({ page }) => {
  const file = join(directory, 'web.config');
  await writeFile(file, '<configuration/>');
  try {
    await page.route('**/api/admin/files/content', route => route.request().method() === 'PUT'
      ? route.fulfill({ json:{saved:true,modified:new Date().toISOString(),historyWarning:'The change was saved, but configuration history could not be recorded.'} })
      : route.continue());
    await page.goto(`${url}/#/admin`);
    await openSection(page, 'Files');
    await page.getByRole('button', {name:'Edit web.config',exact:true}).click();
    await page.getByLabel('Content of web.config').fill('<configuration><changed/></configuration>');
    await page.locator('.file-editor').getByRole('button', {name:'Save',exact:true}).click();
    await expect(page.locator('.file-browser [role="status"]')).toContainText('configuration history could not be recorded');
  } finally {
    await rm(file, {force:true});
  }
});

test('Connected user lists active identities from multiple browsers and reports refresh errors', async ({ browser, page }) => {
  let original;
  try { original = await readFile(configurationFile); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  await writeFile(configurationFile, JSON.stringify({ connection:{timeout:30}, paths:[], flowChecks:[], portalAdmins:['DOMAIN\\Alice'] }));
  const contexts = await Promise.all(['domain\\alice', 'DOMAIN\\Bob', ''].map(identity =>
    browser.newContext(identity ? { extraHTTPHeaders:{ 'X-IIS-User':identity } } : {})));
  try {
    await page.setExtraHTTPHeaders({ 'X-IIS-User':'DOMAIN\\Alice' });
    const adminPresence = page.waitForResponse(response => response.url().endsWith('/api/presence') && response.status() === 204);
    await page.goto(`${url}/#/admin`);
    await adminPresence;
    for (const context of contexts) {
      const visitor = await context.newPage();
      const presence = visitor.waitForResponse(response => response.url().endsWith('/api/presence') && response.status() === 204);
      await visitor.goto(`${url}/#/settings`);
      await presence;
    }
    await openSection(page, 'Connected user');
    const section = page.locator('.admin-section:visible');
    await expect(section.locator('tbody tr')).toHaveCount(3);
    await expect(section.locator('tbody tr')).toContainText(['domain\\alice', 'DOMAIN\\Bob', 'Identity unavailable']);
    const nav = page.locator('.admin-nav button');
    expect(await nav.allTextContents()).toEqual(expect.arrayContaining(['Export and import', 'Connected user']));
    expect((await nav.allTextContents()).indexOf('Connected user')).toBe((await nav.allTextContents()).indexOf('Configuration settings history') + 1);
    const denied = await contexts[1].request.get(`${url}/api/admin/connected-users`);
    expect(denied.status()).toBe(403);
    await page.route('**/api/admin/connected-users', route => route.fulfill({ status:503, json:{message:'Unable to load connected users.'} }));
    await section.getByRole('button', { name:'Refresh', exact:true }).click();
    await expect(section.getByRole('alert')).toHaveText('Unable to load connected users.');
    await expect(section.locator('tbody tr')).toHaveCount(0);
  } finally {
    await Promise.all(contexts.map(context => context.close()));
    if (original) await writeFile(configurationFile, original);
    else await rm(configurationFile, { force:true });
  }
});

test('A failed presence heartbeat is visible and clears after reconnecting', async ({ page }) => {
  let failing = true;
  await page.route('**/api/presence', route => failing
    ? route.fulfill({ status:503, json:{message:'Unavailable'} })
    : route.continue());
  await page.goto(`${url}/#/settings`);
  await expect(page.getByRole('alert')).toContainText('Connected user tracking unavailable');
  failing = false;
  const heartbeat = page.waitForResponse(response => response.url().endsWith('/api/presence') && response.status() === 204);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await heartbeat;
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('Leaving Admin with unsaved changes asks first and can save on the way out',async({page})=>{
  let original;
  try{original=await readFile(configurationFile)}catch(error){if(error.code!=='ENOENT')throw error}
  const signal={...newSqlSignal(),code:'GUARD',connectionId:'c',query:'SELECT 1'};
  await writeFile(configurationFile,JSON.stringify({connection:{timeout:30},paths:[],flowChecks:[],sqlSignals:[signal],
    sqlConnections:[{id:'c',name:'C',server:'s',database:'d',authentication:'Windows (service account)',username:'',timeout:30}]}));
  try{
    await page.goto(`${url}/#/monitoring`);
    await expect(page.locator('.monitoring-tile')).toHaveCount(1);
    await page.getByRole('button',{name:'Admin',exact:true}).click();
    await expect(page.locator('.live-status')).toBeVisible();
    const toggle=page.getByRole('checkbox',{name:'Enable GUARD'});
    const monitoring=page.locator('.sidebar').getByRole('button',{name:'Monitoring',exact:true});
    const ask=page.getByRole('dialog',{name:'Save your changes first?'});
    await toggle.uncheck();
    await monitoring.click();
    await expect(ask).toContainText('Disabled GUARD');
    await ask.getByRole('button',{name:'Keep editing'}).click();
    await expect(page).toHaveURL(/#\/admin$/);
    await expect(toggle).not.toBeChecked();
    await monitoring.click();
    await ask.getByRole('button',{name:'Discard'}).click();
    await expect(page).toHaveURL(/#\/monitoring$/);
    expect(JSON.parse(await readFile(configurationFile,'utf8')).sqlSignals[0].enabled).toBe(true);
    await page.getByRole('button',{name:'Admin',exact:true}).click();
    await toggle.uncheck();
    await monitoring.click();
    await ask.getByRole('button',{name:'Save configuration'}).click();
    await expect(page).toHaveURL(/#\/monitoring$/);
    expect(JSON.parse(await readFile(configurationFile,'utf8')).sqlSignals[0].enabled).toBe(false);
    // Monitoring picks up the saved configuration without a reload.
    await expect(page.locator('.monitoring-tile')).toHaveCount(0);
  }finally{
    if(original)await writeFile(configurationFile,original);else await rm(configurationFile,{force:true});
  }
});

test('A configuration that failed to load cannot be overwritten',async({page})=>{
  await page.route('**/api/admin/configuration',route=>route.fulfill({status:500,json:{message:'Unable to load saved configuration.'}}));
  await page.goto(`${url}/#/admin`);
  await expect(page.getByRole('alert')).toHaveText('Unable to load saved configuration.');
  await openSection(page,'Network file paths');
  await page.getByRole('button',{name:'+ Add path',exact:true}).click();
  await expect(page.getByRole('button',{name:'Save configuration'})).toHaveCount(0);
});

test('Flow checks drag to reorder and persist their enable settings',async({page})=>{
  const flowChecks=['First','Second','Third'].map(name=>({name,server:'SQL-TEST',database:'FlowDB',query:'SELECT 1 WHERE @sn IS NOT NULL',enabled:name!=='Second'}));
  const configuration={connection:{server:'SQL-TEST',database:'TestDB',timeout:30},paths:[],flowChecks};
  const saved=await page.request.post(`${url}/api/admin/configuration`,{data:configuration});
  expect(saved.status()).toBe(200);
  await page.goto(`${url}/#/admin`);
  await openSection(page, 'Flow checks');
  const names=page.locator('.flow-list-name');
  const items=page.locator('.flow-list-item');
  await expect(names).toHaveText(['First','Second','Third']);
  await expect(page.getByRole('button',{name:'Reorder flow check 1',exact:true})).toBeEnabled();
  await page.getByRole('button',{name:'Reorder flow check 1',exact:true}).dragTo(page.getByRole('button',{name:'Reorder flow check 3',exact:true}));
  await expect(names).toHaveText(['Second','Third','First']);
  // The editor stays on the check that moved.
  await expect(page.getByLabel('Flow Checking Name 3',{exact:true})).toHaveValue('First');
  await items.nth(0).click();
  await expect(page.getByRole('checkbox',{name:'Enable flow check 1'})).not.toBeChecked();
  await items.nth(1).click();
  await expect(page.getByRole('checkbox',{name:'Enable flow check 2'})).toBeChecked();
  await page.getByRole('button',{name:'Save configuration',exact:true}).click();
  await expect(page.getByText('Configuration saved',{exact:true})).toBeVisible();
  expect(JSON.parse(await readFile(configurationFile,'utf8')).flowChecks.map(check=>check.name)).toEqual(['Second','Third','First']);
  await page.reload();
  await openSection(page, 'Flow checks');
  await expect(page.getByLabel('Flow Checking Name 1',{exact:true})).toHaveValue('Second');
  await expect(page.getByRole('checkbox',{name:'Enable flow check 1'})).not.toBeChecked();
  await page.getByRole('checkbox',{name:'Enable flow check 1'}).check();
  await page.getByRole('button',{name:'Reorder flow check 2',exact:true}).press('ArrowUp');
  await expect(names).toHaveText(['Third','Second','First']);
  await page.getByRole('button', { name:'Discard', exact:true }).click();
  await expect(names).toHaveText(['Second','Third','First']);
  await page.getByLabel('Search flow checks').fill('thi');
  await expect(names).toHaveText(['Third']);
  await page.getByLabel('Search flow checks').fill('');
  await items.nth(0).click();
  await expect(page.getByRole('checkbox',{name:'Enable flow check 1'})).not.toBeChecked();
});

test('Flow checks run the edited query in a popup and block physical table writes',async({page})=>{
  const connection={id:'erp',name:'ERP database',server:'SQL-TEST',database:'FlowDB',timeout:30,authentication:'Windows (service account)',username:''};
  const saved=await page.request.post(`${url}/api/admin/configuration`,{data:{connection:{timeout:30},paths:[],sqlConnections:[connection],sqlSignals:[],flowChecks:[{name:'Unit',connectionId:'erp',query:'SELECT @sn AS Serial'}]}});
  expect(saved.status()).toBe(200);
  let sent;
  await page.route('**/api/admin/run-flow-query',route=>{
    sent=route.request().postDataJSON();
    return route.fulfill({json:{success:true,checkedAt:new Date().toISOString(),resultSets:[{columns:['Serial'],rows:[['SN-42']]}]}});
  });
  await page.goto(`${url}/#/admin`);
  await openSection(page, 'Flow checks');
  const run=page.getByRole('button',{name:'Run Query for flow check 1'});
  const dialog=page.getByRole('dialog');
  await run.click();
  await dialog.getByLabel('Serial Number (@sn)').fill('SN-42');
  await dialog.getByLabel('Serial Number (@sn)').press('Enter');
  await expect(dialog.getByRole('cell',{name:'SN-42'})).toBeVisible();
  expect(sent).toMatchObject({query:'SELECT @sn AS Serial',serialNumber:'SN-42',connection:{id:'erp'}});
  await dialog.getByRole('button',{name:'Close'}).click();

  await page.getByLabel('SQL Query 1',{exact:true}).fill('DELETE FROM dbo.Orders');
  await run.click();
  await expect(dialog.getByRole('alert')).toContainText('must not change physical tables');
  await expect(dialog.getByRole('button',{name:'Run',exact:true})).toBeDisabled();
  await dialog.getByRole('button',{name:'Close'}).click();
  await page.getByRole('button',{name:'Save configuration',exact:true}).click();
  await expect(page.getByText(/Flow check "Unit".*must not change physical tables/).first()).toBeVisible();
});

test('Flow Checking explains when all checks are disabled',async({page})=>{
  await page.route('**/api/flow-checking',route=>route.fulfill({json:{serialNumber:'SN',results:[]}}));
  await page.goto(`${url}/#/flow-checking`);
  await page.getByLabel('Serial Number',{exact:true}).fill('SN');
  await page.getByRole('button',{name:'Search',exact:true}).click();
  await expect(page.getByText('No enabled flow checks. Add or enable entries in Admin.')).toBeVisible();
  await expect(page.locator('.flow-result')).toHaveCount(0);
});

test('Flow result ID cells open related records with errors and empty results', async ({page}) => {
  const requests=[];
  await page.route('**/api/flow-checking',route=>route.fulfill({json:{
    serialNumber:'SN',results:[{name:'Flow',hasRecords:true,error:null,source:'dbo.Units',checkIndex:2,resultSets:[{
      columns:['ID','PartID','SignalXMLID','NullID','Description'],
      rows:[['1','42','99',null,'text'],['2','missing','error',null,'other']],
      drilldowns:[[null,'part-token','xml-token',null,null],[null,'missing-token','error-token',null,null]]
    }]}]
  }}));
  await page.route('**/api/flow-checking/drilldown',route=>{
    const body=route.request().postDataJSON();
    requests.push(body);
    if(body.value==='error')return route.fulfill({status:500,json:{message:'Access denied.'}});
    const table=body.column==='SignalXMLID'?'fbitSignalXML':body.column==='SupplierID'?'ffSupplier':'ffPart';
    const rows=body.value==='missing'?[]:[[body.value,'Sample']];
    if(body.value==='42')return route.fulfill({json:{table,resultSets:[{
      columns:['ID','SupplierID','SignalXMLID','NullID'],rows:[['42','77','88',null]],
      drilldowns:[[null,'supplier-token','nested-xml-token',null]]
    }]}});
    return route.fulfill({json:{table,resultSets:[{columns:['ID','Name'],rows}]}});
  });
  await page.goto(`${url}/#/flow-checking`);
  await page.getByLabel('Serial Number',{exact:true}).fill('SN');
  await page.getByRole('button',{name:'Search',exact:true}).click();
  await page.getByRole('button',{name:'View results for Flow'}).click();
  const parent=page.getByRole('dialog',{name:'Flow - Query results'});
  const rows=parent.locator('tbody tr');
  await rows.first().locator('td').first().dblclick();
  expect(requests).toHaveLength(0);
  await rows.first().locator('td').nth(1).dblclick({position:{x:120,y:20}});
  let detail=page.getByRole('dialog',{name:'ffPart - Related record'});
  await expect(detail.locator('tbody td')).toHaveText(['42','77','88','NULL']);
  expect(requests[0]).toEqual({index:2,column:'PartID',value:'42',token:'part-token'});
  await detail.locator('tbody td').first().dblclick();
  expect(requests).toHaveLength(1);
  await detail.getByRole('button',{name:'77'}).dblclick();
  const nested=page.getByRole('dialog',{name:'ffSupplier - Related record'});
  await expect(nested.locator('tbody td')).toHaveText(['77','Sample']);
  expect(requests[1]).toEqual({index:2,column:'SupplierID',value:'77',token:'supplier-token'});
  await nested.getByRole('button',{name:'Close'}).click();
  await expect(detail).toBeVisible();
  await detail.getByRole('button',{name:'88'}).focus();
  await page.keyboard.press('Enter');
  const nestedXml=page.getByRole('dialog',{name:'fbitSignalXML - Related record'});
  await expect(nestedXml.locator('tbody td')).toHaveText(['88','Sample']);
  await page.keyboard.press('Escape');
  await expect(detail).toBeVisible();
  await detail.getByRole('button',{name:'Close'}).click();
  await rows.first().getByRole('button',{name:'99'}).focus();
  await page.keyboard.press('Enter');
  detail=page.getByRole('dialog',{name:'fbitSignalXML - Related record'});
  await expect(detail.locator('tbody td')).toHaveText(['99','Sample']);
  await page.keyboard.press('Escape');
  await rows.nth(1).getByRole('button',{name:'missing'}).dblclick();
  detail=page.getByRole('dialog',{name:'ffPart - Related record'});
  await expect(detail.getByText('No matching records.')).toBeVisible();
  await detail.getByRole('button',{name:'Close'}).click();
  await rows.nth(1).getByRole('button',{name:'error'}).dblclick();
  detail=page.getByRole('dialog',{name:'SignalXMLID - Related record'});
  await expect(detail.getByRole('alert')).toHaveText('Access denied.');
  await detail.getByRole('button',{name:'Close'}).click();
  await expect(parent).toBeVisible();
});

test('Flow query results remain readable with many columns', async ({page}) => {
  const columns = Array.from({length: 24}, (_, index) => `ProductionOrderID${index + 1}`);
  const values = columns.map((_, index) => `2026-09-29T10:23:${String(index).padStart(2, '0')}`);
  await page.route('**/api/flow-checking', route => route.fulfill({json:{
    serialNumber:'SN', results:[{name:'Wide result',hasRecords:true,error:null,source:'the SQL query',checkIndex:0,resultSets:[{columns,rows:[values]}]}]
  }}));
  await page.goto(`${url}/#/flow-checking`);
  await page.getByLabel('Serial Number',{exact:true}).fill('SN');
  await page.getByRole('button',{name:'Search',exact:true}).click();
  await page.getByRole('button',{name:'View results for Wide result'}).click();
  const dialog=page.getByRole('dialog',{name:'Wide result - Query results'});
  const grid=dialog.locator('.flow-result-table');
  await expect(grid.locator('th')).toHaveText(columns);
  await expect(grid.locator('tbody td')).toHaveText(values);
  const layout=await grid.evaluate(element=>{
    const header=element.querySelector('th');
    const cell=element.querySelector('td');
    return {headerWidth:header.getBoundingClientRect().width,cellHeight:cell.getBoundingClientRect().height,
      clientWidth:element.clientWidth,scrollWidth:element.scrollWidth};
  });
  expect(layout.headerWidth).toBeGreaterThanOrEqual(140);
  expect(layout.cellHeight).toBeLessThan(80);
  expect(layout.scrollWidth).toBeGreaterThan(layout.clientWidth);
  await grid.evaluate(element=>{element.scrollLeft=element.scrollWidth});
  await expect(grid.locator('th').last()).toBeInViewport();
  expect(await grid.evaluate(element=>element.scrollLeft)).toBeGreaterThan(0);
});

test('Flow results follow the pictured alternating layout across multiple rows', async ({page}) => {
  const results=Array.from({length:10},(_,i)=>({name:`Check ${i+1}`,hasRecords:false,error:null,source:'the SQL query'}));
  await page.route('**/api/flow-checking',route=>route.fulfill({json:{serialNumber:'SN',results}}));
  await page.goto(`${url}/#/flow-checking`);
  await page.getByLabel('Serial Number',{exact:true}).fill('SN');
  await page.getByRole('button',{name:'Search',exact:true}).click();
  const cards=page.locator('.flow-result');
  await expect(cards).toHaveCount(10);
  const coordinates=[[24,24],[338,24],[652,24],[338,264],[24,264],
    [24,504],[338,504],[652,504],[338,744],[24,744]];
  for(const [index,[left,top]] of coordinates.entries()){
    await expect(cards.nth(index)).toHaveCSS('left',`${left}px`);
    await expect(cards.nth(index)).toHaveCSS('top',`${top}px`);
  }
  const paths=page.locator('.flow-connectors > path');
  await expect(paths).toHaveCount(9);
  await expect(paths.nth(0)).toHaveAttribute('d','M 274 114 C 306 114, 306 114, 338 114');
  await expect(paths.nth(2)).toHaveAttribute('d','M 777 204 C 777 234, 463 234, 463 264');
  await expect(paths.nth(3)).toHaveAttribute('d','M 338 354 C 306 354, 306 354, 274 354');
  await expect(paths.nth(4)).toHaveAttribute('d','M 149 444 C 149 474, 149 474, 149 504');
});

test('Empty flow boxes identify the SQL table or configured path', async ({page}) => {
  const path='\\\\server\\share\\folder';
  await page.route('**/api/flow-checking',route=>route.fulfill({json:{serialNumber:'SN',results:[
    {name:'SQL',hasRecords:false,error:null,source:'[dbo].[Units]'},
    {name:'File query empty',hasRecords:false,error:null,source:path},
    {name:'File missing',hasRecords:false,error:null,source:`${path}\\SN-1.xml`},
    {name:'No table',hasRecords:false,error:null,source:'the SQL query'}
  ]}}));
  await page.goto(`${url}/#/flow-checking`);
  await page.getByLabel('Serial Number',{exact:true}).fill('SN');
  await page.getByRole('button',{name:'Search',exact:true}).click();
  const cards=page.locator('.flow-result.no-records');
  await expect(cards).toHaveCount(4);
  await expect(cards.nth(0)).toContainText('No records found in [dbo].[Units]');
  await expect(cards.nth(1)).toContainText(`No records found in ${path}`);
  await expect(cards.nth(2)).toContainText(`No records found in ${path}\\SN-1.xml`);
  await expect(cards.nth(3)).toContainText('No records found in the SQL query');
});

test('Workspace Flow Checking searches serial numbers and shows coloured result boxes',async({page})=>{
  let requests=0;
  await page.route('**/api/flow-checking',route=>{
    requests++;
    expect(route.request().postDataJSON()).toEqual({serialNumber:"Unit'ä¸–ç•Œ",flowTypeId:'unit-flow-type'});
    return route.fulfill({json:{serialNumber:"Unit'ä¸–ç•Œ",results:[
      {name:'Found signal',hasRecords:true,error:null,source:'dbo.Units',checkIndex:0,resultSets:[{columns:['Serial','Value','Value'],rows:[['Unit1','A',null],['Unit2','ä¸–ç•Œ',''] ]},{columns:['Total'],rows:[['2']]}]},
      {name:'Missing signal',hasRecords:false,error:null,source:'dbo.Units'},
      {name:'Broken signal',hasRecords:null,error:'Database unavailable.'},
      {name:'File signal',hasRecords:true,error:null,filePath:'\\\\server\\share\\SN-1.xml'}
    ]}});
  });
  await page.goto(url);
  await page.getByRole('button',{name:'Flow checking',exact:true}).click();
  await expect(page).toHaveURL(`${url}/#/flow-checking`);
  await expect(page.getByRole('heading',{name:'Flow checking',exact:true})).toBeVisible();
  await expect(page.locator('.flow-search input')).toHaveCount(1);
  await page.getByRole('button',{name:'Search',exact:true}).click();
  await expect(page.getByRole('alert')).toHaveText('Enter a Serial Number.');
  expect(requests).toBe(0);
  await page.getByLabel('Serial Number',{exact:true}).fill("Unit'ä¸–ç•Œ");
  await page.getByLabel('Serial Number',{exact:true}).press('Enter');
  await expect(page.locator('.flow-result')).toHaveCount(4);
  await expect(page.locator('.flow-result.matched').first()).toHaveCSS('background-color','rgb(27, 122, 69)');
  await expect(page.locator('.flow-result.matched').first()).toHaveCSS('color','rgb(255, 255, 255)');
  await expect(page.locator('.flow-result.matched').first()).toContainText('Records found in dbo.Units');
  await expect(page.locator('.flow-result.no-records')).toHaveCSS('background-color','rgb(255, 255, 255)');
  await expect(page.locator('.flow-result.no-records')).toContainText('No records found in dbo.Units');
  await expect(page.locator('.flow-result.failed')).toHaveCSS('background-color','rgb(195, 18, 47)');
  await expect(page.locator('.flow-result.failed')).toHaveCSS('color','rgb(255, 255, 255)');
  await expect(page.locator('.flow-result.failed [role=alert]')).toHaveCSS('color','rgb(255, 255, 255)');
  await expect(page.getByRole('alert')).toHaveText('Database unavailable.');
  const connections=page.locator('.flow-connectors > path');
  await expect(connections).toHaveCount(3);
  await expect(connections.first()).toHaveAttribute('data-from','1');
  await expect(connections.first()).toHaveAttribute('data-to','2');
  await expect(connections.nth(1)).toHaveAttribute('data-from','2');
  await expect(connections.nth(1)).toHaveAttribute('data-to','3');
  const originalPath=await connections.first().getAttribute('d');
  const results=page.locator('.flow-result');
  for(const [index,[left,top]] of [[24,24],[338,24],[652,24],[338,264]].entries()){
    await expect(results.nth(index)).toHaveCSS('left',`${left}px`);
    await expect(results.nth(index)).toHaveCSS('top',`${top}px`);
  }
  expect(originalPath).toBe('M 274 114 C 306 114, 306 114, 338 114');
  const handle=page.getByRole('button',{name:'Move result 1: Found signal',exact:true});
  const box=await handle.boundingBox();
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
  await page.mouse.down();
  await page.mouse.move(box.x+box.width/2+60,box.y+box.height/2+80,{steps:8});
  await page.mouse.up();
  await expect(page.locator('.flow-result').first()).toHaveCSS('left','84px');
  await expect(page.locator('.flow-result').first()).toHaveCSS('top','104px');
  await expect(connections.first()).not.toHaveAttribute('d',originalPath);
  await expect(page.locator('.flow-result h2')).toHaveText(['Found signal','Missing signal','Broken signal','File signal']);
  await handle.press('ArrowDown');
  await expect(page.locator('.flow-result').first()).toHaveCSS('top','124px');
  await page.getByRole('button',{name:'View results for Found signal'}).click();
  const dialog=page.getByRole('dialog',{name:'Found signal - Query results'});
  await expect(dialog.locator('table')).toHaveCount(2);
  await expect(dialog.locator('table').first().locator('th')).toHaveText(['Serial','Value','Value']);
  await expect(dialog.locator('table').first().locator('tbody tr')).toHaveCount(2);
  await expect(dialog.locator('table').first().locator('tbody tr').first().locator('td')).toHaveText(['Unit1','A','NULL']);
  await expect(dialog.locator('table').last().locator('tbody td')).toHaveText('2');
  await dialog.getByRole('button',{name:'Close'}).click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button',{name:'View results for Found signal'}).focus();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.flow-result').last()).toContainText('Records found in \\\\server\\share\\SN-1.xml');
  await expect(page.getByRole('button',{name:'View results for File signal'})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'View results for Missing signal'})).toHaveCount(0);
  await expect(page.getByRole('button',{name:'View results for Broken signal'})).toHaveCount(0);
  expect(requests).toBe(1);
  await page.getByLabel('Serial Number',{exact:true}).fill('Different SN');
  await expect(page.locator('.flow-result')).toHaveCount(0);
  await page.getByRole('button',{name:'Monitoring',exact:true}).click();
  await expect(page).toHaveURL(`${url}/#/monitoring`);
});
