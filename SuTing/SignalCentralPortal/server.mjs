import express from 'express';
import { execFile } from 'node:child_process';
import { connect as connectSocket } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { userInfo } from 'node:os';
import { mkdir, opendir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createLocalAdminBoundary, getAuthenticatedAdUser } from './local-access.mjs';
import { createConfigurationHistory, diffConfiguration, diffConfigurationFile } from './configuration-history.mjs';
import { cacheContentName, createCacheUsage } from './cache-usage.mjs';
import { defaultFlowTypeId, defaultFlowTypes, validateFlowTypes } from './flow-types.mjs';
import { sqlQueryWriteError, validateConnectionSettings, validateFileImpersonations, validateFileSignals, validateFtpSignals, validateSftpSignals, validateSqlSignals } from './monitoring-settings.mjs';
import { inspectFileSignal, publicMonitoringResult, scanSignalPaths } from './file-monitoring.mjs';
import { openSftpAccess } from './sftp-access.mjs';
import { openFtpAccess } from './ftp-access.mjs';
import { registerAppUpdate, serveClient } from './app-update.mjs';
import { registerFileAdmin } from './file-admin.mjs';

// Node does all file access (folder scans, reading configuration.json, serving the page) on one small
// pool of worker threads, 4 by default. A path on a share or server that this machine cannot reach makes
// each access wait 20-60 s on Windows, so a few tiles pointing at such paths used to take every thread and
// the whole site stopped answering, admin page included. Give the pool more threads, cap how many of
// them monitoring may hold, and let screens that ask for the same signal at the same time share one check.
process.env.UV_THREADPOOL_SIZE ||= '16';

function createLimiter(limit) {
  let active = 0;
  const waiting = [];
  const next = () => {
    if (active >= limit || !waiting.length) return;
    active++;
    const { task, resolveTask, rejectTask } = waiting.shift();
    Promise.resolve().then(task).then(resolveTask, rejectTask).finally(() => { active--; next(); });
  };
  return task => new Promise((resolveTask, rejectTask) => { waiting.push({ task, resolveTask, rejectTask }); next(); });
}

function createSingleFlight() {
  const running = new Map();
  return (key, task) => {
    if (!running.has(key)) running.set(key, Promise.resolve().then(task).finally(() => running.delete(key)));
    return running.get(key);
  };
}

// Tells the browser when to ask again, so a result that is already old is not kept for a full interval.
function sendMonitoringResult(res, { statusCode, body, expiresInMs }) {
  if (expiresInMs !== undefined) res.set('X-Cache-Expires-In-Ms', String(expiresInMs));
  res.status(statusCode).json(body);
}

// identity: { type, code, hours } of the check, used for usage counts and saved cache contents.
function createMonitoringCache(now, usage) {
  const entries = new Map();
  const running = new Map();
  const maxBytes = 32 * 1024 * 1024;
  let bytes = 0;
  let generation = 0;
  const remove = key => {
    const entry = entries.get(key);
    if (entry) { bytes -= entry.size; entries.delete(key); }
  };
  const check = (identity, source, minutes, force, task) => {
    const key = createHash('sha256').update(source).digest('hex');
    const shared = running.get(key);
    if (shared) {
      shared.session.requests++;
      usage.count(identity, 'requests', 'sharedWaits');
      return shared.operation;
    }
    const entry = entries.get(key);
    if (!force && minutes > 0 && entry && now() - entry.time < minutes * 60000) {
      entries.delete(key);
      entries.set(key, entry);
      entry.session.requests++;
      usage.count(identity, 'requests', 'cacheHits');
      return Promise.resolve({ ...entry.value, expiresInMs:minutes * 60000 - (now() - entry.time) });
    }
    remove(key);
    usage.count(identity, 'requests', 'sourceChecks', ...(force ? ['manualRefreshes'] : []));
    const started = generation;
    const startedAt = now();
    // Requests answered by this check and by the cache entry it creates.
    const session = { requests:1 };
    const operation = Promise.resolve().then(task).then(({ input, ...result }) => {
      let cached = false;
      const finishedAt = now();
      if (started === generation && minutes > 0 && result.statusCode === 200) {
        const size = Buffer.byteLength(JSON.stringify(result));
        if (size <= maxBytes) {
          while (entries.size >= 500 || bytes + size > maxBytes) remove(entries.keys().next().value);
          entries.set(key, { identity, value:result, time:finishedAt, expires:finishedAt + minutes * 60000, size, session });
          bytes += size;
          cached = true;
        }
      }
      if (result.statusCode !== 200) usage.count(identity, 'errors');
      usage.writeContent(identity, {
        signal:identity.code, type:identity.type, timeWindowHours:identity.hours,
        checkStarted:new Date(startedAt).toISOString(), checkFinished:new Date(finishedAt).toISOString(),
        manualRefresh:force, cached, cacheExpires:cached ? new Date(finishedAt + minutes * 60000).toISOString() : null,
        input, statusCode:result.statusCode, result:result.body
      });
      return cached ? { ...result, expiresInMs:minutes * 60000 } : result;
    }, error => {
      usage.count(identity, 'errors');
      throw error;
    }).finally(() => { if (running.get(key)?.operation === operation) running.delete(key); });
    running.set(key, { identity, session, operation });
    return operation;
  };
  check.snapshot = () => ({ entries:[...entries.values()], bytes, checking:[...running.values()] });
  check.clear = () => { generation++; entries.clear(); running.clear(); bytes = 0; };
  return check;
}

// Folder and file checks on monitored paths: at most 4 at once, leaving the other threads free.
const monitoringFileAccess = createLimiter(4);
// SQL checks each start powershell.exe; many tiles on many screens must not start dozens at once.
const sqlProcesses = createLimiter(4);
// Each SFTP signal check opens its own SSH session; cap how many are open at once.
const sftpSessions = createLimiter(4);
const ftpSessions = createLimiter(4);

function validateConnection(connection) {
  if (!connection || typeof connection.server !== 'string' || !connection.server.trim() ||
      typeof connection.database !== 'string' || !connection.database.trim()) {
    return 'Server and database are required.';
  }
  if (!Number.isInteger(connection.timeout) || connection.timeout < 1 || connection.timeout > 120) {
    return 'Connection timeout must be between 1 and 120 seconds.';
  }
  return null;
}

function validateConnectionTimeout(connection) {
  if (!connection || !Number.isInteger(connection.timeout) || connection.timeout < 1 || connection.timeout > 120) {
    return 'Connection timeout must be between 1 and 120 seconds.';
  }
  return null;
}

function protectSecret(secret, platform) {
  if (platform !== 'win32') return Promise.reject(new Error('Credential storage requires Windows DPAPI and a Windows-hosted API.'));
  return new Promise((resolveSecret, rejectSecret) => {
    const script = "$ErrorActionPreference='Stop'; $value=[Console]::In.ReadToEnd(); ConvertTo-SecureString -String $value -AsPlainText -Force | ConvertFrom-SecureString";
    const child = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 10000, maxBuffer: 1024 * 1024, windowsHide: true
    }, (error, stdout, stderr) => {
      if (error) rejectSecret(new Error(stderr.trim() || 'Unable to protect a credential with Windows DPAPI.'));
      else resolveSecret(stdout.trim());
    });
    child.stdin.on('error', rejectSecret);
    child.stdin.end(secret);
  });
}

function unprotectSecret(secret, platform) {
  if (platform !== 'win32') return Promise.reject(new Error('Credential access requires Windows DPAPI and a Windows-hosted API.'));
  return new Promise((resolveSecret, rejectSecret) => {
    const script = "$ErrorActionPreference='Stop'; $value=[Console]::In.ReadToEnd(); $secure=ConvertTo-SecureString -String $value; $pointer=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure); try { [Console]::Out.Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer)) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }";
    const child = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 10000, maxBuffer: 1024 * 1024, windowsHide: true
    }, (error, stdout, stderr) => {
      if (error) rejectSecret(new Error(stderr.trim() || 'Unable to read a credential from Windows DPAPI.'));
      else resolveSecret(stdout);
    });
    child.stdin.on('error', rejectSecret);
    child.stdin.end(secret);
  });
}

function publicConnectionSettings(configuration) {
  const result = { ...configuration };
  if (Array.isArray(configuration.sqlConnections)) {
    result.sqlConnections = configuration.sqlConnections.map(({ _secret, ...item }) => ({ ...item, hasSecret: Boolean(_secret) }));
  }
  if (Array.isArray(configuration.sftpServers)) {
    result.sftpServers = configuration.sftpServers.map(({ _secret, ...item }) => ({ ...item, hasSecret: Boolean(_secret) }));
  }
  if (Array.isArray(configuration.ftpServers)) {
    result.ftpServers = configuration.ftpServers.map(({ _secret, ...item }) => ({ ...item, hasSecret: Boolean(_secret) }));
  }
  if (Array.isArray(configuration.fileImpersonations)) {
    result.fileImpersonations = configuration.fileImpersonations.map(({ _secret, ...item }) => ({ ...item, hasSecret: Boolean(_secret) }));
  }
  return result;
}

function validateStoredSqlConnection(connection) {
  const { sqlConnections } = publicConnectionSettings({ sqlConnections: [connection] });
  return validateConnectionSettings(sqlConnections, []);
}

export function substituteSqlSignalPlaceholders(query, frequency, overdue, hours = 24, now = Date.now()) {
  return query.replaceAll('{ExpectedFrequencyInMin}', String(frequency))
    .replaceAll('{OverdueWhenNothingInMin}', String(overdue))
    .replaceAll('{LastUTCTimeStamp}', new Date(now - hours * 3600000).toISOString());
}

