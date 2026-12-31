import { chromium, expect, test } from '@playwright/test';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { createApp } from '../server.mjs';
import { localAdminPlugin } from '../local-access.mjs';

let directory, api, vite, url;

test.beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'signal-central-layouts-'));
  api = createApp({ configurationFile: join(directory, 'configuration.json') }).listen(0, '127.0.0.1');
  await once(api, 'listening');
  vite = await createServer({
    configFile: false,
    root: fileURLToPath(new URL('..', import.meta.url)),
    plugins: [localAdminPlugin, react()],
    server: { host: '127.0.0.1', port: 0, proxy: { '/api': `http://127.0.0.1:${api.address().port}` } }
  });
  await vite.listen();
  url = `http://127.0.0.1:${vite.httpServer.address().port}`;
});

test.afterAll(async () => {
  if (vite) await vite.close();
  if (api) await new Promise(resolve => api.close(resolve));
  if (directory) await rm(directory, { recursive: true, force: true });
});

// The signals on the production-line screen today.
const minutesAgo = minutes => new Date(Date.now() - minutes * 60000).toISOString();
const sample = [
  ['ITMAML', 'ERP', 'file', 'Inbound', 'Failed', 3, 38],
  ['SFCCOM', 'ERP', 'file', 'Outbound', 'Failed', 5, 22],
  ['SFCCOM', 'ERP', 'sql', 'Outbound', 'Failed', null, 51],
  ['PACKSN', 'ERP', 'file', 'Inbound', 'OK', 14, 4],
  ['SFCCOM_B', 'ERP', 'sql', 'Outbound', 'Failed', null, 95],
  ['SFCCOM_L', 'ERP', 'file', 'Outbound', 'OK', 9, 6],
  ['SFCCOM_Li', 'ERP', 'file', 'Outbound', 'OK', 7, 3],
  ['DEMO', 'Customer', 'file', 'Inbound', 'Unknown', null, null],
  ['DEMO_SAMPLE', 'Internal', 'sql', 'Outbound', 'OK', null, 2],
  ['DEMO_SQL', 'Internal', 'sql', 'Outbound', 'OK', null, 5],
  ['SNIMTE812', 'Internal', 'file', 'Inbound', 'Overdue', 0, 140]
];

async function mockSignals(page) {
  await page.route('**/api/monitoring', route => route.fulfill({ json: sample.map(([code, group, type, direction], index) => ({
    code, group, type, direction, description: `${code} interface`, tileOrder: index, colour: '#315d88', autoRefresh: 0,
    ...(type === 'sql' ? { server: 'SQL01', database: 'MES' } : {})
  })) }));
  const reply = type => route => {
    const code = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop());
    const [, , , , status, count, age] = sample.find(item => item[0] === code && item[2] === type);
    const reasons = status === 'Failed' ? [type === 'sql' ? 'Stored procedure returned an error.' : 'A matching file is in an Error path.'] :
      status === 'Overdue' ? ['No matching file arrived within the overdue interval.'] : status === 'Unknown' ? ['Path not reachable.'] : [];
    return route.fulfill({ status: status === 'Unknown' ? 500 : 200, json: status === 'Unknown' ? { message: reasons[0] } :
      { status, count, latest: age === null ? null : minutesAgo(age), checkedAt: minutesAgo(1), reasons, paths: [], resultSets: [] } });
  };
  await page.route('**/api/monitoring/*?hours=*', reply('file'));
  await page.route('**/api/monitoring-sql/*?hours=*', reply('sql'));
}

