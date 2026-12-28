import assert from 'node:assert/strict';
import test from 'node:test';
import { describeChanges } from './admin-changes.js';
import { bestFit, headline, isNewProblem, metrics, remember, silence, span, verdict } from './signal-view.js';

const now = Date.parse('2026-12-28T14:00:00Z');
const sql = { type: 'sql', code: 'A' }, file = { type: 'file', code: 'A' };

test('Ages use one number and one unit', () => {
  assert.deepEqual(span(38 * 60000), [38, 'min']);
  assert.deepEqual(span(60 * 60000), [1, 'hour']);
  assert.deepEqual(span(621 * 3600000), [26, 'days']);
});

test('Known messages are shortened and other text is kept as written', () => {
  assert.equal(headline('A file has stayed in WIP longer than the configured maximum of 60 minutes.'), 'A file is stuck in WIP');
  assert.equal(headline('No new data generated since 621 hours ago'), 'No new data generated');
  assert.equal(headline('Procedure failed: 3 rows'), 'Procedure failed: 3 rows');
  assert.equal(headline('5 hours ago'), '5 hours ago');
});

test('Problem age comes from the SQL message or the newest file', () => {
  assert.equal(silence(sql, {}, 'No new data generated since 621 hours ago', now).count, 26);
  assert.equal(silence(sql, {}, 'Query failed', now), null);
  assert.equal(silence(file, { latest: '2026-12-28T13:22:00Z' }, 'A matching file is in an Error path.', now).count, 38);
  assert.equal(silence(file, { latest: null }, 'x', now), null);
});

test('SQL messages made of name and number pairs become rows; anything else stays a note', () => {
  const read = errorMessage => metrics(sql, { errorMessage }, 24, now);
  assert.deepEqual(read('NACK: 1 Completed: 54').rows, [['NACK', '1'], ['Completed', '54']]);
  assert.deepEqual(read('ffPackageHistory Gaps: 2 XMLGenerated Gaps: (null)').rows, [['ffPackageHistory Gaps', '2'], ['XMLGenerated Gaps', 'No value']]);
  assert.deepEqual(read('Retry at 10:15 please'), { rows: [], note: 'Retry at 10:15 please' });
  assert.deepEqual(read(null), { rows: [], note: '' });
});

test('The headline counts problems and never claims OK while signals are still loading', () => {
  assert.equal(verdict(['OK', 'Failed']), '1 signal needs attention');
  assert.equal(verdict(['OK', 'Not loaded']), '1 of 2 signals OK');
  assert.equal(verdict(['OK', 'OK']), 'All 2 signals OK');
});

test('Only a signal that has just become a problem is new', () => {
  const run = statuses => { let history; return statuses.map(status => { const fresh = isNewProblem(history, status); history = remember(history, status); return fresh; }); };
  assert.deepEqual(run(['Failed', 'Failed']), [false, false], 'already failed when the page opened');
  assert.deepEqual(run(['OK', 'Failed', 'Failed']), [false, true, false]);
  assert.deepEqual(run(['OK', 'Failed', 'OK', 'Failed']), [false, true, false, true]);
  assert.deepEqual(run(['Failed', 'Unknown', 'Failed']), [false, false, false], 'server briefly unreachable');
  assert.deepEqual(run(['OK', 'Unknown', 'Unknown', 'Failed']), [false, true, false, true]);
  assert.deepEqual(run(['OK', 'Overdue', 'Failed', 'Overdue']), [false, true, true, false]);
  assert.deepEqual(run(['Unknown', 'Failed']), [false, false]);
});

test('Tiles that are fitted stay inside the space', () => {
  for (const count of [1, 9, 30, 100]) {
    const { size, columns } = bestFit([count], 1800, 900, 12, 19.5, 9.8), rows = Math.ceil(count / columns);
    assert.ok(size > 0 && columns * 19.5 * size + (columns - 1) * 12 <= 1800.01 && rows * 9.8 * size + (rows - 1) * 12 <= 900.01);
  }
});

test('Unsaved changes are described and an unread configuration has none', () => {
  const saved = { connection: { timeout: '30' }, sqlSignals: [{ code: 'A', enabled: true }, { code: 'B', enabled: true }], paths: [{ name: 'P', threshold: 5 }], sqlConnections: [{ id: '1', name: 'X' }] };
  const change = changes => describeChanges(saved, { ...saved, ...changes });
  assert.deepEqual(describeChanges(null, saved), []);
  assert.deepEqual(change({}), []);
  assert.deepEqual(change({ paths: [{ name: 'P', threshold: '5' }], sqlConnections: [{ id: '1', name: 'X', password: '' }] }), []);
  assert.deepEqual(change({ sqlConnections: [{ id: '1', name: 'X', password: 'secret' }] }), ['Edited SQL connection X']);
  assert.deepEqual(change({ sqlSignals: [{ code: 'A', enabled: false }, { code: 'B', enabled: true }] }), ['Disabled A']);
  assert.deepEqual(change({ sqlSignals: [{ code: 'A', enabled: true }] }), ['Removed SQL signal B']);
  assert.deepEqual(change({ sqlSignals: [{ code: 'B', enabled: true }, { code: 'A', enabled: true }] }), ['Changed the order of SQL signals']);
  assert.deepEqual(change({ sqlSignals: [{ code: 'A', enabled: true }, { code: 'C', enabled: true }] }), ['Edited SQL signal C']);
});
