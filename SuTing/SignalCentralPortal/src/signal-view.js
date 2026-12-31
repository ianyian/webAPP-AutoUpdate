// Pure helpers behind the Monitoring page and TV mode: wording, ordering and "how many tiles fit".
export const groups = ['ERP', 'Customer', 'Internal'];
export const SEVERITY = { Failed: 0, Overdue: 1, Unknown: 2 };
export const isProblem = status => status in SEVERITY;
export const signalKey = signal => `${signal.type || 'file'}:${signal.code}`;
export const typeName = signal => ({ sql: 'SQL', sftp: 'SFTP', ftp: 'FTP' })[signal.type] || 'File';
export const typeLabel = signal => `${typeName(signal)} ${signal.direction === 'Inbound' ? 'in' : 'out'}`;
export const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`;

const MINUTE = 60000, HOUR = 60 * MINUTE;

// [26, 'days']: one number and one unit, readable from a distance.
export function span(ms) {
  const minutes = Math.max(0, Math.round(ms / MINUTE));
  if (minutes < 60) return [minutes, 'min'];
  if (minutes < 48 * 60) { const hours = Math.round(minutes / 60); return [hours, hours === 1 ? 'hour' : 'hours']; }
  return [Math.round(minutes / 1440), 'days'];
}
export function ago(value, now) {
  const [count, unit] = span(now - new Date(value).getTime());
  return count < 1 ? 'just now' : `${count} ${unit} ago`;
}

const hoursAgo = reason => /\b(\d+) hours? ago\b/i.exec(reason || '');

// Short wording for the messages the server creates; text from SQL queries is shown as written.
export function headline(reason) {
  if (!reason) return '';
  if (/^A file has stayed in WIP longer/.test(reason)) return 'A file is stuck in WIP';
  if (/^A matching file is in an Error path/.test(reason)) return 'A file is in the Error folder';
  if (/^No matching file arrived within/.test(reason)) return 'Expected file has not arrived';
  if (/^One or more configured paths could not be read/.test(reason)) return 'Cannot read the folder';
  // The age is shown separately in large type, so it is not repeated in the sentence.
  const shorter = reason.replace(/\s*(?:since\s+)?\d+ hours? ago\.?$/i, '').trim();
  return hoursAgo(reason) && shorter ? shorter : reason;
}

// How long a problem has lasted, when known: { count, unit, label, ms }.
export function silence(signal, result, reason, now) {
  const match = signal.type === 'sql' ? hoursAgo(reason) : null;
  const ms = match ? Number(match[1]) * HOUR : result?.latest ? now - new Date(result.latest).getTime() : null;
  if (ms === null || !Number.isFinite(ms)) return null;
  const [count, unit] = span(ms);
  return { count, unit, ms, label: signal.type === 'sql' ? 'since last data' : 'since last file' };
}

// "NACK: 1 Completed: 54" becomes rows. Any other text is returned as a note.
export function metrics(signal, result, hours, now) {
  if (signal.type !== 'sql') return { rows: [
    [`In WIP, last ${hours >= 48 ? `${hours / 24} days` : `${hours} h`}`, result?.count ?? 'Not known'],
    ['Last file', result?.latest ? ago(result.latest, now) : 'None']
  ], note: '' };
  const text = [result?.errorMessage, ...(result?.reasons || [])].filter(Boolean).join(' ');
  const pattern = /([A-Za-z][\w ]*?)\s*:\s*(\(null\)|-?\d[\d,.]*)(?=\s|$)/g;
  const rows = [...text.matchAll(pattern)].map(match => [match[1], match[2] === '(null)' ? 'No value' : match[2]]);
  const rest = text.replace(pattern, '').replace(/[\s,;|]+/g, '');
  return rows.length && !rest ? { rows, note: '' } : { rows: [], note: text };
}

// Has a signal just become a problem? `history` holds its last status and its last certain one (not Unknown).
// The first result after opening the page is never new, and a known failure that was briefly
// unreachable (Failed, Unknown, Failed) does not count again.
export function isNewProblem(history, status) {
  if (!history || !isProblem(status) || status === history.last) return false;
  if (status === 'Unknown') return history.last === 'OK';
  return history.certain === 'OK' || (history.certain === 'Overdue' && status === 'Failed');
}
export const remember = (history, status) => ({ last: status, certain: status === 'Unknown' ? history?.certain : status });

export function verdict(statuses) {
  const problems = statuses.filter(isProblem).length;
  const ok = statuses.filter(status => status === 'OK').length;
  if (problems) return `${plural(problems, 'signal')} need${problems === 1 ? 's' : ''} attention`;
  return ok === statuses.length ? `All ${statuses.length} signals OK` : `${ok} of ${statuses.length} signals OK`;
}

// Largest text size at which every section fits. A tile needs `across` by `down` times the text size.
export function bestFit(sections, width, height, gap, across, down, heading = 0) {
  let best = { size: 0, columns: 1 };
  for (let columns = 1; columns <= Math.max(1, ...sections); columns++) {
    const rows = sections.reduce((total, count) => total + Math.ceil(count / columns), 0);
    const h = (height - heading * sections.length - gap * (rows - 1)) / rows;
    const w = (width - gap * (columns - 1)) / columns;
    const size = Math.min(w / across, h / down);
    if (size > best.size) best = { size, columns };
  }
  return best;
}
