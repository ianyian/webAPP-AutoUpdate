import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { SaxesParser } from 'saxes';

const retention = 30 * 24 * 60 * 60 * 1000;
const missing = Symbol('missing');
const masked = '[redacted]';
const signalFields = ['code', 'description', 'group', 'direction', 'tileOrder', 'colour', 'pattern', 'format',
  'recordPath', 'keyField', 'autoRefresh', 'frequency', 'failedWhen', 'maxWip', 'overdue', 'enabled'];
const portalFields = {
  paths:['name', 'value', 'monitoring', 'signalType', 'threshold'],
  flowTypes:['id', 'name', 'description'],
  flowChecks:['flowTypeId', 'name', 'connectionId', 'server', 'database', 'enabled', 'checkFileExists', 'filePath', 'impersonationId'],
  fileSignals:[...signalFields, 'impersonationId'],
  sftpSignals:[...signalFields, 'sftpServerId'],
  ftpSignals:[...signalFields, 'ftpServerId'],
  sqlSignals:['code', 'description', 'group', 'direction', 'tileOrder', 'colour', 'connectionId', 'keyColumn', 'autoRefresh', 'frequency', 'overdue', 'enabled'],
  sqlConnections:['id', 'name', 'server', 'database', 'authentication', 'username', 'timeout'],
  sftpServers:['id', 'name', 'host', 'port', 'username', 'authentication', 'privateKeyFile'],
  ftpServers:['id', 'name', 'host', 'port', 'username'],
  fileImpersonations:['id', 'name', 'username', 'description']
};
const launcherFields = new Set(['packagePrefix', 'releaseShare', 'runtimeDir', 'dataDir', 'port',
  'keepVersions', 'healthTimeoutSeconds']);

function isVisible(path, kind) {
  if (kind === 'launcher') return path.length === 1 && launcherFields.has(path[0]);
  if (kind !== 'portal') return false;
  if (path[0] === 'connection') return path.length === 2 && path[1] === 'timeout';
  if (path[0] === 'portalAdmins') return path.length === 2 && typeof path[1] === 'number';
  if (typeof path[1] !== 'number') return false;
  if (path.length === 3) return Object.hasOwn(portalFields, path[0]) && portalFields[path[0]].includes(path[2]);
  return ['fileSignals', 'sftpSignals', 'ftpSignals'].includes(path[0]) &&
    path.length === 5 && path[2] === 'paths' && typeof path[3] === 'number' &&
    ['role', 'path', 'subfolders'].includes(path[4]);
}

function display(value, path, kind) {
  if (value === missing) return '(not set)';
  return isVisible(path, kind) ? JSON.stringify(value) : masked;
}

export function diffConfiguration(before, after, kind = 'portal') {
  const changes = [];
  function walk(oldValue, newValue, path, label) {
    if (JSON.stringify(oldValue) === JSON.stringify(newValue) && oldValue !== missing && newValue !== missing) return;
    const oldObject = oldValue !== missing && oldValue !== null && typeof oldValue === 'object';
    const newObject = newValue !== missing && newValue !== null && typeof newValue === 'object';
    if ((oldObject || newObject) && (oldValue === missing || newValue === missing ||
        (oldObject && newObject && Array.isArray(oldValue) === Array.isArray(newValue)))) {
      const oldEntries = oldObject ? oldValue : (Array.isArray(newValue) ? [] : {});
      const newEntries = newObject ? newValue : (Array.isArray(oldValue) ? [] : {});
      const array = Array.isArray(oldEntries) && Array.isArray(newEntries);
      const keys = new Set([...Object.keys(oldEntries), ...Object.keys(newEntries)]);
      for (const key of keys) {
        const part = array ? Number(key) : key;
        const item = newEntries[key] || oldEntries[key];
        const namedPortalItem = kind === 'portal' && ((path.length === 1 && Object.hasOwn(portalFields, path[0])) ||
          (path.length === 3 && ['fileSignals', 'sftpSignals', 'ftpSignals'].includes(path[0]) && path[2] === 'paths'));
        const name = array && namedPortalItem && item && typeof item === 'object' ? item.code || item.name || item.id || item.role : '';
        const nextLabel = array ? `${label}[${part + 1}${typeof name === 'string' && name ? `: ${name}` : ''}]`
          : `${label}${label ? '.' : ''}${part}`;
        walk(Object.hasOwn(oldEntries, key) ? oldEntries[key] : missing,
          Object.hasOwn(newEntries, key) ? newEntries[key] : missing, [...path, part], nextLabel);
      }
      if (keys.size) return;
    }
    changes.push({ setting: label || 'content', before: display(oldValue, path, kind), after: display(newValue, path, kind) });
  }
  walk(before, after, [], '');
  return changes;
}

