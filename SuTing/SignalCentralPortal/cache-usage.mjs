import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, renameSync } from 'node:fs';
import { mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const retentionDays = 30;
const day = 24 * 60 * 60 * 1000;
const counters = ['requests', 'cacheHits', 'sourceChecks', 'manualRefreshes', 'sharedWaits', 'errors'];
const types = ['sql', 'file', 'sftp', 'ftp'];

// Server local date, so "Today" matches the clock on the server.
function localDate(time) {
  const date = new Date(time);
  const two = value => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

const hoursOfDay = Array.from({ length:24 }, (_, hour) => hour);
const pad = hour => String(hour).padStart(2, '0');
// Requests per server local hour, such as { "14":5 }. History saved by earlier versions has none.
const validByHour = value => value === undefined || (value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.entries(value).every(([hour, count]) => hoursOfDay.includes(Number(hour)) && Number.isInteger(count)));

// The hash keeps codes apart that differ only in letter case or in characters a file name cannot hold.
export function cacheContentName({ type, code, hours }) {
  const readable = code.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 60);
  return `${type}-${readable}-${createHash('sha256').update(code).digest('hex').slice(0, 8)}-${hours}h.json`;
}

async function writeAtomic(file, value) {
  await mkdir(dirname(file), { recursive:true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag:'wx' });
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force:true });
  }
}

export function createCacheUsage(directory, { now = Date.now } = {}) {
  const usageFile = join(directory, 'cache-usage.json');
  const contentDirectory = join(directory, 'cache-content');
  const rows = new Map();
  let saveContent = false;
  let dirty = false;
  let writing = Promise.resolve();
  const keyOf = row => JSON.stringify([row.date, row.type, row.code, row.hours]);
  const oldestDate = days => localDate(now() - (days - 1) * day);

  try {
    const saved = JSON.parse(readFileSync(usageFile, 'utf8'));
    if (!Array.isArray(saved?.rows) || saved.rows.some(row => !row || typeof row.date !== 'string' ||
        !types.includes(row.type) || typeof row.code !== 'string' || !Number.isInteger(row.hours) ||
        counters.some(name => !Number.isInteger(row[name])) || !validByHour(row.byHour))) throw new Error('Cache usage history is invalid.');
    saveContent = saved.saveContent === true;
    for (const row of saved.rows) rows.set(keyOf(row), row);
  } catch (error) {
    if (error.code !== 'ENOENT') {
      console.error('Failed to load cache usage; starting a new history:', error.message);
      try { renameSync(usageFile, `${usageFile}.invalid`); }
      catch (renameError) { console.error('Failed to keep the unreadable cache usage file:', renameError.message); }
    }
  }

  const prune = () => {
    const oldest = oldestDate(retentionDays);
    for (const [key, row] of rows) if (row.date < oldest) { rows.delete(key); dirty = true; }
  };
  const queue = operation => {
    const result = writing.then(operation);
    writing = result.catch(() => {});
    return result;
  };
  const persist = async setting => {
    prune();
    dirty = false;
    const snapshot = [...rows.values()].map(row => ({ ...row, ...(row.byHour ? { byHour:{ ...row.byHour } } : {}) }));
    try { await writeAtomic(usageFile, { saveContent:setting, rows:snapshot }); }
    catch (error) { dirty = true; throw error; }
  };
  const save = () => queue(async () => {
    prune();
    if (dirty) await persist(saveContent);
  });
  const dates = days => Array.from({ length:days }, (_, index) => oldestDate(days - index));
  // Requests per day and per hour for one signal and time window; hours that have not started are left out.
  const history = ({ type, code, hours }, days) => {
    const currentHour = new Date(now()).getHours();
    const today = localDate(now());
    const daily = [], hourly = [];
    for (const date of dates(days)) {
      const row = rows.get(keyOf({ date, type, code, hours }));
      daily.push({ date, requests:row?.requests || 0 });
      for (const hour of hoursOfDay) {
        if (date === today && hour > currentHour) break;
        hourly.push({ date, hour, requests:row?.byHour?.[hour] || 0 });
      }
    }
    return { daily, hourly };
  };

  return {
    count({ type, code, hours }, ...names) {
      const identity = { date:localDate(now()), type, code, hours };
      const key = keyOf(identity);
      const row = rows.get(key) || { ...identity, ...Object.fromEntries(counters.map(name => [name, 0])) };
      for (const name of names) row[name]++;
      if (names.includes('requests')) {
        const hour = new Date(now()).getHours();
        row.byHour ||= {};
        row.byHour[hour] = (row.byHour[hour] || 0) + 1;
      }
      row.lastRequest = new Date(now()).toISOString();
      rows.set(key, row);
      dirty = true;
    },
    saveContent: () => saveContent,
    setSaveContent(value) {
      return queue(async () => {
        if (saveContent === value) return false;
        await persist(value);
        saveContent = value;
        return true;
      });
    },
    // Totals per signal and time window over the last `days` calendar days.
    summary(days) {
      prune();
      const oldest = oldestDate(days);
      const totals = new Map();
      for (const row of rows.values()) {
        if (row.date < oldest) continue;
        const key = JSON.stringify([row.type, row.code, row.hours]);
        const total = totals.get(key);
        if (!total) {
          const { date:_date, byHour:_byHour, ...rest } = row;
          totals.set(key, rest);
          continue;
        }
        for (const name of counters) total[name] += row[name];
        if (row.lastRequest > total.lastRequest) total.lastRequest = row.lastRequest;
      }
      return [...totals.values()].sort((a, b) => a.code.localeCompare(b.code) || a.type.localeCompare(b.type) || a.hours - b.hours);
    },
    // Small series for the row chart: by hour for today, by day for longer periods.
    trend(identity, days) {
      const { daily, hourly } = history(identity, days);
      return (days === 1 ? hourly : daily).map(point => point.requests);
    },
    detail(identity, days) {
      const { daily, hourly } = history(identity, days);
      const byHour = hoursOfDay.map(() => 0);
      const byWeekday = Array(7).fill(0);
      for (const point of hourly) byHour[point.hour] += point.requests;
      for (const { date, requests } of daily) byWeekday[new Date(`${date}T12:00:00`).getDay()] += requests;
      const timeline = days === 30
        ? daily.map(point => ({ label:point.date, requests:point.requests }))
        : hourly.map(point => ({ label:`${point.date} ${pad(point.hour)}:00`, requests:point.requests }));
      return { timeline, byHour, byWeekday,
        requests:daily.reduce((sum, point) => sum + point.requests, 0),
        hourlyRequests:byHour.reduce((sum, value) => sum + value, 0) };
    },
    writeContent(identity, content) {
      if (!saveContent) return;
      queue(() => writeAtomic(join(contentDirectory, cacheContentName(identity)), content))
        .catch(error => console.error('Failed to write cache content:', error.message));
    },
    async contentFiles() {
      try { return new Set(await readdir(contentDirectory)); }
      catch (error) {
        if (error.code === 'ENOENT') return new Set();
        throw error;
      }
    },
    flush: save,
    async purge() {
      await save();
      await queue(async () => {
        for (const name of await this.contentFiles()) {
          const file = join(contentDirectory, name);
          if ((await stat(file)).mtimeMs < now() - retentionDays * day) await rm(file, { force:true });
        }
      });
    }
  };
}