// Import keeps this machine's saved connections and Portal Admin list. Imported references are
// re-pointed to the local connection with the same id, or else the same name; imported
// connections with no local match are added.
function keepLocalConnections(imported, local) {
  const kept = new Set();
  const added = [];
  const merge = (importedItems, localItems) => {
    const locals = (Array.isArray(localItems) ? localItems : []).map(({ _secret, ...item }) => {
      const copy = { ...item, hasSecret: Boolean(_secret), ...(_secret ? { protectedSecret: _secret } : {}) };
      kept.add(copy);
      return copy;
    });
    const nameOf = item => typeof item?.name === 'string' ? item.name.trim().toLowerCase() : '';
    const items = [...locals];
    const ids = new Map();
    for (const item of importedItems) {
      const match = locals.find(localItem => localItem.id === item?.id) ||
        (nameOf(item) && locals.find(localItem => nameOf(localItem) === nameOf(item)));
      if (match) {
        ids.set(item.id, match.id);
        continue;
      }
      items.push(item);
      if (nameOf(item)) added.push(item.name.trim());
    }
    return { items, ids };
  };
  const sql = merge(imported.sqlConnections, local.sqlConnections);
  const sftp = merge(imported.sftpServers, local.sftpServers);
  const ftp = merge(imported.ftpServers, local.ftpServers);
  const files = merge(imported.fileImpersonations, local.fileImpersonations);
  const remap = (ids, value) => typeof value === 'string' && ids.has(value) ? ids.get(value) : value;
  const { portalAdmins: _importedPortalAdmins, ...configuration } = imported;
  return {
    kept,
    added,
    configuration: {
      ...configuration,
      sqlConnections: sql.items,
      sftpServers: sftp.items,
      ftpServers: ftp.items,
      fileImpersonations: files.items,
      flowChecks: configuration.flowChecks.map(check => {
        if (!check?.connectionId && !check?.impersonationId) return check;
        return {
          ...check,
          ...(check.connectionId ? { connectionId: remap(sql.ids, check.connectionId) } : {}),
          ...(check.impersonationId ? { impersonationId: remap(files.ids, check.impersonationId) } : {})
        };
      }),
      sqlSignals: configuration.sqlSignals.map(signal => signal?.connectionId ? { ...signal, connectionId: remap(sql.ids, signal.connectionId) } : signal),
      fileSignals: configuration.fileSignals.map(signal => signal?.impersonationId ? { ...signal, impersonationId: remap(files.ids, signal.impersonationId) } : signal),
      sftpSignals: configuration.sftpSignals.map(signal => signal?.sftpServerId ? { ...signal, sftpServerId: remap(sftp.ids, signal.sftpServerId) } : signal),
      ftpSignals: configuration.ftpSignals.map(signal => signal?.ftpServerId ? { ...signal, ftpServerId: remap(ftp.ids, signal.ftpServerId) } : signal)
    }
  };
}

// First new or changed query that writes to a physical table; unchanged saved queries are not rechecked.
function newSqlWriteError(items, savedItems) {
  const saved = new Map();
  for (const item of savedItems || []) saved.set(item?.query, (saved.get(item?.query) || 0) + 1);
  for (const item of items) {
    const remaining = saved.get(item.query) || 0;
    if (remaining) { saved.set(item.query, remaining - 1); continue; }
    const error = sqlQueryWriteError(item.query);
    if (error) return { item, error };
  }
  return null;
}

function migrateSqlSignal(signal) {
  if (!signal || typeof signal !== 'object' || signal.query !== undefined || typeof signal.procedure !== 'string') return signal;
  const { procedure, ...rest } = signal;
  const name = procedure.trim().replaceAll("'", "''").replaceAll('{', "' + NCHAR(123) + N'").replaceAll('}', "' + NCHAR(125) + N'");
  return { ...rest, query: name ? `DECLARE @__signalProcedure nvarchar(500) = N'${name}';\nEXEC @__signalProcedure @ExpectedFrequencyInMin = {ExpectedFrequencyInMin}, @OverdueWhenNothingInMin = {OverdueWhenNothingInMin};` : '' };
}

export function firstFlowQueryTable(query) {
  const tokens = [];
  const pattern = /--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|\[(?:\]\]|[^\]])*\]|"(?:[^"]|"")*"|[\p{L}_@#$][\p{L}\p{N}_@#$]*|[^\s]/gu;
  for (const match of query.matchAll(pattern)) {
    const text = match[0];
    if (text.startsWith('--') || text.startsWith('/*')) continue;
    if (text.startsWith("'")) tokens.push({ type: 'literal', text });
    else if (text.startsWith('[') || text.startsWith('"')) tokens.push({ type: 'identifier', text });
    else if (/^[\p{L}_@#$]/u.test(text)) tokens.push({ type: 'word', text });
    else tokens.push({ type: 'punctuation', text });
  }
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].type !== 'word' || tokens[i].text.toLowerCase() !== 'from') continue;
    const parts = [];
    let j = i + 1;
    while (j < tokens.length && (tokens[j].type === 'word' || tokens[j].type === 'identifier')) {
      parts.push(tokens[j].text);
      j++;
      if (tokens[j]?.text !== '.') break;
      if (tokens[j + 1]?.type !== 'word' && tokens[j + 1]?.type !== 'identifier') break;
      parts.push('.');
      j++;
    }
    if (parts.length && tokens[j]?.text !== '(') return parts.join('');
  }
  return null;
}

function validResultTables(resultSets) {
  return Array.isArray(resultSets) && resultSets.every(set => set &&
      Array.isArray(set.columns) && set.columns.every(column => typeof column === 'string') &&
      Array.isArray(set.rows) && set.rows.every(row => Array.isArray(row) && row.length === set.columns.length &&
        row.every(cell => cell === null || typeof cell === 'string')));
}

function validResultSets(result) {
  return typeof result?.hasRecords === 'boolean' &&
    validResultTables(result.resultSets) &&
    result.hasRecords === result.resultSets.some(set => set.rows.length > 0);
}

function drilldownTable(column) {
  if (typeof column !== 'string' || column.length <= 2 || !/id$/i.test(column)) return null;
  const prefixes = /^signalxmlid$/i.test(column) ? ['fbit'] : ['ff', 'lu', 'fbit', 'fs'];
  const tables = prefixes.map(prefix => `${prefix}${column.slice(0, -2)}`).filter(table => table.length <= 128);
  return tables.length ? tables : null;
}

async function flowFileExists(folder, fileName, impersonatedExists = null) {
  if (typeof folder !== 'string' || !folder.trim()) throw new Error('The file check network path is not configured.');
  if (typeof fileName !== 'string' || !fileName.trim()) throw new Error('The query did not return a file name in the first column.');
  const name = fileName.trim();
  if (/[\\/:]/.test(name) || name === '.' || name === '..') throw new Error(`The returned file name "${name}" is not a plain file name.`);
  const filePath = join(folder.trim(), name);
  if (impersonatedExists) return { found: await impersonatedExists(folder.trim(), name), filePath };
  const directory = await stat(folder.trim()).catch(error => {
    throw new Error(`Unable to access network path "${folder.trim()}": ${error.message}`);
  });
  if (!directory.isDirectory()) throw new Error(`Network path "${folder.trim()}" is not a folder.`);
  try {
    return { found: (await stat(filePath)).isFile(), filePath };
  } catch (error) {
    if (error.code === 'ENOENT') return { found: false, filePath };
    throw new Error(`Unable to check file "${name}": ${error.message}`);
  }
}

async function monitorFolder(path) {
  try {
    let fileCount = 0;
    let earliest = null;
    const directory = await opendir(path.value);
    for await (const entry of directory) {
      if (!entry.isFile()) continue;
      const file = await stat(join(path.value, entry.name));
      if (!file.isFile()) throw new Error('A file changed during folder monitoring.');
      if (!Number.isFinite(file.birthtimeMs)) throw new Error('A file has an invalid creation time.');
      fileCount++;
      if (earliest === null || file.birthtimeMs < earliest) earliest = file.birthtimeMs;
    }
    return { name: path.name, path: path.value, threshold: path.threshold, fileCount, earliestCreated: earliest === null ? null : new Date(earliest).toISOString(), error: null };
  } catch (error) {
    console.error(`Failed to monitor folder "${path.name}":`, error.message);
    return { name: path.name, path: path.value, threshold: path.threshold, fileCount: null, earliestCreated: null, error: 'Unable to read folder or file details. Check that the path is available and the API account has access.' };
  }
}

function runSqlOperation(connection, operation, parameters = {}) {
  return sqlProcesses(() => new Promise((resolveOperation, rejectOperation) => {
    const child = execFile('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', fileURLToPath(new URL('./sql-server.ps1', import.meta.url))
    ], { timeout: (connection.timeout * 2 + 10) * 1000, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        rejectOperation(new Error(error.killed ? 'SQL Server operation timed out.' : stderr.trim() || error.message));
      } else {
        resolveOperation(stdout);
      }
    });
    child.stdin.on('error', rejectOperation);
    child.stdin.end(JSON.stringify({
      server: connection.server.trim(),
      database: connection.database.trim(),
      timeout: connection.timeout,
      operation,
      ...parameters
    }));
  }));
}

function runImpersonatedFileOperation(credentials, operation, path, options = {}) {
  return new Promise((resolveOperation, rejectOperation) => {
    const child = execFile('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', fileURLToPath(new URL('./file-impersonation.ps1', import.meta.url))
    ], { timeout: 120000, maxBuffer: 64 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      if (error) return rejectOperation(new Error(error.killed ? 'File access timed out.' : stderr.trim() || error.message));
      try { resolveOperation(JSON.parse(stdout)); }
      catch (parseError) { rejectOperation(new Error(`Invalid file helper response: ${parseError.message}`)); }
    });
    child.stdin.on('error', rejectOperation);
    child.stdin.end(JSON.stringify({ ...credentials, operation, path, ...options }));
  });
}

export function createApp({
  // Under the launcher each version runs from its own folder, so keep the configuration in
  // APP_DATA_DIR (shared by all versions) unless SIGNAL_CONFIG_PATH is set explicitly.
  configurationFile = process.env.SIGNAL_CONFIG_PATH ||
    (process.env.APP_DATA_DIR && join(process.env.APP_DATA_DIR, 'configuration.json')) ||
    fileURLToPath(new URL('./data/configuration.json', import.meta.url)),
  configurationHistoryFile = join(dirname(configurationFile), 'configuration-history.json'),
  historyNow = Date.now,
  sqlOperation = runSqlOperation,
  fileOperation = runImpersonatedFileOperation,
  sftpAccess = openSftpAccess,
  ftpAccess = openFtpAccess,
  platform = process.platform,
  presenceNow = Date.now,
  monitoringNow = Date.now,
  // false: API only (dev mode mounts Vite instead of the built dist folder).
  client = true
} = {}) {
const app = express();
const sharedCheck = createSingleFlight();
const cacheUsage = createCacheUsage(dirname(configurationFile), { now:monitoringNow });
const cachedMonitoringCheck = createMonitoringCache(monitoringNow, cacheUsage);
const connectedUsers = new Map();
const configurationHistory = createConfigurationHistory(configurationHistoryFile, { now:historyNow });
const historyTimer = setInterval(() => {
  configurationHistory.purge().catch(error => console.error('Failed to purge configuration history:', error.message));
  cacheUsage.purge().catch(error => console.error('Failed to purge cache usage:', error.message));
}, 60 * 60 * 1000);
historyTimer.unref();
setInterval(() => {
  cacheUsage.flush().catch(error => console.error('Failed to write cache usage data:', error.message));
}, 60 * 1000).unref();
app.locals.flushCacheUsage = () => cacheUsage.flush();
async function recordHistory(req, source, changes) {
  try {
    await configurationHistory.record({ user:getAuthenticatedAdUser(req), source, changes:changes() });
    return undefined;
  } catch (error) {
    console.error('Failed to record configuration history:', error.message);
    return 'The change was saved, but configuration history could not be recorded. Contact an administrator.';
  }
}
const presenceLifetime = 120000;
const pruneConnectedUsers = now => {
  for (const [key, user] of connectedUsers) {
    if (now - user.seenAt < presenceLifetime) break;
    connectedUsers.delete(key);
  }
};
const drilldownKey = randomBytes(32);
const drilldownSignature = (index, check, column, value, expires) =>
  createHmac('sha256', drilldownKey).update(JSON.stringify([index, check, column, value, expires])).digest('base64url');
const signDrilldownCells = (resultSets, index, check, expires) => resultSets.map(set => {
  if (!set.columns.some(drilldownTable)) return set;
  return { ...set, drilldowns: set.rows.map(row => row.map((value, i) =>
    value !== null && drilldownTable(set.columns[i])
      ? `${expires}.${drilldownSignature(index, check, set.columns[i], value, expires)}` : null)) };
});
app.post('/api/presence', (req, res) => {
  const now = presenceNow();
  pruneConnectedUsers(now);
  const identity = getAuthenticatedAdUser(req);
  const key = identity.toLowerCase();
  connectedUsers.delete(key);
  connectedUsers.set(key, { identity: identity || null, seenAt: now });
  res.set('Cache-Control', 'no-store').status(204).end();
});
const adminBoundary = createLocalAdminBoundary(configurationFile);
app.use(adminBoundary);
app.use(express.json({ limit: '10mb' }));
app.use((error, _req, res, next) => {
  if (error.type === 'entity.too.large') {
    return res.status(413).json({ success: false, message: 'Configuration request exceeds the 10 MiB limit.' });
  }
  next(error);
});

let configurationWrite = Promise.resolve();
app.use((req, res, next) => {
  const path = req.path.toLowerCase().replace(/\/+$/, '');
  if (!((req.method === 'POST' && ['/api/admin/configuration', '/api/admin/portal-admins'].includes(path)) ||
      (req.method === 'PUT' && path === '/api/admin/files/content'))) return next();
  const previous = configurationWrite;
  let release;
  configurationWrite = new Promise(resolve => { release = resolve; });
  previous.then(() => {
    if (res.destroyed) return release();
    let released = false;
    const done = () => { if (!released) { released = true; release(); } };
    const end = res.end;
    res.end = function (...args) {
      try { return end.apply(this, args); }
      finally { done(); }
    };
    adminBoundary(req, res, next);
  });
});

app.get('/api/admin/configuration-history', async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  try { res.json({ entries:await configurationHistory.list() }); }
  catch (error) {
    console.error('Failed to load configuration history:', error.message);
    res.status(500).json({ message:'Unable to load configuration history.' });
  }
});