function xmlValues(text) {
  const parser = new SaxesParser();
  const result = {};
  const stack = [];
  const counts = [{}];
  parser.on('opentag', node => {
    const siblings = counts.at(-1);
    siblings[node.name] = (siblings[node.name] || 0) + 1;
    stack.push(`${node.name}[${siblings[node.name]}]`);
    counts.push({});
    for (const [name, value] of Object.entries(node.attributes)) result[`${stack.join('/')}/@${name}`] = value;
  });
  parser.on('text', text => {
    if (text.trim()) {
      const key = `${stack.join('/')}/text()`;
      result[key] = (result[key] || '') + text;
    }
  });
  parser.on('closetag', () => { stack.pop(); counts.pop(); });
  parser.write(text).close();
  return result;
}

export function diffConfigurationFile(name, before, after) {
  if (before === after) return [];
  try {
    if (name.toLowerCase() === 'web.config') {
      const changes = diffConfiguration(xmlValues(before), xmlValues(after), 'xml');
      return changes.length ? changes : [{ setting:'File content', before:masked, after:masked }];
    }
    const kind = name.toLowerCase() === 'configuration.json' ? 'portal' : 'launcher';
    return diffConfiguration(JSON.parse(before.replace(/^\uFEFF/, '')), JSON.parse(after.replace(/^\uFEFF/, '')), kind);
  } catch {
    return [{ setting:'File content', before:masked, after:masked }];
  }
}

export function createConfigurationHistory(file, { now = Date.now } = {}) {
  let pending = Promise.resolve();
  const queue = operation => {
    const result = pending.then(operation);
    pending = result.then(() => undefined, () => undefined);
    return result;
  };
  async function load() {
    let entries;
    try { entries = JSON.parse(await readFile(file, 'utf8')); }
    catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
    if (!Array.isArray(entries) || entries.some(entry => !entry || typeof entry.when !== 'string' ||
        !Number.isFinite(Date.parse(entry.when)) || (entry.user !== null && typeof entry.user !== 'string') ||
        typeof entry.source !== 'string' || !Array.isArray(entry.changes) || entry.changes.some(change =>
          !change || typeof change.setting !== 'string' || typeof change.before !== 'string' || typeof change.after !== 'string'))) {
      throw new Error('Configuration history is invalid.');
    }
    return entries;
  }
  async function save(entries) {
    await mkdir(dirname(file), { recursive:true });
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, `${JSON.stringify(entries, null, 2)}\n`, { flag:'wx' });
      await rename(temporary, file);
    } finally {
      await rm(temporary, { force:true });
    }
  }
  const retained = entries => entries.filter(entry => Date.parse(entry.when) > now() - retention);
  return {
    record: ({ user, source, changes }) => queue(async () => {
      if (!changes.length) return;
      const entries = retained(await load());
      entries.unshift({ when:new Date(now()).toISOString(), user:user || null, source, changes });
      await save(entries);
    }),
    list: () => queue(async () => {
      const entries = await load();
      const current = retained(entries);
      if (current.length !== entries.length) await save(current);
      return current;
    }),
    purge: () => queue(async () => {
      const entries = await load();
      const current = retained(entries);
      if (current.length !== entries.length) await save(current);
    })
  };
}
