import { opendir, readFile, stat } from 'node:fs/promises';
import { join, posix, relative } from 'node:path';
import { setImmediate as yieldToEventLoop } from 'node:timers/promises';
import { SaxesParser } from 'saxes';
import { parse as parseCsv } from 'csv-parse/sync';
import { parse as parseHtml } from 'parse5';

function matchesPattern(name, pattern) {
  const expression = pattern.split('').map(char => {
    if (char === '*') return '.*';
    if (char === '?') return '.';
    return char.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
  }).join('');
  return new RegExp(`^${expression}$`, 'i').test(name);
}

function validateContent(content, format) {
  if (format === 'JSON') JSON.parse(content);
  if (format === 'CSV') parseCsv(content, { relax_column_count: true, skip_empty_lines: true });
  if (format === 'XML') {
    const parser = new SaxesParser();
    parser.write(content).close();
  }
  if (format === 'HTML') {
    const errors = [];
    parseHtml(content, { onParseError: error => errors.push(error.code) });
    if (errors.length) throw new Error(errors[0]);
  }
}

async function listPath(config, access) {
  // Remote servers use forward-slash paths regardless of the platform the API runs on.
  const paths = access?.posix ? posix : { join, relative };
  const files = [];
  async function visit(directory) {
    const entries = access ? await access.list(directory) : await opendir(directory);
    for await (const entry of entries) {
      const path = paths.join(directory, entry.name);
      if ((access ? entry.directory : entry.isDirectory()) && config.subfolders) await visit(path);
      else if ((access ? entry.file : entry.isFile()) && matchesPattern(entry.name, config.pattern)) {
        const info = access ? entry : await stat(path);
        if ((!access && !info.isFile()) || !Number.isFinite(info.birthtimeMs)) throw new Error('A file changed during monitoring.');
        files.push({ name: paths.relative(config.path, path), created: new Date(info.birthtimeMs).toISOString(), size: info.size, absolutePath: path, modifiedMs: access ? info.modifiedMs : info.mtimeMs });
      }
    }
  }
  await visit(config.path);
  return files;
}

export async function scanSignalPaths(signal, access = null) {
  return Promise.all(signal.paths.map(async path => {
    try {
      return { ...path, files: await listPath({ ...path, pattern: signal.pattern }, access), error: null };
    } catch (error) {
      console.error(`Failed to monitor signal "${signal.code}" path "${path.path}":`, error.message);
      return { ...path, files: [], error: 'Unable to read this path or its file details.' };
    }
  }));
}

// Parse checks are remembered per file (path + size + modified time) so a refresh only reads files that
// are new or changed. Without this every refresh of every tile re-read and re-parsed every file in every
// path, Archive and Processed included, which on a production share is thousands of files per minute.
const parseCache = new Map();
const PARSE_CACHE_LIMIT = 200000;

function minutesText(minutes) {
  return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

async function checkParse(file, format, access, cacheNamespace) {
  const key = `${cacheNamespace}|${format}|${file.absolutePath}`;
  const cached = parseCache.get(key);
  if (cached && cached.size === file.size && cached.modifiedMs === file.modifiedMs) return cached.error;
  const content = access ? await access.read(file.absolutePath) : await readFile(file.absolutePath, 'utf8');
  let error = null;
  try { validateContent(content, format); }
  catch (parseError) { error = parseError.message; }
  if (parseCache.size >= PARSE_CACHE_LIMIT) parseCache.clear();
  parseCache.set(key, { size: file.size, modifiedMs: file.modifiedMs, error });
  // Parsing is synchronous; let other requests (other tiles, other screens, the admin page) run in between.
  await yieldToEventLoop();
  return error;
}

export async function inspectFileSignal(signal, hours, now = Date.now(), access = null, cacheNamespace = 'service') {
  const paths = await scanSignalPaths(signal, access);
  const failures = [];
  const issues = [];
  const wipPaths = paths.filter(path => path.role === 'WIP / Active');
  if (!wipPaths.length) issues.push('No WIP / Active path is configured.');
  if (paths.some(path => path.error)) issues.push('One or more configured paths could not be read.');
  const files = paths.flatMap(path => path.files);
  const wipFiles = wipPaths.flatMap(path => path.files);
  const latest = files.reduce((latest, file) => Math.max(latest ?? -Infinity, Date.parse(file.created)), null);
  const elapsed = latest === null ? Infinity : now - latest;
  if (['Stay in WIP too long', 'Any of the above'].includes(signal.failedWhen) &&
      signal.maxWip > 0 && wipFiles.some(file => now - Date.parse(file.created) > signal.maxWip * 60000)) {
    failures.push(`A file has stayed in WIP longer than the configured maximum of ${minutesText(signal.maxWip)}.`);
  }
  if (['File lands in Error path', 'Any of the above'].includes(signal.failedWhen) &&
      paths.some(path => path.role === 'Error' && path.files.length)) failures.push('A matching file is in an Error path.');
  if (['Parse error', 'Any of the above'].includes(signal.failedWhen)) {
    for (const file of files) {
      let error;
      try {
        error = await checkParse(file, signal.format, access, cacheNamespace);
      } catch (readError) {
        console.error(`Failed to read signal "${signal.code}" file "${file.absolutePath}":`, readError.message);
        issues.push(`Unable to read ${file.name} for format validation.`);
        continue;
      }
      if (error !== null) failures.push(`Parse error in ${file.name}: ${error}`);
    }
  }
  const overdue = signal.overdue > 0 && elapsed > signal.overdue * 60000 && !paths.some(path => path.error);
  const status = failures.length ? 'Failed' : issues.length ? 'Unknown' : overdue ? 'Overdue' : 'OK';
  return {
    status, reasons: [...failures, ...issues, ...(overdue ? [`No matching file arrived within the configured overdue interval of ${minutesText(signal.overdue)}.`] : [])],
    count: !wipPaths.length || wipPaths.some(path => path.error) ? null : wipFiles.filter(file => {
      const created = Date.parse(file.created);
      return created >= now - hours * 3600000 && created <= now;
    }).length,
    latest: latest === null ? null : new Date(latest).toISOString(),
    checkedAt: new Date(now).toISOString(), paths
  };
}

export function publicMonitoringResult(result) {
  return { ...result, paths: result.paths.map((path, pathIndex) => ({
    role: path.role, path: path.path, error: path.error,
    files: path.files.map(({ absolutePath, modifiedMs, ...file }) => ({
      ...file, id: Buffer.from(JSON.stringify([pathIndex, file.name])).toString('base64url')
    }))
  })) };
}
