import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCacheUsage } from './cache-usage.mjs';

test('Saving the content switch succeeds when a request updates usage during the write', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'cache-switch-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  const usage = createCacheUsage(directory);
  const setting = usage.setSaveContent(true);
  queueMicrotask(() => usage.count({ type:'sql', code:'SIGNAL', hours:24 }, 'requests'));
  assert.equal(await setting, true);
  assert.equal(usage.saveContent(), true);
  await usage.flush();
  const saved = JSON.parse(await readFile(join(directory, 'cache-usage.json'), 'utf8'));
  assert.equal(saved.saveContent, true);
  assert.equal(saved.rows[0].requests, 1);
});

test('Concurrent switch changes are applied in order', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'cache-switch-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  const usage = createCacheUsage(directory);
  const enabled = usage.setSaveContent(true);
  const disabled = usage.setSaveContent(false);
  assert.deepEqual(await Promise.all([enabled, disabled]), [true, true]);
  assert.equal(usage.saveContent(), false);
  const saved = JSON.parse(await readFile(join(directory, 'cache-usage.json'), 'utf8'));
  assert.equal(saved.saveContent, false);
});

test('Usage updates during a switch write are all retained', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'cache-switch-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  const usage = createCacheUsage(directory);
  const setting = usage.setSaveContent(true);
  queueMicrotask(() => {
    for (let i = 0; i < 1000; i++) usage.count({ type:'file', code:'SIGNAL', hours:24 }, 'requests', 'cacheHits');
  });
  await setting;
  await usage.flush();
  const saved = JSON.parse(await readFile(join(directory, 'cache-usage.json'), 'utf8'));
  assert.equal(saved.rows[0].requests, 1000);
  assert.equal(saved.rows[0].cacheHits, 1000);
});

test('A failed switch write leaves the setting unchanged and can be retried', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'cache-switch-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  const usage = createCacheUsage(directory);
  const target = join(directory, 'cache-usage.json');
  usage.count({ type:'sql', code:'SIGNAL', hours:24 }, 'requests');
  await mkdir(target);
  await assert.rejects(usage.setSaveContent(true));
  assert.equal(usage.saveContent(), false);
  await rm(target, { recursive:true });
  assert.equal(await usage.setSaveContent(true), true);
  assert.equal(usage.saveContent(), true);
  const saved = JSON.parse(await readFile(target, 'utf8'));
  assert.equal(saved.saveContent, true);
  assert.equal(saved.rows[0].requests, 1);
});