app.get('/api/admin/cache-usage', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const days = Number(req.query.days ?? 1);
  if (![1, 7, 30].includes(days)) return res.status(400).json({ message:'Invalid cache usage period.' });
  try {
    const { entries, bytes, checking } = cachedMonitoringCheck.snapshot();
    const live = new Map(entries.map(entry => [cacheContentName(entry.identity), entry]));
    const inProgress = new Map(checking.map(run => [cacheContentName(run.identity), run.session]));
    const files = await cacheUsage.contentFiles();
    const configuration = await readConfiguration();
    const uncached = new Set(Object.entries({ sql:'sqlSignals', file:'fileSignals', sftp:'sftpSignals', ftp:'ftpSignals' })
      .flatMap(([type, list]) => (configuration[list] || []).filter(signal => !(signal?.autoRefresh > 0))
        .map(signal => JSON.stringify([type, signal?.code]))));
    const rows = cacheUsage.summary(days).map(row => {
      const name = cacheContentName(row);
      const entry = live.get(name);
      const session = inProgress.get(name) ?? (entry && entry.expires > monitoringNow() ? entry.session : null);
      return { ...row,
        // Requests of the current cache entry; null when the signal is not cached at all.
        currentRequests:uncached.has(JSON.stringify([row.type, row.code])) ? null : session?.requests ?? 0,
        trend:cacheUsage.trend(row, days),
        cached:entry ? { created:new Date(entry.time).toISOString(), expires:new Date(entry.expires).toISOString(),
          expired:entry.expires <= monitoringNow(), size:entry.size } : null,
        contentFile:files.has(name) ? `cache-content/${name}` : null };
    });
    res.json({ saveContent:cacheUsage.saveContent(), entries:entries.length, bytes, rows });
  } catch (error) {
    console.error('Failed to load cache usage:', error.message);
    res.status(500).json({ message:'Unable to load cache usage.' });
  }
});

// Chart data for one row, loaded only when an administrator opens it. It never runs a source check.
app.get('/api/admin/cache-usage/detail', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const days = Number(req.query.days ?? 1);
  const hours = Number(req.query.hours);
  const { type, code } = req.query;
  if (![1, 7, 30].includes(days) || !Number.isInteger(hours) || typeof type !== 'string' || typeof code !== 'string') {
    return res.status(400).json({ message:'Invalid cache usage request.' });
  }
  res.json(cacheUsage.detail({ type, code, hours }, days));
});

app.post('/api/admin/cache-usage/settings', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const saveContent = req.body?.saveContent;
  if (typeof saveContent !== 'boolean') return res.status(400).json({ message:'saveContent must be true or false.' });
  try {
    const changed = await cacheUsage.setSaveContent(saveContent);
    const historyWarning = await recordHistory(req, 'Cache usage', () => changed
      ? [{ setting:'Save cache contents', before:String(!saveContent), after:String(saveContent) }] : []);
    res.json({ saveContent, ...(historyWarning ? { historyWarning } : {}) });
  } catch (error) {
    console.error('Failed to save the cache usage setting:', error.message);
    res.status(500).json({ message:'Unable to save the cache usage setting.' });
  }
});

app.get('/api/admin/connected-users', (_req, res) => {
  pruneConnectedUsers(presenceNow());
  const users = [...connectedUsers.values()]
    .map(({ identity, seenAt }) => ({ identity, lastSeen: new Date(seenAt).toISOString() }))
    .sort((a, b) => a.identity === null ? 1 : b.identity === null ? -1 : a.identity.localeCompare(b.identity));
  res.set('Cache-Control', 'no-store').json({ users });
});

async function readConfiguration() {
  try {
    const configuration = JSON.parse(await readFile(configurationFile, 'utf8'));
    if (configuration.connection) configuration.connection = { timeout: configuration.connection.timeout };
    if (configuration.fileSignals === undefined) configuration.fileSignals = [];
    if (configuration.flowChecks === undefined) configuration.flowChecks = [];
    if (configuration.flowTypes === undefined) configuration.flowTypes = defaultFlowTypes();
    if (Array.isArray(configuration.sqlSignals)) configuration.sqlSignals = configuration.sqlSignals.map(migrateSqlSignal);
    if (Array.isArray(configuration.flowChecks)) {
      configuration.flowChecks = configuration.flowChecks.map(check => {
        if (!check) return check;
        let connectionId = check.connectionId;
        if ((!connectionId || typeof connectionId !== 'string') && Array.isArray(configuration.sqlConnections)) {
          const match = configuration.sqlConnections.find(connection =>
            connection.server === check.server && connection.database === check.database);
          connectionId = match?.id || '';
        }
        return {
          ...check,
          ...(connectionId ? { connectionId } : {}),
          enabled: check.enabled === undefined ? true : check.enabled,
          checkFileExists: check.checkFileExists === undefined ? false : check.checkFileExists,
          filePath: check.filePath === undefined ? '' : check.filePath
        };
      });
    }
    if (Array.isArray(configuration.paths)) {
      configuration.paths = configuration.paths.map(path => path && ({
        ...path, monitoring: path.monitoring === undefined ? true : path.monitoring,
        signalType: path.signalType === undefined ? 'SFCCOM' : path.signalType,
        threshold: path.threshold === undefined ? 100 : path.threshold
      }));
    }
    return configuration;
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { connection: { timeout: 30 }, paths: [], flowChecks: [], flowTypes:defaultFlowTypes(), fileSignals: [] };
    }
    throw error;
  }
}

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});

app.post('/api/admin/portal-admins', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const users = req.body?.portalAdmins;
  if (!Array.isArray(users) || users.some(user =>
    typeof user !== 'string' || !user.trim() || user.trim().length > 200)) {
    return res.status(400).json({ success:false, message:'Portal Admin entries must be AD usernames or DOMAIN\\User values of up to 200 characters.' });
  }
  const portalAdmins = [...new Map(users.map(user => [user.trim().toLowerCase(), user.trim()])).values()];
  let configuration;
  try {
    const contents = await readFile(configurationFile, 'utf8');
    configuration = JSON.parse(contents);
    if (!configuration || typeof configuration !== 'object' || Array.isArray(configuration)) {
      return res.status(500).json({ success:false, message:'Saved configuration must be a JSON object.' });
    }
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error('Failed to read configuration for Portal Admin update:', error.message);
      return res.status(500).json({ success:false, message:`Unable to read saved configuration: ${error.message}` });
    }
    configuration = {};
  }
  const previousPortalAdmins = configuration.portalAdmins || [];
  configuration.portalAdmins = portalAdmins;
  const temporaryFile = `${configurationFile}.${randomUUID()}.tmp`;
  try {
    await mkdir(dirname(configurationFile), { recursive: true });
    await writeFile(temporaryFile, `${JSON.stringify(configuration, null, 2)}\n`, { flag: 'wx' });
    await rename(temporaryFile, configurationFile);
    const persistedConfiguration = JSON.parse(await readFile(configurationFile, 'utf8'));
    if (!Array.isArray(persistedConfiguration.portalAdmins) ||
        JSON.stringify(persistedConfiguration.portalAdmins) !== JSON.stringify(portalAdmins)) {
      throw new Error('Portal Admin users could not be verified after saving.');
    }
    const historyWarning = await recordHistory(req, 'Portal Admin accounts',
      () => diffConfiguration({ portalAdmins:previousPortalAdmins }, { portalAdmins }));
    res.json({ success:true, portalAdmins:persistedConfiguration.portalAdmins, ...(historyWarning ? { historyWarning } : {}) });
  } catch (error) {
    console.error('Failed to save Portal Admin users:', error.message);
    res.status(500).json({ success:false, message:`Unable to save Portal Admin users: ${error.message}` });
  } finally {
    try {
      await rm(temporaryFile, { force:true });
    } catch (error) {
      console.error('Failed to clean up temporary Portal Admin configuration:', error.message);
    }
  }
});

registerAppUpdate(app);
registerFileAdmin(app, {
  dataDir: dirname(configurationFile), appDir: fileURLToPath(new URL('.', import.meta.url)),
  shouldAuditFile: path => ['configuration.json', 'config.signalcentral.json', 'web.config'].includes(path.split('/').pop().toLowerCase()),
  onFileSaved: (req, root, path, before, after) => {
    const name = path.split('/').pop();
    if (root === 'data' && resolve(dirname(configurationFile), path) === resolve(configurationFile)) cachedMonitoringCheck.clear();
    return recordHistory(req, `Files: ${root}/${path}`, () => diffConfigurationFile(name, before, after));
  }
});

