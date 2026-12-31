import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConfigurationHistory, diffConfiguration, diffConfigurationFile } from './configuration-history.mjs';

test('Configuration changes retain known values while redacting credentials and unclassified values', () => {
  const before = { connection:{timeout:30}, ftpServers:[{name:'Partner', _secret:'old-secret', custom:'private'}], sqlSignals:[{query:'old password'}] };
  const after = { connection:{timeout:60}, ftpServers:[{name:'Partner', _secret:'new-secret', custom:'private2'}], sqlSignals:[{query:'new password'}] };
  const changes = diffConfiguration(before, after);
  assert.deepEqual(changes.find(change => change.setting === 'connection.timeout'),
    { setting:'connection.timeout', before:'30', after:'60' });
  assert.deepEqual(changes.find(change => change.setting === 'ftpServers[1: Partner]._secret'),
    { setting:'ftpServers[1: Partner]._secret', before:'[redacted]', after:'[redacted]' });
  assert.doesNotMatch(JSON.stringify(changes), /old-secret|new-secret|private|password/);
  const xml = diffConfigurationFile('web.config', '<configuration><add name="password" value="old-secret"/></configuration>',
    '<configuration><add name="password" value="new-secret"/></configuration>');
  assert.equal(xml.length, 1);
  assert.equal(xml[0].before, '[redacted]');
  assert.doesNotMatch(JSON.stringify(xml), /old-secret|new-secret/);
  assert.deepEqual(diffConfigurationFile('config.signalcentral.json', '{"port":3002,"token":"old"}', '{"port":3003,"token":"new"}'),
    [{setting:'port',before:'3002',after:'3003'},{setting:'token',before:'[redacted]',after:'[redacted]'}]);
});

test('History persists newest first and purges entries at the 30-day boundary', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'signal-history-'));
  t.after(() => rm(directory, { recursive:true, force:true }));
  const file = join(directory, 'history.json');
  let now = Date.parse('2026-01-01T00:00:00Z');
  const history = createConfigurationHistory(file, { now:() => now });
  await history.record({ user:'DOMAIN\\Alice', source:'Portal', changes:[{setting:'timeout',before:'30',after:'60'}] });
  now += 1;
  await history.record({ user:null, source:'Files', changes:[{setting:'port',before:'1',after:'2'}] });
  assert.deepEqual((await createConfigurationHistory(file, { now:() => now }).list()).map(entry => entry.user),
    [null, 'DOMAIN\\Alice']);
  now += 30 * 24 * 60 * 60 * 1000 - 1;
  await history.purge();
  assert.deepEqual((await history.list()).map(entry => entry.user), [null]);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).length, 1);
  now++;
  assert.deepEqual(await history.list(), []);
});
