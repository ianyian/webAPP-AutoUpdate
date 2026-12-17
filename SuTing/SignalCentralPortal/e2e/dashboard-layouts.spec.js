import { expect, test } from '@playwright/test';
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

test('Signals layouts switch between category, ticker and compact and remember the choice', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await mockSignals(page);
  await page.goto(`${url}/#/monitoring`);
  const layout = page.getByLabel('Dashboard layout');
  await expect(layout).toHaveValue('category');
  await expect(page.locator('.signal-group h2', { hasText: 'ERP' })).toBeVisible();
  await expect(page.locator('.monitoring-tile.tile-failed')).toHaveCount(4);
  await page.screenshot({ path: test.info().outputPath('category.png') });

  await layout.selectOption('ticker');
  await expect(page.locator('.signal-group')).toHaveCount(0);
  await expect(page.locator('.ticker-label')).toContainText('OK 5');
  // Problems are pinned below, worst first: failed (oldest last file first), then overdue, then unknown.
  await expect(page.locator('.alert-card .alert-heading strong')).toHaveText(['SFCCOM_B', 'SFCCOM', 'ITMAML', 'SFCCOM', 'SNIMTE812', 'DEMO']);
  await expect(page.locator('.alert-card.alert-failed')).toHaveCount(4);
  await expect(page.locator('.ticker-chip:not([aria-hidden])', { hasText: 'PACKSN' })).toHaveCount(1);
  await page.screenshot({ path: test.info().outputPath('ticker.png') });

  await page.locator('.alert-card', { hasText: 'SFCCOM_B' }).getByRole('button', { name: /Open SFCCOM_B/ }).click();
  await expect(page.getByRole('heading', { name: 'SFCCOM_B - Query results' })).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();

  await page.reload();
  await expect(page.getByLabel('Dashboard layout')).toHaveValue('ticker');

  await page.getByLabel('Dashboard layout').selectOption('compact');
  await expect(page.locator('.signal-tile-grid.compact')).toHaveCount(3);
  await expect(page.locator('.signal-tile-grid.compact .tile-description').first()).toBeHidden();
  await page.screenshot({ path: test.info().outputPath('compact.png') });
});

test('Ticker layout shows All signals OK when nothing needs attention', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('signal-central-signals-layout', 'ticker'));
  await page.route('**/api/monitoring', route => route.fulfill({ json: [{ code: 'GOOD', description: 'Good', group: 'ERP', type: 'file', direction: 'Inbound', tileOrder: 1, colour: '#315d88', autoRefresh: 0 }] }));
  await page.route('**/api/monitoring/GOOD?hours=*', route => route.fulfill({ json: { status: 'OK', count: 2, latest: minutesAgo(3), checkedAt: minutesAgo(1), reasons: [], paths: [] } }));
  await page.goto(`${url}/#/monitoring`);
  await expect(page.getByText('All signals OK')).toBeVisible();
  await expect(page.locator('.alert-card')).toHaveCount(0);
});

test('Theme is chosen in Settings and applies to every page, not only Signals', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await mockSignals(page);
  await page.goto(`${url}/#/monitoring`);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.getByLabel('Dashboard layout')).toBeVisible();
  await expect(page.locator('.signals-monitoring').getByText(/dark/i)).toHaveCount(0);

  await page.locator('.sidebar').getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
  await page.getByRole('radio', { name: /^Dark/ }).check();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const background = () => page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
  expect(await background()).toBe('rgb(13, 17, 23)');
  await page.screenshot({ path: test.info().outputPath('settings-dark.png') });

  await page.locator('.sidebar').getByRole('button', { name: 'Folder monitoring' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.locator('.sidebar').getByRole('button', { name: 'Monitoring', exact: true }).click();
  await page.getByLabel('Dashboard layout').selectOption('ticker');
  await expect(page.locator('.alert-card')).toHaveCount(6);
  await page.screenshot({ path: test.info().outputPath('ticker-dark.png') });

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.goto(`${url}/#/settings`);
  await page.getByRole('radio', { name: /^Light/ }).check();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(await background()).toBe('rgb(245, 247, 251)');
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