app.get('/api/admin/runtime-user', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const { username } = userInfo();
    if (typeof username !== 'string' || !username.trim()) throw new Error('The operating system returned an empty username.');
    res.json({ username });
  } catch (error) {
    console.error('Unable to determine the API process user:', error.message);
    res.status(500).json({ message: 'Unable to determine the API process user.' });
  }
});

app.post('/api/flow-checking', async (req, res) => {
  const serialNumber = req.body?.serialNumber;
  if (typeof serialNumber !== 'string' || !serialNumber.trim()) {
    return res.status(400).json({ message: 'Enter a Serial Number.' });
  }
  try {
    const { flowChecks, flowTypes, sqlConnections = [], fileImpersonations = [], connection } = await readConfiguration();
    if (!Array.isArray(flowChecks)) throw new Error('Saved flow checks are invalid.');
    const typeError = validateFlowTypes(flowTypes, flowChecks);
    if (typeError) throw new Error(typeError);
    const flowTypeId = req.body.flowTypeId ?? flowTypes[0]?.id;
    if (typeof flowTypeId !== 'string' || !flowTypes.some(type => type.id === flowTypeId)) {
      return res.status(400).json({ message:'Select an existing flow type.' });
    }
    if (flowChecks.some(check => check && typeof check.enabled !== 'boolean')) throw new Error('Saved flow check enable settings are invalid.');
    const enabledChecks = flowChecks.map((check, index) => ({ check, index })).filter(entry =>
      entry.check?.enabled !== false && (entry.check?.flowTypeId ?? defaultFlowTypeId) === flowTypeId);
    const runCheck = async (check, index) => {
      const name = typeof check?.name === 'string' ? check.name : 'Invalid flow check';
      try {
        if (!check || ['name', 'query'].some(field => typeof check[field] !== 'string' || !check[field].trim())) {
          throw new Error('This flow check requires a name, SQL Server connection and query.');
        }
        if (!check.connectionId && (!check.server || !check.database)) {
          throw new Error('This flow check requires a name, SQL Server connection and query.');
        }
        if (platform !== 'win32') throw new Error('Windows hosting is required to execute flow checks.');
        const selectedConnection = sqlConnections.find(connection => connection.id === check.connectionId);
        if (!selectedConnection && check.connectionId) throw new Error('The selected SQL Server connection no longer exists.');
        if (!selectedConnection && (!check.server || !check.database)) throw new Error('This flow check has no SQL Server connection selected.');
        const settings = selectedConnection || { server:check.server, database:check.database, timeout:connection?.timeout ?? 30 };
        const validationError = selectedConnection ? validateStoredSqlConnection(selectedConnection) : validateConnection(settings);
        if (validationError) throw new Error(validationError);
        let password = '';
        if (selectedConnection?.authentication === 'SQL account' || (selectedConnection?.authentication === 'Windows (service account)' && selectedConnection.username?.trim())) {
          if (!selectedConnection._secret) throw new Error('The saved SQL Server connection has no password.');
          password = await sqlProcesses(() => unprotectSecret(selectedConnection._secret, platform));
        }
        const fileCheck = check.checkFileExists === true;
        const flowOptions = selectedConnection
          ? { authentication:selectedConnection.authentication, username:selectedConnection.username, password, query:check.query, serialNumber:serialNumber.trim(), includeRows:!fileCheck }
          : { query:check.query, serialNumber:serialNumber.trim(), includeRows:!fileCheck };
        const result = JSON.parse(await sqlOperation(settings, 'flow', flowOptions));
        if (typeof result.hasRecords !== 'boolean') throw new Error('SQL Server returned an invalid flow result.');
        if (!fileCheck) {
          if (!validResultSets(result)) {
            throw new Error('SQL Server returned invalid flow result rows.');
          }
          const expires = Date.now() + 30 * 60 * 1000;
          const resultSets = signDrilldownCells(result.resultSets, index, check, expires);
          const source = firstFlowQueryTable(check.query) || 'the SQL query';
          return { name, hasRecords: result.hasRecords, error: null, resultSets, source, ...(result.hasRecords ? { checkIndex: index } : {}) };
        }
        if (typeof check.filePath !== 'string' || !check.filePath.trim()) throw new Error('The file check network path is not configured.');
        if (!result.hasRecords) {
          return { name, hasRecords: false, error: null, source: check.filePath };
        }
        let impersonatedExists = null;
        if (check.impersonationId) {
          const account = fileImpersonations.find(item => item.id === check.impersonationId);
          if (!account) throw new Error('The selected file-based impersonation no longer exists.');
          if (!account._secret) throw new Error(`The file-based impersonation "${account.name}" has no saved password.`);
          const credentials = { username:account.username, password:await unprotectSecret(account._secret, platform) };
          impersonatedExists = async (folder, fileName) => {
            const response = await fileOperation(credentials, 'exists', folder, { name:fileName });
            if (typeof response?.found !== 'boolean') throw new Error('Invalid file check response.');
            return response.found;
          };
        }
        const file = await monitoringFileAccess(() => flowFileExists(check.filePath, result.firstValue, impersonatedExists));
        return { name, hasRecords: file.found, error: null, ...(file.found ? { filePath: file.filePath } : { source: file.filePath }) };
      } catch (error) {
        console.error(`Flow check "${name}" failed:`, error.message);
        return { name, hasRecords: null, error: error.message };
      }
    };
    const results = new Array(enabledChecks.length);
    let nextIndex = 0;
    const runChecks = async () => {
      while (nextIndex < enabledChecks.length) {
        const index = nextIndex++;
        const entry = enabledChecks[index];
        results[index] = await runCheck(entry.check, entry.index);
      }
    };
    await Promise.all(Array.from({ length: Math.min(5, enabledChecks.length) }, () => runChecks()));
    res.set('Cache-Control', 'no-store').json({ serialNumber: serialNumber.trim(), results });
  } catch (error) {
    console.error('Unable to run flow checking:', error.message);
    res.status(500).json({ message: 'Unable to load flow checking configuration.' });
  }
});

app.get('/api/flow-types', async (_req, res) => {
  try {
    const { flowTypes, flowChecks } = await readConfiguration();
    const error = validateFlowTypes(flowTypes, flowChecks);
    if (error) throw new Error(error);
    res.set('Cache-Control', 'no-store').json(flowTypes);
  } catch (error) {
    console.error('Unable to load flow types:', error.message);
    res.status(500).json({ message:'Unable to load flow types.' });
  }
});

app.post('/api/flow-checking/drilldown', async (req, res) => {
  const { index, column, value, token } = req.body || {};
  const tables = drilldownTable(column);
  const match = typeof token === 'string' && /^(\d{13})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!Number.isSafeInteger(index) || index < 0 || !tables || typeof value !== 'string' || !match) {
    return res.status(400).json({ message: 'Invalid drill-down request.' });
  }
  try {
    const { flowChecks, sqlConnections = [], connection } = await readConfiguration();
    const check = Array.isArray(flowChecks) ? flowChecks[index] : null;
    const expires = Number(match[1]);
    if (!check || !check.enabled || check.checkFileExists || expires < Date.now()) {
      return res.status(400).json({ message: 'This result has expired or its configuration has changed. Run the search again.' });
    }
    const actual = Buffer.from(match[2], 'base64url');
    const expected = Buffer.from(drilldownSignature(index, check, column, value, expires), 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
      return res.status(400).json({ message: 'Invalid drill-down request or changed configuration. Run the search again.' });
    }
    if (platform !== 'win32') throw new Error('Windows hosting is required to execute flow checks.');
    const selectedConnection = sqlConnections.find(connection => connection.id === check.connectionId);
    if (!selectedConnection && check.connectionId) throw new Error('The selected SQL Server connection no longer exists.');
    if (!selectedConnection && (!check.server || !check.database)) throw new Error('This flow check has no SQL Server connection selected.');
    const settings = selectedConnection || { server:check.server, database:check.database, timeout:connection?.timeout ?? 30 };
    const validationError = selectedConnection ? validateStoredSqlConnection(selectedConnection) : validateConnection(settings);
    if (validationError) throw new Error(validationError);
    let password = '';
    if (selectedConnection?.authentication === 'SQL account' || (selectedConnection?.authentication === 'Windows (service account)' && selectedConnection.username?.trim())) {
      if (!selectedConnection._secret) throw new Error('The saved SQL Server connection has no password.');
      password = await sqlProcesses(() => unprotectSecret(selectedConnection._secret, platform));
    }
    const sqlOptions = selectedConnection
      ? { authentication:selectedConnection.authentication, username:selectedConnection.username || '', password }
      : {};
    const errors = [];
    for (const table of tables) {
      let output;
      try {
        output = await sqlOperation(settings, 'drilldown', { ...sqlOptions, table, value });
      } catch (error) {
        console.error(`Flow drill-down lookup in "${table}" failed:`, error.message);
        errors.push(`${table}: ${error.message}`);
        continue;
      }
      const result = JSON.parse(output);
      if (!validResultSets(result)) throw new Error('SQL Server returned invalid drill-down result rows.');
      return res.set('Cache-Control', 'no-store').json({ table, resultSets: signDrilldownCells(result.resultSets, index, check, expires) });
    }
    throw new Error(`Unable to retrieve related records. ${errors.join(' | ')}`);
  } catch (error) {
    console.error('Flow drill-down failed:', error.message);
    res.status(500).json({ message: error.message });
  }
});

app.post('/api/admin/test-connection', async (req, res) => {
  const { server, database, timeout = 30 } = req.body || {};
  const validationError = validateConnection({ server, database, timeout });
  if (validationError) {
    return res.status(400).json({ success: false, message: validationError });
  }
  if (platform !== 'win32') {
    return res.status(501).json({ success: false, message: 'Windows authentication requires the API to run on Windows.' });
  }
  try {
    await runSqlOperation({ server, database, timeout }, 'test');
    res.json({ success: true, message: 'Connection successful.' });
  } catch (error) {
    console.error('SQL Server connection test failed:', error.message);
    res.status(502).json({ success: false, message: error.message });
  }
});

// Resolves a staged (possibly unsaved) SQL connection from the admin page. A blank password
// falls back to the saved encrypted one. Returns { status, message } when the request is unusable.
async function stagedSqlConnection(body) {
  const { id, server, database, timeout = 30, authentication, username = '', password = '', requiresPassword } = body || {};
  const validationError = validateConnection({ server, database, timeout });
  if (validationError) return { status: 400, message: validationError };
  if (!['Windows (service account)', 'SQL account'].includes(authentication) ||
      typeof username !== 'string' || typeof password !== 'string' ||
      (authentication === 'SQL account' && !username.trim())) {
    return { status: 400, message: 'Provide a valid authentication method and its required credentials.' };
  }
  if (platform !== 'win32') return { status: 501, message: 'SQL Server connections require the API to run on Windows.' };
  let secret = password;
  if ((authentication === 'SQL account' || (authentication === 'Windows (service account)' && username.trim())) && !secret) {
    if (requiresPassword) return { status: 400, message: 'Enter the imported SQL or Windows password for this connection.' };
    const saved = await readConfiguration();
    const item = (saved.sqlConnections || []).find(connection => connection.id === id);
    if (!item?._secret) return { status: 400, message: 'Enter the SQL or Windows authentication password for this connection.' };
    secret = await unprotectSecret(item._secret, platform);
  }
  return { connection: { server, database, timeout }, credentials: { authentication, username, password: secret } };
}