test('Monitoring layouts show problems first, by category or compact and remember the choice', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await mockSignals(page);
  await page.goto(`${url}/#/monitoring`);
  const layout = page.getByLabel('Dashboard layout');
  await expect(layout).toHaveValue('problems');
  await expect(page.locator('.signals-monitoring h1')).toHaveText('6 signals need attention');
  // Worst first: failed (longest without a file first), then overdue, then unknown.
  await expect(page.locator('.problem-card .tile-heading strong')).toHaveText(['SFCCOM_B', 'SFCCOM', 'ITMAML', 'SFCCOM', 'SNIMTE812', 'DEMO']);
  await expect(page.locator('.problem-card').nth(2)).toContainText('A file is in the Error folder');
  await expect(page.locator('.problem-card').nth(2).locator('.problem-age')).toHaveText('38 minsince last file');
  await expect(page.locator('.signal-tile-grid .monitoring-tile')).toHaveCount(5);
  await layout.selectOption('category');
  await expect(page.locator('.signal-group-heading')).toContainText(['ERP', 'Customer', 'Internal']);
  await expect(page.locator('.monitoring-tile.status-failed')).toHaveCount(4);
  await page.reload();
  await expect(layout).toHaveValue('category');
  await layout.selectOption('compact');
  await expect(page.locator('.monitoring-tile')).toHaveCount(11);
  const tile = page.getByRole('button', { name: /^Open SFCCOM_B SQL/ });
  await expect(tile).toHaveAttribute('title', /^SFCCOM_B: SFCCOM_B interface\n/);
  await expect(tile).not.toContainText('SFCCOM_B interface');
  await page.getByRole('button', { name: /^Open SFCCOM_B SQL/ }).click();
  await expect(page.getByRole('heading', { name: 'SFCCOM_B - Query results' })).toBeVisible();
});

test('Monitoring says so when every signal is OK', async ({ page }) => {
  await page.route('**/api/monitoring', route => route.fulfill({ json: [{ code: 'GOOD', description: 'Good', group: 'ERP', type: 'file', direction: 'Inbound', tileOrder: 1, colour: '#315d88', autoRefresh: 0 }] }));
  await page.route('**/api/monitoring/GOOD?hours=*', route => route.fulfill({ json: { status: 'OK', count: 2, latest: minutesAgo(3), checkedAt: minutesAgo(1), reasons: [], paths: [] } }));
  await page.goto(`${url}/#/monitoring`);
  await expect(page.locator('.all-ok')).toHaveText('All 1 signals OK');
  await expect(page.locator('.problem-card')).toHaveCount(0);
});

test('Monitoring layout stays stable at a maximized 1440p screen with 125 percent zoom', async () => {
  const browser = await chromium.launch({ channel:'msedge', ignoreDefaultArgs:['--hide-scrollbars'] });
  try {
    const page = await browser.newPage();
    // 125% zoom reduces the physical screen's available CSS pixels; allow for Edge's browser chrome.
    await page.setViewportSize({ width:2024, height:1030 });
    const codes = ['SFCCOM FTP Monitor', 'INVMOV', 'SFCCOM_FILE', 'PACKSN', 'INVMOV FTP Monitor',
      'ITMAML FTP Monitor', 'ORDERS', 'GRNREC', 'PRDBOM', 'ITMAML RESP', 'GRNREC RESP',
      'ORDERS RESP', 'PRDBOM RESP', 'INVMOV RESP', 'SFCCOM', 'SFCCOM RESP', 'PACKSN RESP'];
    await page.route('**/api/monitoring', route => route.fulfill({ json:Array.from({ length:17 }, (_, i) => ({
      code:codes[i], description:'Interface', group:'ERP', type:'sql', direction:'Outbound',
      server:'sql-server-01.example.internal.test', database:'MonitoringDB', tileOrder:i, autoRefresh:0
    })) }));
    await page.route('**/api/monitoring-sql/*?hours=*', route => {
      const i = codes.indexOf(decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop()));
      return route.fulfill({ json:{
        status:i < 9 ? 'Failed' : 'OK', errorMessage:i < 9 ? 'No new data generated' : i === 14
          ? 'ffHistory Gaps: 110 ffPackageHistory Gaps: 2 ffPOHistory Gaps: 0 XMLGenerated Gaps: (null)' : 'NACK: 0 Completed: 1',
        checkedAt:minutesAgo(1), resultSets:[]
      } });
    });
    await page.goto(`${url}/#/monitoring`);
    await page.addStyleTag({ content:'::-webkit-scrollbar { width:15px; height:15px; }' });
    await expect(page.locator('.signals-monitoring h1')).toHaveText('9 signals need attention');
    await page.getByRole('button', { name:'Pause pages: Problems' }).click();
    for (const height of [1024, 1028, 1032]) {
      await page.setViewportSize({ width:2008, height });
      await page.waitForTimeout(300);
      const sizes = await page.evaluate(async () => {
        const values = [];
        for (let i = 0; i < 20; i++) {
          await new Promise(requestAnimationFrame);
          const board = document.querySelector('.monitor-board');
          const grid = board.querySelector('.signal-tile-grid');
          values.push(`${board.getBoundingClientRect().width}:${board.getBoundingClientRect().height}:${getComputedStyle(grid).gridTemplateColumns}:${getComputedStyle(grid).fontSize}`);
        }
        return [...new Set(values)];
      });
      expect(sizes, `Layout should settle at height ${height}`).toHaveLength(1);
    }
  } finally {
    await browser.close();
  }
});

