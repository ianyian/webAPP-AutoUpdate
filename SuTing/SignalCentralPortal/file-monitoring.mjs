import { opendir, readFile, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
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

async function listPath(config) {
  const files = [];
  async function visit(directory) {
    const entries = await opendir(directory);
    for await (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory() && config.subfolders) await visit(path);
      else if (entry.isFile() && matchesPattern(entry.name, config.pattern)) {
        const info = await stat(path);
        if (!info.isFile() || !Number.isFinite(info.birthtimeMs)) throw new Error('A file changed during monitoring.');
        files.push({ name: relative(config.path, path), created: info.birthtime.toISOString(), size: info.size, absolutePath: path });
      }
    }
  }
  await visit(config.path);
  return files;
}

export async function scanSignalPaths(signal) {
  return Promise.all(signal.paths.map(async path => {
    try {
      return { ...path, files: await listPath({ ...path, pattern: signal.pattern }), error: null };
    } catch (error) {
      console.error(`Failed to monitor signal "${signal.code}" path "${path.path}":`, error.message);
      return { ...path, files: [], error: 'Unable to read this path or its file details.' };
    }
  }));
}

export async function inspectFileSignal(signal, hours, now = Date.now()) {
  const paths = await scanSignalPaths(signal);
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
    failures.push('A file has stayed in WIP longer than the configured maximum.');
  }
  if (['File lands in Error path', 'Any of the above'].includes(signal.failedWhen) &&
      paths.some(path => path.role === 'Error' && path.files.length)) failures.push('A matching file is in an Error path.');
  if (['Parse error', 'Any of the above'].includes(signal.failedWhen)) {
    for (const file of files) {
      let content;
      try {
        content = await readFile(file.absolutePath, 'utf8');
      } catch (error) {
        console.error(`Failed to read signal "${signal.code}" file "${file.absolutePath}":`, error.message);
        issues.push(`Unable to read ${file.name} for format validation.`);
        continue;
      }
      try { validateContent(content, signal.format); }
      catch (error) { failures.push(`Parse error in ${file.name}: ${error.message}`); }
    }
  }
  const overdue = signal.overdue > 0 && elapsed > signal.overdue * 60000 && !paths.some(path => path.error);
  const status = failures.length ? 'Failed' : issues.length ? 'Unknown' : overdue ? 'Overdue' : 'OK';
  return {
    status, reasons: [...failures, ...issues, ...(overdue ? ['No matching file arrived within the overdue interval.'] : [])],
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
    files: path.files.map(({ absolutePath, ...file }) => ({
      ...file, id: Buffer.from(JSON.stringify([pathIndex, file.name])).toString('base64url')
    }))
  })) };
}