// The first result table must contain one Status and one ErrorMessage column; returns null otherwise.
function sqlSignalStatus(resultSets) {
  const first = resultSets[0];
  const statusColumns = first ? first.columns.flatMap((column, index) => column.toLowerCase() === 'status' ? [index] : []) : [];
  const messageColumns = first ? first.columns.flatMap((column, index) => column.toLowerCase() === 'errormessage' ? [index] : []) : [];
  const status = first?.rows[0]?.[statusColumns[0]];
  if (statusColumns.length !== 1 || messageColumns.length !== 1 ||
      typeof status !== 'string' || !['OK', 'Failed', 'Overdue', 'Unknown'].includes(status.trim())) return null;
  return { status: status.trim(), errorMessage: first.rows[0][messageColumns[0]] };
}

app.post('/api/admin/test-sql-connection', async (req, res) => {
  try {
    const staged = await stagedSqlConnection(req.body);
    if (staged.message) return res.status(staged.status).json({ success: false, message: staged.message });
    await sqlOperation(staged.connection, 'test', staged.credentials);
    res.json({ success: true, message: 'Connection successful.' });
  } catch (error) {
    console.error('SQL Server connection test failed:', error.message);
    res.status(502).json({ success: false, message: error.message });
  }
});

app.post('/api/admin/run-sql-signal-query', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const { connection, query, frequency, overdue } = req.body || {};
  if (typeof query !== 'string' || !query.trim() || query.length > 1000000) {
    return res.status(400).json({ success: false, message: 'Enter a SQL query to run.' });
  }
  if (![frequency, overdue].every(value => Number.isInteger(value) && value >= 0)) {
    return res.status(400).json({ success: false, message: 'Expected frequency and overdue minutes must be whole numbers of zero or more.' });
  }
  const writeError = sqlQueryWriteError(query);
  if (writeError) return res.status(400).json({ success: false, message: writeError });
  try {
    const staged = await stagedSqlConnection(connection);
    if (staged.message) return res.status(staged.status).json({ success: false, message: staged.message });
    const output = await sqlOperation(staged.connection, 'monitoring-query', {
      ...staged.credentials, query: substituteSqlSignalPlaceholders(query, frequency, overdue)
    });
    const result = JSON.parse(output);
    if (!validResultTables(result?.resultSets)) throw new Error('The query returned invalid result tables.');
    const status = sqlSignalStatus(result.resultSets);
    res.json({ success: true, ...(status || { warning: 'The first result table must contain a row with one valid Status (OK, Failed, Overdue or Unknown) and one ErrorMessage column.' }),
      resultSets: result.resultSets, checkedAt: new Date().toISOString() });
  } catch (error) {
    console.error('SQL Server signal query test failed:', error.message);
    res.status(502).json({ success: false, message: error.message });
  }
});

app.post('/api/admin/run-flow-query', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const { connection, query, serialNumber } = req.body || {};
  if (typeof query !== 'string' || !query.trim() || query.length > 1000000) {
    return res.status(400).json({ success: false, message: 'Enter a SQL query to run.' });
  }
  if (typeof serialNumber !== 'string' || !serialNumber.trim()) {
    return res.status(400).json({ success: false, message: 'Enter a Serial Number.' });
  }
  const writeError = sqlQueryWriteError(query);
  if (writeError) return res.status(400).json({ success: false, message: writeError });
  try {
    const staged = await stagedSqlConnection(connection);
    if (staged.message) return res.status(staged.status).json({ success: false, message: staged.message });
    const result = JSON.parse(await sqlOperation(staged.connection, 'flow', {
      ...staged.credentials, query, serialNumber: serialNumber.trim(), includeRows: true
    }));
    if (!validResultSets(result)) throw new Error('The query returned invalid result tables.');
    res.json({ success: true, resultSets: result.resultSets, checkedAt: new Date().toISOString() });
  } catch (error) {
    console.error('Flow check query test failed:', error.message);
    res.status(502).json({ success: false, message: error.message });
  }
});

app.post('/api/admin/test-file-impersonation', async (req, res) => {
  const { id, username, password = '', path, requiresPassword } = req.body || {};
  if (typeof username !== 'string' || !username.trim() || username.length > 200 ||
      typeof password !== 'string' || password.length > 1000 ||
      typeof path !== 'string' || !path.trim() || path.length > 500) {
    return res.status(400).json({ success:false, message:'Enter a Windows user and a path to test.' });
  }
  if (platform !== 'win32') return res.status(501).json({ success:false, message:'File impersonation requires Windows.' });
  try {
    let credential = password;
    if (!credential) {
      if (requiresPassword) return res.status(400).json({ success:false, message:'Enter the imported password before testing.' });
      const saved = await readConfiguration();
      const account = (saved.fileImpersonations || []).find(item => item.id === id);
      if (!account?._secret || account.username !== username) return res.status(400).json({ success:false, message:'Enter the Windows password before testing.' });
      credential = await unprotectSecret(account._secret, platform);
    }
    await monitoringFileAccess(() => fileOperation({ username, password:credential }, 'list', path.trim()));
    return res.json({ success:true, message:'Windows logon and path access succeeded.' });
  } catch (error) {
    console.error('File impersonation test failed:', error.message);
    return res.status(502).json({ success:false, message:'Windows logon or path access failed. Check the service log, credentials and permissions.' });
  }
});

app.post(['/api/admin/test-sftp-server', '/api/admin/test-ftp-server'], async (req, res) => {
  const sftp = req.path.endsWith('test-sftp-server');
  const protocol = sftp ? 'SFTP' : 'FTP';
  const { host, port = sftp ? 22 : 21 } = req.body || {};
  if (typeof host !== 'string' || !host.trim() || host.trim().length > 253 ||
      !Number.isInteger(port) || port < 1 || port > 65535) {
    return res.status(400).json({ success: false, message: `Enter a valid ${protocol} host and port.` });
  }
  const socket = connectSocket({ host: host.trim(), port });
  const timer = setTimeout(() => socket.destroy(new Error('Connection timed out.')), 5000);
  socket.once('connect', () => {
    clearTimeout(timer);
    socket.destroy();
    res.json({ success: true, message: `Host reachable; ${sftp ? 'SSH' : 'FTP'} authentication was not verified.` });
  });
  socket.once('error', error => {
    clearTimeout(timer);
    res.status(502).json({ success: false, message: `Unable to reach ${protocol} host: ${error.message}` });
  });
});

app.get('/api/admin/configuration', async (_req, res) => {
  try {
    res.set('Cache-Control', 'no-store').json(publicConnectionSettings(await readConfiguration()));
  } catch (error) {
    console.error('Failed to load configuration:', error.message);
    res.status(500).json({ success: false, message: 'Unable to load saved configuration.' });
  }
});

async function monitoringSignals() {
  const { fileSignals, fileImpersonations } = await readConfiguration();
  const error = validateFileSignals(fileSignals, fileImpersonations || []);
  if (error) throw new Error(error);
  return fileSignals.filter(signal => signal.enabled);
}

async function fileAccessForSignal(signal) {
  if (!signal.impersonationId) return null;
  if (platform !== 'win32') throw new Error('File impersonation requires Windows.');
  const { fileImpersonations } = await readConfiguration();
  const account = (fileImpersonations || []).find(item => item.id === signal.impersonationId);
  if (!account?._secret) throw new Error('The selected file impersonation has no saved password.');
  const password = await unprotectSecret(account._secret, platform);
  const credentials = { username:account.username, password };
  return {
    list: async path => {
      const result = await fileOperation(credentials, 'list', path);
      if (!Array.isArray(result.items)) throw new Error('Invalid directory response.');
      return result.items;
    },
    read: async path => {
      const result = await fileOperation(credentials, 'read', path);
      if (typeof result.content !== 'string') throw new Error('Invalid file response.');
      return Buffer.from(result.content, 'base64').toString('utf8');
    },
    cacheKey: JSON.stringify([account.username, account._secret])
  };
}

async function monitoringSqlConfiguration() {
  const configuration = await readConfiguration();
  const signals = configuration.sqlSignals === undefined ? [] : configuration.sqlSignals;
  const connections = configuration.sqlConnections === undefined ? [] : configuration.sqlConnections;
  const error = validateSqlSignals(signals, connections);
  if (error) throw new Error(error);
  return { signals: signals.filter(signal => signal.enabled), connections };
}

async function monitoringSftpConfiguration() {
  const { sftpSignals = [], sftpServers = [] } = await readConfiguration();
  const error = validateSftpSignals(sftpSignals, sftpServers);
  if (error) throw new Error(error);
  return { signals: sftpSignals.filter(signal => signal.enabled), servers: sftpServers };
}

async function monitoringFtpConfiguration() {
  const { ftpSignals = [], ftpServers = [] } = await readConfiguration();
  const error = validateFtpSignals(ftpSignals, ftpServers);
  if (error) throw new Error(error);
  return { signals: ftpSignals.filter(signal => signal.enabled), servers: ftpServers };
}

// A signal source describes where a file-style signal's paths are read from. run(task) calls
// task(access, guard): access is null for the API account, guard limits each file operation.
async function prepareFileSignal(signal) {
  const access = await fileAccessForSignal(signal);
  return { key: access?.cacheKey || 'service', run: task => task(access, monitoringFileAccess) };
}

async function prepareSftpSignal(signal) {
  const { servers } = await monitoringSftpConfiguration();
  const server = servers.find(item => item.id === signal.sftpServerId);
  if (!server) throw new Error('The selected SFTP server no longer exists.');
  const { _secret, ...settings } = server;
  if (server.authentication === 'Password' && !_secret) throw new Error(`The SFTP server "${server.name}" has no saved password.`);
  return {
    key: JSON.stringify(['sftp', settings, _secret || '']),
    // One SSH session per check: the session itself is the limited resource, so operations inside it run unguarded.
    run: task => sftpSessions(async () => {
      const secret = _secret ? await unprotectSecret(_secret, platform) : '';
      const access = await sftpAccess(settings, secret);
      try { return await task(access, operation => operation()); }
      finally { access.close(); }
    })
  };
}

async function prepareFtpSignal(signal) {
  const { servers } = await monitoringFtpConfiguration();
  const server = servers.find(item => item.id === signal.ftpServerId);
  if (!server) throw new Error('The selected FTP server no longer exists.');
  const { _secret, ...settings } = server;
  if (!_secret) throw new Error(`The FTP server "${server.name}" has no saved password.`);
  return {
    key: JSON.stringify(['ftp', settings, _secret]),
    run: task => ftpSessions(async () => {
      const secret = await unprotectSecret(_secret, platform);
      const access = await ftpAccess(settings, secret);
      try { return await task(access, operation => operation()); }
      finally { access.close(); }
    })
  };
}