test('Tile bars show the signal type at the bottom without status icons', async ({ page }) => {
  const signals = [
    ['A', 'sql', 'Inbound', 'OK'], ['B', 'sql', 'Outbound', 'Failed'],
    ['C', 'file', 'Inbound', 'OK'], ['D', 'file', 'Outbound', 'Overdue'],
    ['E', 'sftp', 'Inbound', 'Unknown'], ['F', 'sftp', 'Outbound', 'OK']
  ];
  await page.addInitScript(() => { Element.prototype.requestFullscreen = () => Promise.resolve(); });
  await page.route('**/api/monitoring', route => route.fulfill({ json: signals.map(([code, type, direction], index) => ({
    code, type, direction, group: 'ERP', description: `${code} interface`, tileOrder: index, autoRefresh: 0
  })) }));
  const reply = route => {
    const code = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop());
    const status = signals.find(signal => signal[0] === code)[3];
    return route.fulfill({ json: { status, count: 0, checkedAt: minutesAgo(1), reasons: [], paths: [], resultSets: [] } });
  };
  await page.route('**/api/monitoring/*?hours=*', reply);
  await page.route('**/api/monitoring-sql/*?hours=*', reply);
  await page.route('**/api/monitoring-sftp/*?hours=*', reply);
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.goto(`${url}/#/monitoring`);
  await expect(page.locator('.signals-monitoring h1')).toHaveText('3 signals need attention');

  const checkTiles = async () => {
    const tiles = page.locator('.monitoring-tile');
    await expect(tiles).toHaveCount(6);
    for (const [code, type, direction, status] of signals) {
      const tile = tiles.filter({ has: page.locator('.tile-heading strong', { hasText: code }) });
      const bar = tile.locator('.tile-lamp');
      await expect(bar.locator('svg')).toHaveCount(0);
      await expect(bar.locator('.tile-type')).toHaveText(`${type === 'file' ? 'File' : type.toUpperCase()} ${direction === 'Inbound' ? 'in' : 'out'}`);
      await expect(tile.locator('.signal-tile-main')).toHaveAttribute('aria-label', new RegExp(`${status}$`));
      expect(await bar.evaluate(element => {
        const label = element.querySelector('.tile-type');
        const barBox = element.getBoundingClientRect(), labelBox = label.getBoundingClientRect();
        return label.scrollWidth <= label.clientWidth && labelBox.left >= barBox.left && labelBox.right <= barBox.right &&
          labelBox.bottom <= barBox.bottom && barBox.bottom - labelBox.bottom < parseFloat(getComputedStyle(element).fontSize);
      })).toBe(true);
    }
  };
  await checkTiles();
  for (const layout of ['category', 'compact']) {
    await page.getByLabel('Dashboard layout').selectOption(layout);
    await checkTiles();
  }
  await page.getByRole('button', { name: 'TV mode' }).click();
  await page.getByLabel('TV design').selectOption('category', { force: true });
  await checkTiles();
});

// 100 signals, 25 of them failed.
async function mockHundred(page, { autoRefresh = 0, failed = index => index < 25 } = {}) {
  const list = Array.from({ length: 100 }, (_, index) => ({ code: `SIG${String(index).padStart(3, '0')}`, group: ['ERP', 'Customer', 'Internal'][index % 3], type: 'sql',
    direction: 'Inbound', description: `Signal ${index}`, tileOrder: index, colour: '#315d88', autoRefresh, server: 'SQL01', database: 'MES' }));
  await page.route('**/api/monitoring', route => route.fulfill({ json: list }));
  await page.route('**/api/monitoring-sql/*?hours=*', route => {
    const index = Number(new URL(route.request().url()).pathname.slice(-3));
    return route.fulfill({ json: { status: failed(index) ? 'Failed' : 'OK', errorMessage: failed(index) ? `No new data generated since ${100 + index} hours ago` : 'NACK: 1 Completed: 54', checkedAt: minutesAgo(1), resultSets: [] } });
  });
}
const barNames = page => page.locator('.page-bar-name');