const readSignalFile = (access, path) => access ? access.read(path) : readFile(path, 'utf8');

app.get('/api/monitoring', async (_req, res) => {
  try {
    const [signals, sql, sftp, ftp] = await Promise.all([monitoringSignals(), monitoringSqlConfiguration(), monitoringSftpConfiguration(), monitoringFtpConfiguration()]);
    const publicSignal = ({ code, description, group, direction, tileOrder, colour, autoRefresh }) =>
      ({ code, description, group, direction, tileOrder, colour, autoRefresh });
    res.set('Cache-Control', 'no-store').json([
      ...signals.map(publicSignal),
      ...sql.signals.map(signal => {
        const { server, database } = sql.connections.find(connection => connection.id === signal.connectionId);
        return { ...publicSignal(signal), type: 'sql', server, database };
      }),
      ...sftp.signals.map(signal => {
        const { name, host } = sftp.servers.find(server => server.id === signal.sftpServerId);
        return { ...publicSignal(signal), type: 'sftp', server: name, host };
      }),
      ...ftp.signals.map(signal => {
        const { name, host } = ftp.servers.find(server => server.id === signal.ftpServerId);
        return { ...publicSignal(signal), type: 'ftp', server: name, host };
      })
    ]);
  } catch (error) {
    console.error('Failed to load monitoring signals:', error.message);
    res.status(500).json({ message: 'Unable to load monitoring signals.' });
  }
});

app.get('/api/monitoring-sql/:code', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const hoursText = req.query.hours === undefined ? '24' : req.query.hours;
  if (typeof hoursText !== 'string' || !['1', '6', '24', '168', '720'].includes(hoursText)) {
    return res.status(400).json({ message: 'Invalid monitoring time window.' });
  }
  const hours = Number(hoursText);
  try {
    const { signals, connections } = await monitoringSqlConfiguration();
    const signal = signals.find(item => item.code === req.params.code);
    if (!signal) return res.status(404).json({ message: 'SQL Server signal not found.' });
    if (platform !== 'win32') return res.status(501).json({ message: 'SQL Server monitoring requires the API to run on Windows.' });
    const connection = connections.find(item => item.id === signal.connectionId);
    const validation = validateStoredSqlConnection(connection);
    if (validation) throw new Error(validation);
    const response = await cachedMonitoringCheck({ type:'sql', code:signal.code, hours },
      JSON.stringify(['sql', hours, signal, connection]), signal.autoRefresh, req.query.refresh === '1', async () => {
      let password = '';
      if (connection.authentication === 'SQL account' || (connection.authentication === 'Windows (service account)' && connection.username?.trim())) {
        if (!connection._secret) throw new Error('The saved SQL Server connection has no password.');
        password = await sqlProcesses(() => unprotectSecret(connection._secret, platform));
      }
      const queryTime = Date.now();
      const query = substituteSqlSignalPlaceholders(signal.query, signal.frequency, signal.overdue, hours, queryTime);
      const input = { server:connection.server, database:connection.database,
        windowStartUtc:new Date(queryTime - hours * 3600000).toISOString(), query };
      const output = await sqlOperation(connection, 'monitoring-query', {
        authentication: connection.authentication, username: connection.username, password, query
      });
      const result = JSON.parse(output);
      if (!validResultTables(result?.resultSets)) throw new Error('The query returned invalid result tables.');
      const status = sqlSignalStatus(result.resultSets);
      const checkedAt = new Date().toISOString();
      if (!status) {
        return { statusCode:502, input, body:{ message:'The first result table must contain a row with one valid Status and one ErrorMessage column.',
          resultSets:result.resultSets, checkedAt } };
      }
      return { statusCode:200, input, body:{ ...status, resultSets:result.resultSets, checkedAt } };
    });
    sendMonitoringResult(res, response);
  } catch (error) {
    console.error('SQL Server monitoring failed:', error.message);
    res.status(502).json({ message: 'Unable to load SQL Server signal. Check the connection and SQL query result.' });
  }
});

const fileSignalSources = [
  { prefix: '/api/monitoring', kind: 'file', signals: monitoringSignals, prepare: prepareFileSignal },
  { prefix: '/api/monitoring-sftp', kind: 'sftp', signals: async () => (await monitoringSftpConfiguration()).signals, prepare: prepareSftpSignal },
  { prefix: '/api/monitoring-ftp', kind: 'ftp', signals: async () => (await monitoringFtpConfiguration()).signals, prepare: prepareFtpSignal }
];

for (const { prefix, kind, signals, prepare } of fileSignalSources) {
  app.get(`${prefix}/:code/files/:id`, async (req, res) => {
    try {
      const signal = (await signals()).find(item => item.code === req.params.code);
      if (!signal) return res.status(404).json({ message: 'Signal not found.' });
      const { run } = await prepare(signal);
      const result = await run(async (access, guard) => {
        const paths = await guard(() => scanSignalPaths(signal, access));
        const publicPaths = publicMonitoringResult({ paths }).paths;
        for (let index = 0; index < paths.length; index++) {
          const fileIndex = publicPaths[index].files.findIndex(file => file.id === req.params.id);
          if (fileIndex !== -1) return { content: await guard(() => readSignalFile(access, paths[index].files[fileIndex].absolutePath)) };
        }
        return { unreadable: paths.some(path => path.error) };
      });
      if (result.content !== undefined) return res.set('Cache-Control', 'no-store').type('text/plain').send(result.content);
      if (result.unreadable) return res.status(503).json({ message: 'A configured path could not be read.' });
      return res.status(404).json({ message: 'File not found. Refresh the file list.' });
    } catch (error) {
      console.error(`Failed to load ${kind} monitoring file:`, error.message);
      res.status(500).json({ message: 'Unable to read the file.' });
    }
  });

  app.get(`${prefix}/:code/search`, async (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q.trim().toLocaleLowerCase() : '';
    if (!query) return res.status(400).json({ message: 'A search term is required.' });
    try {
      const signal = (await signals()).find(item => item.code === req.params.code);
      if (!signal) return res.status(404).json({ message: 'Signal not found.' });
      const { run } = await prepare(signal);
      const matches = await run(async (access, guard) => {
        const paths = await guard(() => scanSignalPaths(signal, access));
        if (paths.some(path => path.error)) return null;
        const publicPaths = publicMonitoringResult({ paths }).paths;
        const found = [];
        for (let pathIndex = 0; pathIndex < paths.length; pathIndex++) {
          for (let fileIndex = 0; fileIndex < paths[pathIndex].files.length; fileIndex++) {
            const file = paths[pathIndex].files[fileIndex];
            if (file.name.toLocaleLowerCase().includes(query) ||
                (await guard(() => readSignalFile(access, file.absolutePath))).toLocaleLowerCase().includes(query)) {
              found.push(publicPaths[pathIndex].files[fileIndex].id);
            }
          }
        }
        return found;
      });
      if (!matches) return res.status(503).json({ message: 'A configured path could not be read.' });
      res.set('Cache-Control', 'no-store').json({ matches });
    } catch (error) {
      console.error(`Failed to search ${kind} monitoring files:`, error.message);
      res.status(500).json({ message: 'Unable to search the configured files.' });
    }
  });

  app.get(`${prefix}/:code`, async (req, res) => {
    const hours = Number(req.query.hours);
    if (![1, 6, 24, 168, 720].includes(hours)) return res.status(400).json({ message: 'Invalid monitoring time window.' });
    try {
      const signal = (await signals()).find(item => item.code === req.params.code);
      if (!signal) return res.status(404).json({ message: 'Signal not found.' });
      const { key, run } = await prepare(signal);
      const response = await cachedMonitoringCheck({ type:kind, code:signal.code, hours },
        JSON.stringify([kind, hours, signal, key]), signal.autoRefresh, req.query.refresh === '1', async () => {
          let checkTime;
          const result = await run((access, guard) =>
            guard(() => inspectFileSignal(signal, hours, checkTime = Date.now(), access, key)));
          const input = { paths:signal.paths, pattern:signal.pattern, format:signal.format,
            windowStartUtc:new Date(checkTime - hours * 3600000).toISOString() };
          return { statusCode:200, input, body:publicMonitoringResult(result) };
        });
      sendMonitoringResult(res.set('Cache-Control', 'no-store'), response);
    } catch (error) {
      console.error(`Failed to check ${kind} monitoring signal:`, error.message);
      res.status(500).json({ message: 'Unable to check this signal.' });
    }
  });
}

app.get('/api/folder-monitoring', async (_req, res) => {
  try {
    const { paths } = await readConfiguration();
    if (!Array.isArray(paths) || paths.some(path => !path || typeof path.name !== 'string' || !path.name.trim() ||
      typeof path.value !== 'string' || !path.value.trim())) {
      throw new Error('Saved network paths are invalid.');
    }
    if (paths.some(path => typeof path.monitoring !== 'boolean')) throw new Error('Saved monitoring settings are invalid.');
    if (paths.some(path => !Number.isSafeInteger(path.threshold) || path.threshold < 0)) throw new Error('Saved thresholds are invalid.');
    if (paths.some(path => typeof path.signalType !== 'string')) throw new Error('Saved signal types are invalid.');
    const folderCheck = Promise.all(paths.filter(path => path.monitoring).map(async path => ({
      ...await sharedCheck(JSON.stringify(['folder', path]), () => monitoringFileAccess(() => monitorFolder(path))), signalType: path.signalType
    })));
    const folders = await folderCheck;
    res.set('Cache-Control', 'no-store').json({ folders });
  } catch (error) {
    console.error('Failed to load folder monitoring:', error.message);
    res.status(500).json({ message: 'Unable to load folder monitoring configuration.' });
  }
});

app.post(['/api/admin/configuration', '/api/admin/configuration/export', '/api/admin/configuration/import'], async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const importing = req.path.endsWith('/import');
  const exporting = req.path.endsWith('/export');
  const portable = exporting && req.body?.portable === true;
  const portableImport = importing && req.body?.credentialsOmitted === true;
  let importMerge = null;
  if (importing) {
    if (req.body?.format !== 'signal-central-configuration' || req.body?.version !== 1 ||
        !req.body.configuration || typeof req.body.configuration !== 'object') {
      return res.status(400).json({ success:false, message:'Select a valid Signal Central configuration export (version 1).' });
    }
    req.body = req.body.configuration;
    if (req.body.fileImpersonations === undefined) req.body.fileImpersonations = [];
    if (req.body.sftpSignals === undefined) req.body.sftpSignals = [];
    if (req.body.ftpSignals === undefined) req.body.ftpSignals = [];
    if (req.body.ftpServers === undefined) req.body.ftpServers = [];
    if (['paths','flowChecks','fileSignals','sqlSignals','sqlConnections','sftpServers'].some(key => !Array.isArray(req.body[key]))) {
      return res.status(400).json({ success:false, message:'The import must contain all configuration sections.' });
    }
    if (!Array.isArray(req.body.fileImpersonations)) return res.status(400).json({ success:false, message:'File impersonations must be a list.' });
    if (!Array.isArray(req.body.sftpSignals)) return res.status(400).json({ success:false, message:'SFTP signals must be a list.' });
    if (!Array.isArray(req.body.ftpSignals) || !Array.isArray(req.body.ftpServers)) return res.status(400).json({ success:false, message:'FTP signals and servers must be lists.' });
    if (portableImport && [...req.body.sqlConnections, ...req.body.sftpServers, ...req.body.ftpServers, ...req.body.fileImpersonations].some(item =>
      !item || typeof item !== 'object' || typeof item.requiresPassword !== 'boolean' ||
      item.hasSecret !== false || 'password' in item || 'protectedSecret' in item || '_secret' in item)) {
      return res.status(400).json({ success:false, message:'Invalid portable configuration credentials.' });
    }
    if (['flowChecks','sqlSignals','fileSignals','sftpSignals','ftpSignals','sqlConnections','sftpServers','ftpServers','fileImpersonations'].some(key => req.body[key].some(item => !item || typeof item !== 'object'))) {
      return res.status(400).json({ success:false, message:'The import contains invalid configuration entries.' });
    }
    let localConfiguration;
    try { localConfiguration = await readConfiguration(); }
    catch (error) {
      console.error('Failed to load configuration before importing:', error.message);
      return res.status(500).json({ success:false, message:'Unable to load saved configuration before importing.' });
    }
    importMerge = keepLocalConnections(req.body, localConfiguration);
    req.body = importMerge.configuration;
  }
  const { connection, paths, flowChecks = [] } = req.body || {};
  if (req.body?.portalAdmins !== undefined && (!Array.isArray(req.body.portalAdmins) || req.body.portalAdmins.some(user => typeof user !== 'string' || !user.trim() || user.trim().length > 200))) {
    return res.status(400).json({ success:false, message:'Portal Admin entries must be AD usernames or DOMAIN\\User values of up to 200 characters.' });
  }
  if (!Array.isArray(paths) || paths.some(path =>
    !path || typeof path.name !== 'string' || !path.name.trim() ||
    path.name.trim().length > 200 || typeof path.value !== 'string' || !path.value.trim() ||
    path.value.trim().length > 200 ||
    (path.monitoring !== undefined && typeof path.monitoring !== 'boolean') ||
    (path.signalType !== undefined && (typeof path.signalType !== 'string' || path.signalType.trim().length > 200)))) {
    return res.status(400).json({ success: false, message: 'Each path requires a display name and network path of up to 200 characters, a boolean Monitoring setting, and a SignalType of up to 200 characters.' });
  }
  if (paths.some(path => path.threshold !== undefined && (!Number.isSafeInteger(path.threshold) || path.threshold < 0))) {
    return res.status(400).json({ success: false, message: 'Threshold must be a non-negative safe integer.' });
  }
  const names = paths.map(path => path.name.trim().toLowerCase());
  if (new Set(names).size !== names.length) {
    return res.status(400).json({ success: false, message: 'Network path display names must be unique.' });
  }
  if (!Array.isArray(flowChecks) || flowChecks.some(check => !check ||
    typeof check.name !== 'string' || !check.name.trim() || check.name.trim().length > 200 ||
    (!(typeof check.connectionId === 'string' && check.connectionId.trim()) &&
      !(typeof check.server === 'string' && check.server.trim() && check.server.trim().length <= 200 &&
        typeof check.database === 'string' && check.database.trim() && check.database.trim().length <= 200)) ||
    typeof check.query !== 'string' || !check.query.trim() ||
    (check.enabled !== undefined && typeof check.enabled !== 'boolean') ||
    (check.checkFileExists !== undefined && typeof check.checkFileExists !== 'boolean') ||
    (check.checkFileExists === true && (typeof check.filePath !== 'string' || !check.filePath.trim() || check.filePath.trim().length > 200)) ||
    (check.impersonationId !== undefined && (typeof check.impersonationId !== 'string' || check.impersonationId.length > 100)))) {
    return res.status(400).json({ success: false, message: 'Each flow check requires a name, an existing SQL Server connection, a SQL query, and a boolean Enable setting. When file checking is enabled, enter a network path of up to 200 characters.' });
  }
  let savedConfiguration, savedRawConfiguration;
  try {
    savedConfiguration = await readConfiguration();
    try { savedRawConfiguration = JSON.parse(await readFile(configurationFile, 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      savedRawConfiguration = {};
    }
  }
  catch (error) {
    console.error('Failed to load configuration before saving:', error.message);
    return res.status(500).json({ success: false, message: 'Unable to load saved configuration before saving.' });
  }
  const portalAdmins = Array.isArray(req.body?.portalAdmins)
    ? [...new Set(req.body.portalAdmins.map(user => user.trim()).filter(Boolean))]
    : (savedConfiguration.portalAdmins || []);
  const fileSignals = req.body?.fileSignals === undefined ? savedConfiguration.fileSignals : req.body.fileSignals;
  const fileImpersonations = req.body?.fileImpersonations === undefined ? (savedConfiguration.fileImpersonations || []) : req.body.fileImpersonations;
  const impersonationError = validateFileImpersonations(fileImpersonations);
  if (impersonationError) return res.status(400).json({ success:false, message:impersonationError });
  const signalError = validateFileSignals(fileSignals, fileImpersonations);
  if (signalError) return res.status(400).json({ success: false, message: signalError });
  const sqlConnections = req.body?.sqlConnections === undefined ? (savedConfiguration.sqlConnections || []) : req.body.sqlConnections;
  const sftpServers = req.body?.sftpServers === undefined ? (savedConfiguration.sftpServers || []) : req.body.sftpServers;
  const ftpServers = req.body?.ftpServers === undefined ? (savedConfiguration.ftpServers || []) : req.body.ftpServers;
  if (flowChecks.some(check => check.connectionId
    ? !sqlConnections.some(connection => connection.id === check.connectionId)
    : !(typeof check.server === 'string' && check.server.trim() && typeof check.database === 'string' && check.database.trim()))) {
    return res.status(400).json({ success:false, message:'Each flow check must select an existing SQL Server connection.' });
  }
  const flowWithoutImpersonation = flowChecks.find(check => check.checkFileExists === true && check.impersonationId &&
    !fileImpersonations.some(item => item.id === check.impersonationId));
  if (flowWithoutImpersonation) {
    return res.status(400).json({ success:false, message:`Select an existing file-based impersonation for flow check "${flowWithoutImpersonation.name.trim()}".` });
  }
  const validationSqlConnections = portableImport
    ? sqlConnections.map(item => importMerge.kept.has(item) ? item : { ...item, hasSecret:item.requiresPassword })
    : sqlConnections;
  const settingsError = validateConnectionSettings(validationSqlConnections, sftpServers, ftpServers);
  if (settingsError) return res.status(400).json({ success: false, message: settingsError });
  const sftpSignals = req.body?.sftpSignals === undefined ? (savedConfiguration.sftpSignals || []) : req.body.sftpSignals;
  const sftpSignalError = validateSftpSignals(sftpSignals, sftpServers);
  if (sftpSignalError) return res.status(400).json({ success: false, message: sftpSignalError });
  const ftpSignals = req.body?.ftpSignals === undefined ? (savedConfiguration.ftpSignals || []) : req.body.ftpSignals;
  const ftpSignalError = validateFtpSignals(ftpSignals, ftpServers);
  if (ftpSignalError) return res.status(400).json({ success: false, message: ftpSignalError });
  const sqlSignals = req.body?.sqlSignals === undefined ? (savedConfiguration.sqlSignals === undefined ? [] : savedConfiguration.sqlSignals) : req.body.sqlSignals;
  const flowTypes = req.body?.flowTypes === undefined ? (importing ? defaultFlowTypes() : savedConfiguration.flowTypes) : req.body.flowTypes;
  const flowTypeError = validateFlowTypes(flowTypes, flowChecks);
  if (flowTypeError) return res.status(400).json({ success:false, message:flowTypeError });
  const sqlSignalError = validateSqlSignals(sqlSignals, sqlConnections);
  if (sqlSignalError) return res.status(400).json({ success: false, message: sqlSignalError });
  // Queries saved before this rule existed keep working; new or changed queries are checked.
  const signalWrite = newSqlWriteError(sqlSignals, savedConfiguration.sqlSignals);
  if (signalWrite) return res.status(400).json({ success: false, message: `Signal "${signalWrite.item.code}": ${signalWrite.error}` });
  const flowWrite = newSqlWriteError(flowChecks, savedConfiguration.flowChecks);
  if (flowWrite) return res.status(400).json({ success: false, message: `Flow check "${flowWrite.item.name.trim()}": ${flowWrite.error}` });
  const oldSqlSecrets = new Map((savedConfiguration.sqlConnections || []).map(item => [item.id, item._secret]));
  const oldSftpSecrets = new Map((savedConfiguration.sftpServers || []).map(item => [item.id, item._secret]));
  const oldFtpSecrets = new Map((savedConfiguration.ftpServers || []).map(item => [item.id, item._secret]));
  const oldFileSecrets = new Map((savedConfiguration.fileImpersonations || []).map(item => [item.id, item._secret]));
  const storedSqlConnections = [];
  const storedSftpServers = [];
  const storedFtpServers = [];
  const storedFileImpersonations = [];
  for (const item of [...sqlConnections, ...sftpServers, ...ftpServers, ...fileImpersonations]) {
    if (!portableImport && item.requiresPassword && !item.password) {
      return res.status(400).json({ success:false, message:`Enter the password or key passphrase for imported connection "${item.name}".` });
    }
    if (item.protectedSecret !== undefined && !importMerge?.kept.has(item)) {
      if (typeof item.protectedSecret !== 'string' || !item.protectedSecret || item.protectedSecret.length > 20000) {
        return res.status(400).json({ success:false, message:'Invalid encrypted connection credential.' });
      }
      try { await unprotectSecret(item.protectedSecret, platform); }
      catch (error) {
        console.error('Unable to import encrypted credential:', error.message);
        return res.status(400).json({ success:false, message:`Cannot decrypt the credential for "${item.name}". Import using the same Windows account and machine that created the export.` });
      }
    }
  }
  try {
    for (const item of fileImpersonations) {
      const previous = (savedConfiguration.fileImpersonations || []).find(account => account.id === item.id);
      if (!importing && !item.password && !item.protectedSecret && previous && previous.username !== item.username.trim()) {
        return res.status(400).json({ success:false, message:`Enter the password for the changed Windows user in "${item.name}".` });
      }
      const secret = item.password ? await protectSecret(item.password, platform) : item.protectedSecret || (importing ? undefined : oldFileSecrets.get(item.id));
      if (!secret && !(portableImport && item.requiresPassword)) return res.status(400).json({ success:false, message:`Enter a password for file impersonation "${item.name}".` });
      storedFileImpersonations.push({ id:item.id, name:item.name.trim(), username:item.username.trim(), description:item.description.trim(), _secret:secret });
    }
    for (const item of sqlConnections) {
      let secret;
      if (item.authentication === 'SQL account' || (item.authentication === 'Windows (service account)' && (item.username.trim() || item.password || item.hasSecret || item.protectedSecret))) {
        secret = item.password ? await protectSecret(item.password, platform) : item.protectedSecret || (importing ? undefined : oldSqlSecrets.get(item.id));
        if (!secret && !(portableImport && item.requiresPassword)) return res.status(400).json({ success: false, message: `Enter a password for SQL connection "${item.name}".` });
      }
      const { password: _password, hasSecret: _hasSecret, protectedSecret: _protectedSecret, requiresPassword: _requiresPassword, _secret: _ignoredSecret, ...settings } = item;
      storedSqlConnections.push({ ...settings, name: item.name.trim(), server: item.server.trim(), database: item.database.trim(), username: item.username.trim(), _secret: secret });
    }
    for (const item of sftpServers) {
      let secret;
      if (item.authentication === 'Password' || item.password || item.hasSecret || item.protectedSecret) {
        secret = item.password ? await protectSecret(item.password, platform) : item.protectedSecret || (importing ? undefined : oldSftpSecrets.get(item.id));
        if (item.authentication === 'Password' && !secret && !(portableImport && item.requiresPassword)) return res.status(400).json({ success: false, message: `Enter a password for SFTP server "${item.name}".` });
      }
      const { password: _password, hasSecret: _hasSecret, protectedSecret: _protectedSecret, requiresPassword: _requiresPassword, _secret: _ignoredSecret, ...settings } = item;
      storedSftpServers.push({ ...settings, name: item.name.trim(), host: item.host.trim(), username: item.username.trim(), privateKeyFile: item.privateKeyFile.trim(), _secret: secret });
    }
    for (const item of ftpServers) {
      const previous = (savedConfiguration.ftpServers || []).find(server => server.id === item.id);
      if (!importing && !item.password && !item.protectedSecret && previous && previous.username !== item.username.trim()) {
        return res.status(400).json({ success:false, message:`Enter the password for the changed FTP user in "${item.name}".` });
      }
      const secret = item.password ? await protectSecret(item.password, platform) : item.protectedSecret || (importing ? undefined : oldFtpSecrets.get(item.id));
      if (!secret && !(portableImport && item.requiresPassword)) return res.status(400).json({ success:false, message:`Enter a password for FTP server "${item.name}".` });
      storedFtpServers.push({ id:item.id, name:item.name.trim(), host:item.host.trim(), port:item.port, username:item.username.trim(), _secret:secret });
    }
  } catch (error) {
    console.error('Failed to protect a connection credential:', error.message);
    return res.status(500).json({ success: false, message: error.message });
  }
  const storedPathSignal = signal => ({
    tileOrder:signal.tileOrder, colour:signal.colour, pattern:signal.pattern.trim(), format:signal.format,
    recordPath:signal.recordPath.trim(), keyField:signal.keyField.trim(),
    paths:signal.paths.map(path=>({role:path.role,path:path.path.trim(),subfolders:path.subfolders})),
    autoRefresh:signal.autoRefresh, frequency:signal.frequency, failedWhen:signal.failedWhen,
    maxWip:signal.maxWip, overdue:signal.overdue, enabled:signal.enabled
  });
  const configuration = {
    ...(req.body?.portalAdmins !== undefined || savedConfiguration.portalAdmins !== undefined ? { portalAdmins } : {}),
    connection: { timeout: connection?.timeout ?? 30 },
    flowTypes:flowTypes.map(type => ({ id:type.id, name:type.name.trim(), description:type.description.trim() })),
    flowChecks: flowChecks.map(check => ({
      ...(check.flowTypeId !== undefined ? { flowTypeId:check.flowTypeId } : {}),
      name: check.name.trim(),
      ...(check.connectionId ? { connectionId:check.connectionId.trim() } : { server:check.server?.trim(), database:check.database?.trim() }),
      query: check.query,
      enabled: check.enabled === undefined ? true : check.enabled,
      checkFileExists: check.checkFileExists === true,
      filePath: check.checkFileExists === true ? check.filePath.trim() : '',
      ...(check.checkFileExists === true && check.impersonationId ? { impersonationId:check.impersonationId } : {})
    })),
    fileSignals: fileSignals.map(signal => ({
      code:signal.code.trim(), description:signal.description.trim(), group:signal.group, direction:signal.direction,
      ...(signal.impersonationId ? { impersonationId:signal.impersonationId } : {}),
      ...storedPathSignal(signal)
    })),
    ...(req.body?.sftpSignals !== undefined || savedConfiguration.sftpSignals !== undefined ? { sftpSignals: sftpSignals.map(signal => ({
      code:signal.code.trim(), description:signal.description.trim(), group:signal.group, direction:signal.direction,
      sftpServerId:signal.sftpServerId, ...storedPathSignal(signal)
    })) } : {}),
    ...(req.body?.ftpSignals !== undefined || savedConfiguration.ftpSignals !== undefined ? { ftpSignals: ftpSignals.map(signal => ({
      code:signal.code.trim(), description:signal.description.trim(), group:signal.group, direction:signal.direction,
      ftpServerId:signal.ftpServerId, ...storedPathSignal(signal)
    })) } : {}),
    ...(req.body?.sqlSignals !== undefined || savedConfiguration.sqlSignals !== undefined ? { sqlSignals: sqlSignals.map(signal => ({
      code:signal.code.trim(), description:signal.description.trim(), group:signal.group, direction:signal.direction,
      tileOrder:signal.tileOrder, colour:signal.colour, connectionId:signal.connectionId,
      keyColumn:signal.keyColumn.trim(), query:signal.query,
      autoRefresh:signal.autoRefresh, frequency:signal.frequency, overdue:signal.overdue, enabled:signal.enabled
    })) } : {}),
    ...(req.body?.sqlConnections !== undefined || savedConfiguration.sqlConnections !== undefined ? { sqlConnections: storedSqlConnections } : {}),
    ...(req.body?.sftpServers !== undefined || savedConfiguration.sftpServers !== undefined ? { sftpServers: storedSftpServers } : {}),
    ...(req.body?.ftpServers !== undefined || savedConfiguration.ftpServers !== undefined ? { ftpServers: storedFtpServers } : {}),
    ...(req.body?.fileImpersonations !== undefined || savedConfiguration.fileImpersonations !== undefined ? { fileImpersonations:storedFileImpersonations } : {}),
    paths: paths.map(path => ({
      name: path.name.trim(), value: path.value.trim(),
      monitoring: path.monitoring === undefined ? true : path.monitoring,
      signalType: path.signalType === undefined ? 'SFCCOM' : path.signalType.trim(),
      threshold: path.threshold === undefined ? 100 : path.threshold
    }))
  };
  if (importing || exporting) {
    const transferConnections = (stored, original) => stored.map(({ _secret, ...item }, index) => {
      if (importMerge?.kept.has(original[index])) return { ...item, hasSecret:Boolean(_secret) };
      if (portable || portableImport) return { ...item, hasSecret:false, requiresPassword:portable ? Boolean(_secret) : original[index].requiresPassword };
      return { ...item, hasSecret:Boolean(_secret), ...(_secret ? { protectedSecret:_secret } : {}) };
    });
    const transferable = {
      ...configuration,
      sqlSignals:configuration.sqlSignals || [],
      sftpSignals:configuration.sftpSignals || [],
      ftpSignals:configuration.ftpSignals || [],
      sqlConnections:transferConnections(storedSqlConnections, sqlConnections),
      sftpServers:transferConnections(storedSftpServers, sftpServers),
      ftpServers:transferConnections(storedFtpServers, ftpServers),
      fileImpersonations:transferConnections(storedFileImpersonations, fileImpersonations)
    };
    if (importing) return res.json({ success:true, configuration:transferable, addedConnections:importMerge.added });
    res.set('Content-Disposition', 'attachment; filename="signal-central-configuration.json"');
    return res.json({ format:'signal-central-configuration', version:1, ...(portable ? { credentialsOmitted:true } : {}), configuration:transferable });
  }
  const temporaryFile = `${configurationFile}.${randomUUID()}.tmp`;
  try {
    await mkdir(dirname(configurationFile), { recursive: true });
    await writeFile(temporaryFile, `${JSON.stringify(configuration, null, 2)}\n`, { flag: 'wx' });
    await rename(temporaryFile, configurationFile);
    cachedMonitoringCheck.clear();
    const persistedConfiguration = JSON.parse(await readFile(configurationFile, 'utf8'));
    const persistedPortalAdmins = Array.isArray(persistedConfiguration.portalAdmins) ? persistedConfiguration.portalAdmins : [];
    if (JSON.stringify(persistedPortalAdmins) !== JSON.stringify(portalAdmins)) {
      throw new Error('Portal Admin users could not be verified after saving.');
    }
    const historyWarning = await recordHistory(req, 'Portal configuration', () => diffConfiguration(savedRawConfiguration, persistedConfiguration));
    res.json({ success: true, portalAdmins: persistedPortalAdmins, ...(historyWarning ? { historyWarning } : {}) });
  } catch (error) {
    console.error('Failed to save configuration:', error.message);
    res.status(500).json({ success: false, message: `Unable to save configuration: ${error.message}` });
  } finally {
    try {
      await rm(temporaryFile, { force: true });
    } catch (error) {
      console.error('Failed to clean up temporary configuration:', error.message);
    }
  }
});

if (client) serveClient(app);
return app;
}