test('Pages turn by themselves, problems slower than OK signals, and pause while someone points at a signal', async ({ page }) => {
  await page.clock.install();
  await page.setViewportSize({ width: 1920, height: 1080 });
  await mockHundred(page);
  await page.goto(`${url}/#/monitoring`);
  await expect(page.locator('.signals-monitoring h1')).toHaveText('25 signals need attention');
  await expect(barNames(page)).toHaveText([/^Problems, page 1 of 5$/, /^OK signals, page 1 of/]);
  await expect(page.locator('.problem-card').first()).toContainText('SIG024');
  await page.clock.runFor(10500);
  await expect(barNames(page)).toHaveText([/^Problems, page 1/, /^OK signals, page 2/]);
  await page.clock.runFor(10500);
  await expect(barNames(page)).toHaveText([/^Problems, page 2/, /^OK signals, page 3/]);
  await page.locator('.problem-card').first().hover();
  await page.clock.runFor(1000);
  await expect(page.locator('.page-bar').first()).toContainText('Paused');
  await page.clock.runFor(12000);
  await expect(barNames(page)).toHaveText([/^Problems, page 2/, /^OK signals, page 3/]);
  await page.clock.runFor(15000);
  await expect(barNames(page)).toHaveText([/^Problems, page 2/, /^OK signals, page 4/]);
  await page.mouse.move(600, 20);
  await page.getByRole('button', { name: 'Next page: Problems' }).click();
  await expect(barNames(page).first()).toHaveText(/^Problems, page 3/);
  await page.getByRole('button', { name: 'Pause pages: Problems' }).click();
  await page.clock.runFor(60000);
  await expect(barNames(page).first()).toHaveText(/^Problems, page 3/);
  // By category: at most 30 on a page, and nothing to scroll to.
  await page.getByLabel('Dashboard layout').selectOption('category');
  expect(await page.locator('.monitoring-tile').count()).toBeLessThanOrEqual(30);
  expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeLessThanOrEqual(0);
});

test('A new failure is shown at once, labelled New for a while, and waits while pages are paused', async ({ page }) => {
  await page.clock.install();
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.addInitScript(() => { Element.prototype.requestFullscreen = () => Promise.resolve(); });
  const broken = new Set(Array.from({ length: 25 }, (_, index) => index));
  await mockHundred(page, { autoRefresh: 1, failed: index => broken.has(index) });
  await page.goto(`${url}/#/monitoring`);
  await page.getByRole('button', { name: 'TV mode' }).click();
  await expect(barNames(page).first()).toHaveText('Problems, page 1 of 5');
  await expect(page.locator('.new-badge')).toHaveCount(0);
  await page.getByRole('button', { name: 'Next' }).click();
  await page.getByRole('button', { name: 'Next' }).click();
  await expect(barNames(page).first()).toHaveText('Problems, page 3 of 5');
  // Paused: nothing moves until someone resumes.
  await page.getByRole('button', { name: 'Pause' }).click();
  broken.add(70);
  await page.clock.runFor(61000);
  await expect(page.locator('.tv h1')).toHaveText('26 signals need attention');
  await expect(barNames(page).first()).toHaveText('Problems, page 3 of 6');
  await page.getByRole('button', { name: 'Resume' }).click();
  await page.clock.runFor(1000);
  await expect(barNames(page).first()).toHaveText('Problems, page 1 of 6');
  const first = page.locator('.problem-card').first();
  await expect(first).toContainText('SIG070');
  await expect(first.locator('.new-badge')).toHaveText('New');
  await expect(page.locator('.new-badge')).toHaveCount(1);
  // By category it jumps to the page that holds the signal.
  await page.getByLabel('TV design').selectOption('category', { force: true });
  broken.add(95);
  await page.clock.runFor(61000);
  await expect(page.locator('.tv h1')).toHaveText('27 signals need attention');
  await page.clock.runFor(500);
  await expect(page.locator('.monitoring-tile', { hasText: 'SIG095' }).locator('.new-badge')).toBeVisible();
  // The label goes away after five minutes; the failure stays.
  await page.clock.runFor(6 * 60000);
  await expect(page.locator('.new-badge')).toHaveCount(0);
  await expect(page.locator('.tv h1')).toHaveText('27 signals need attention');
});