// One process serves both the API and the React page on one port.
//   node server.mjs        production: serves the built dist\ folder (npm start, launcher)
//   node server.mjs --dev  development: Vite runs inside this process with hot reload (npm run dev)
const devMode = process.argv.includes('--dev');
const app = createApp({ client: !devMode });
const port = process.env.PORT || 3002;
const host = process.env.HOST || '127.0.0.1';
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = createHttpServer(app);
  if (devMode) {
    // Vite is a dev dependency; it is not in release packages and is only loaded here.
    const { createServer } = await import('vite');
    const vite = await createServer({
      root: dirname(fileURLToPath(import.meta.url)),
      // Hot reload uses this same port, so dev needs only port 3002.
      server: { middlewareMode: true, hmr: { server } },
      appType: 'spa',
      // Load vite.config.js in memory: the default loader writes a temp file, which
      // makes 'node --watch' restart the server in a loop.
      configLoader: 'native'
    });
    // Unknown /api URLs get a 404, as in production, instead of Vite's index.html fallback.
    app.use('/api', (_req, res) => res.status(404).json({ message: 'Not found' }));
    app.use(vite.middlewares);
  }
  server.listen(port, host, () => console.log(`Signal Central listening on http://${host}:${port}` + (devMode ? ' (dev mode, hot reload)' : '')));
}

export default app;