test('TV mode fills the screen in every design without cutting text off', async ({ page }) => {
  await page.addInitScript(() => { Element.prototype.requestFullscreen = () => Promise.resolve(); });
  await mockHundred(page);
  await page.goto(`${url}/#/monitoring`);
  await page.getByRole('button', { name: 'TV mode' }).click();
  await expect(page.locator('.sidebar')).toBeHidden();
  const design = page.getByLabel('TV design');
  await expect(design).toHaveValue('flip');
  for (const [width, height] of [[1366, 768], [1920, 1080], [3840, 2160]]) {
    await page.setViewportSize({ width, height });
    for (const id of ['flip', 'problems', 'ticker', 'category']) {
      await design.selectOption(id, { force: true });
      await expect(page.locator('.tv-grid .monitoring-tile').first()).toBeVisible();
      await expect.poll(() => page.evaluate(() => {
        const body = document.querySelector('.tv-body');
        return body.scrollHeight - body.clientHeight + [...body.querySelectorAll('.monitoring-tile')].filter(tile => tile.querySelector('.tile-body').scrollHeight > tile.clientHeight + 2).length;
      }), `${id} at ${width}`).toBe(0);
      if (id === 'ticker') await expect(page.locator('.tape').first()).toBeVisible();
    }
  }
  await design.selectOption('flip', { force: true });
  await expect(barNames(page)).toHaveText([/^Problems, page 1 of 5$/, /^OK signals, page 1 of 5$/]);
  // The choice and TV mode itself survive a restart of the screen.
  await page.reload();
  await expect(page.locator('.tv')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.tv')).toHaveCount(0);
  await expect(page.locator('.sidebar')).toBeVisible();
});

test('TV mode shows a failure to load signals', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('signal-central-display-mode', 'on'));
  await page.route('**/api/monitoring', route => route.fulfill({ status: 500, json: { message: 'Configuration unavailable.' } }));
  await page.goto(`${url}/#/monitoring`);
  await expect(page.locator('.tv h1')).toHaveText('Cannot load signals');
  await expect(page.locator('.tv').getByRole('alert')).toHaveText('Configuration unavailable.');
});

test('Theme and TV design are chosen in Settings and kept', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await mockSignals(page);
  await page.goto(`${url}/#/settings`);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  const background = () => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
  expect(await background()).toBe('rgb(238, 240, 238)');
  await page.getByRole('radio', { name: /^Ticker/ }).check();
  await page.getByLabel('Show each problem page for').selectOption('30');
  await page.getByRole('radio', { name: /^Dark/ }).check();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(await background()).toBe('rgb(15, 20, 24)');
  await page.locator('.sidebar').getByRole('button', { name: 'Folders' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.goto(`${url}/#/settings`);
  await page.reload();
  await expect(page.getByRole('radio', { name: /^Ticker/ })).toBeChecked();
  await expect(page.getByLabel('Show each problem page for')).toHaveValue('30');
  await page.getByRole('radio', { name: /^Light/ }).check();
  expect(await background()).toBe('rgb(238, 240, 238)');
  await page.getByRole('button', { name: 'Open TV mode' }).click();
  await expect(page.locator('.tv .tape').first()).toBeVisible();
});

test('Follow Windows theme tracks the system colour scheme', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.addInitScript(() => localStorage.setItem('signal-central-theme', 'system'));
  await page.route('**/api/monitoring', route => route.fulfill({ json: [] }));
  await page.goto(`${url}/#/settings`);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('Admin button uses a gear icon', async ({ page }) => {
  await page.route('**/api/monitoring', route => route.fulfill({ json: [] }));
  await page.goto(`${url}/#/monitoring`);
  const admin = page.locator('.admin-button');
  await expect(admin).toBeVisible();
  await expect(admin.locator('path')).toHaveAttribute('d', /^M12 15a3 3 0 1 0 0-6/);
});
