export const monitoringGroups = ['ERP', 'Customer', 'Internal'];
export const monitoringDirections = ['Inbound', 'Outbound'];
export const monitoringFormats = ['XML', 'JSON', 'CSV', 'HTML', 'TXT'];
export const monitoringRoles = ['WIP / Active', 'Processed', 'Archive', 'Error'];
export const monitoringFailures = ['File lands in Error path', 'Stay in WIP too long', 'Parse error', 'Any of the above'];
export const monitoringColours = ['#315d88', '#3d747e', '#50617f', '#3f7058', '#705e50', '#53617a', '#397587', '#304d72', '#6c525c', '#7c6d47', '#605771', '#364252'];
export const sqlAuthentications = ['Windows (service account)', 'SQL account'];
export const sftpAuthentications = ['Password', 'Private key file'];

export function newFileSignal() {
  return { code:'', description:'', group:'ERP', direction:'Inbound', tileOrder:0, colour:monitoringColours[0],
    pattern:'', format:'XML', recordPath:'', keyField:'', paths:[], autoRefresh:60, frequency:60,
    failedWhen:monitoringFailures[0], maxWip:30, overdue:120, enabled:true };
}

export function newSqlSignal() {
  return { code:'', description:'', group:'ERP', direction:'Inbound', tileOrder:0, colour:monitoringColours[0],
    connectionId:'', keyColumn:'', query:'', autoRefresh:60, frequency:60, overdue:120, enabled:true };
}

export function validateSqlSignals(signals, sqlConnections) {
  if (!Array.isArray(signals)) return 'SQL Server signals must be a list.';
  if (!Array.isArray(sqlConnections)) return 'SQL Server connections must be a list.';
  const codes = new Set();
  for (const signal of signals) {
    if (!signal || typeof signal !== 'object') return 'Invalid SQL Server signal.';
    for (const key of ['code','description','keyColumn']) {
      if (typeof signal[key] !== 'string' || signal[key].length > 500) return 'SQL Server signal text fields must be at most 500 characters.';
    }
    if (typeof signal.query !== 'string' || signal.query.length > 1000000) return 'SQL query must be text of at most 1,000,000 characters.';
    if (!signal.code.trim() || !signal.query.trim()) return 'Signal code and SQL query are required.';
    const code = signal.code.trim().toLowerCase();
    if (codes.has(code)) return 'SQL Server signal codes must be unique.';
    codes.add(code);
    if (typeof signal.connectionId !== 'string' || !signal.connectionId ||
        !sqlConnections.some(connection => connection && connection.id === signal.connectionId)) {
      return `Select an existing SQL Server connection for signal "${signal.code}".`;
    }
    if (!monitoringGroups.includes(signal.group) || !monitoringDirections.includes(signal.direction) ||
        !monitoringColours.includes(signal.colour) || typeof signal.enabled !== 'boolean') return 'Invalid SQL Server signal setting.';
    if (!Number.isSafeInteger(signal.tileOrder) || signal.tileOrder < 0 ||
        !Number.isInteger(signal.autoRefresh) || signal.autoRefresh < 0 || signal.autoRefresh > 60 ||
        !Number.isInteger(signal.frequency) || signal.frequency < 0 || signal.frequency > 60 ||
        !Number.isInteger(signal.overdue) || signal.overdue < 0 || signal.overdue > 1440) {
      return 'Monitoring time values must be whole minutes within the allowed range, and tile order must be non-negative.';
    }
  }
  return null;
}

export function newSftpSignal(sftpServerId = '') {
  return { ...newFileSignal(), sftpServerId };
}

export function newFtpSignal(ftpServerId = '') {
  return { ...newFileSignal(), ftpServerId };
}

function sqlTokens(query) {
  const tokens = [];
  const pattern = /--[^\r\n]*|\/\*|N?'(?:''|[^'])*'|\[(?:\]\]|[^\]])*\]|"(?:[^"]|"")*"|[\p{L}_@#$][\p{L}\p{N}_@#$]*|[^\s]/giuy;
  for (let position = 0; position < query.length;) {
    if (/\s/u.test(query[position])) { position++; continue; }
    pattern.lastIndex = position;
    const text = pattern.exec(query)[0];
    position = pattern.lastIndex;
    if (text.startsWith('--')) continue;
    if (text === '/*') {
      let depth = 1;
      while (position < query.length && depth) {
        const pair = query.slice(position, position + 2);
        if (pair === '/*') { depth++; position += 2; }
        else if (pair === '*/') { depth--; position += 2; }
        else position++;
      }
      continue;
    }
    if (/^N?'/i.test(text)) tokens.push({ type:'literal', text });
    else if (text.startsWith('[')) tokens.push({ type:'identifier', text, name:text.slice(1, -1).replaceAll(']]', ']') });
    else if (text.startsWith('"')) tokens.push({ type:'identifier', text, name:text.slice(1, -1).replaceAll('""', '"') });
    else if (/^[\p{L}_@#$]/u.test(text)) tokens.push({ type:'word', text, name:text, keyword:text.toLowerCase() });
    else tokens.push({ type:'punctuation', text });
  }
  return tokens;
}

// Reads a possibly multi-part object name (server.db.schema.object, db..#temp) starting at index.
function sqlObjectName(tokens, index) {
  const isName = token => token?.type === 'word' || token?.type === 'identifier';
  if (!isName(tokens[index])) return null;
  const parts = [tokens[index].name];
  let end = index + 1;
  while (tokens[end]?.text === '.') {
    while (tokens[end]?.text === '.') end++;
    if (!isName(tokens[end])) break;
    parts.push(tokens[end].name);
    end++;
  }
  return { text:tokens.slice(index, end).map(token => token.text).join(''), last:parts[parts.length - 1],
    lastToken:tokens[end - 1], single:end === index + 1, end };
}

function sqlScratchTable(object) {
  const token = object.lastToken;
  return token.name.startsWith('#') || (object.single && token.type === 'word' && /^@[^@]/.test(token.name));
}

// Resolve only aliases in this statement's top-level FROM/JOIN clauses.
function sqlAliasOfScratchTable(tokens, index, alias) {
  const lower = alias.toLowerCase();
  let depth = 0;
  let found = false;
  for (let i = index; i < tokens.length; i++) {
    if (tokens[i].text === '(') { depth++; continue; }
    if (tokens[i].text === ')') { if (depth) depth--; else break; continue; }
    if (depth) continue;
    const keyword = tokens[i].keyword;
    if (tokens[i].text === ';' || ['select', 'update', 'delete', 'insert', 'merge'].includes(keyword)) break;
    if (keyword !== 'from' && keyword !== 'join') continue;
    const object = sqlObjectName(tokens, i + 1);
    if (!object) continue;
    const next = tokens[object.end]?.keyword === 'as' ? tokens[object.end + 1] : tokens[object.end];
    if (next && (next.type === 'word' || next.type === 'identifier') && next.name.toLowerCase() === lower) {
      if (!sqlScratchTable(object) || found) return false;
      found = true;
    }
  }
  return found;
}

// Returns an error when the query inserts, updates, deletes, merges or truncates a physical table.
// Table variables (@name) and temp tables (#name) may be changed. SQL inside dynamic strings is not inspected.
export function sqlQueryWriteError(query) {
  if (typeof query !== 'string') return null;
  const tokens = sqlTokens(query);
  for (let i = 0; i < tokens.length; i++) {
    const keyword = tokens[i].type === 'word' ? tokens[i].keyword : '';
    if (!['insert', 'update', 'delete', 'merge', 'into', 'truncate'].includes(keyword)) continue;
    const previous = tokens[i - 1]?.keyword;
    // ON DELETE/UPDATE (foreign keys) and MERGE ... THEN UPDATE/DELETE/INSERT act on the MERGE target, checked separately.
    if (keyword !== 'into' && (previous === 'on' || previous === 'then')) continue;
    let j = i + 1;
    if (keyword === 'truncate') { if (tokens[j]?.keyword !== 'table') continue; j++; }
    if (tokens[j]?.keyword === 'top' && tokens[j + 1]?.text === '(') {
      let depth = 0;
      for (j++; j < tokens.length; j++) {
        if (tokens[j].text === '(') depth++;
        else if (tokens[j].text === ')' && --depth === 0) { j++; break; }
      }
      if (tokens[j]?.keyword === 'percent') j++;
    }
    if (keyword !== 'into' && tokens[j]?.keyword === 'into') continue;
    if (keyword === 'delete' && tokens[j]?.keyword === 'from') j++;
    if (tokens[j]?.text === '(' && keyword !== 'into') {
      return `The SQL query must not change physical tables (${keyword.toUpperCase()} target cannot be verified). Use a table variable (@name) or temp table (#name).`;
    }
    const target = sqlObjectName(tokens, j);
    if (!target || sqlScratchTable(target)) continue;
    if ((keyword === 'update' || keyword === 'delete') && target.single && sqlAliasOfScratchTable(tokens, target.end, target.last)) continue;
    const statement = keyword === 'into' && ['insert', 'merge'].includes(previous) ? `${previous.toUpperCase()} INTO` : keyword.toUpperCase();
    return `The SQL query must not change physical tables (${statement} ${target.text}). Only table variables (@name) and temp tables (#name) can be inserted into, updated or deleted from.`;
  }
  return null;
}

// File-based and remote signals share every setting except where the paths are read from.
function validatePathSignals(signals, { kind, label, checkSource }) {
  if (!Array.isArray(signals)) return `${kind[0].toUpperCase()}${kind.slice(1)} signals must be a list.`;
  const codes = new Set();
  for (const signal of signals) {
    if (!signal || typeof signal !== 'object') return `Invalid ${kind} signal.`;
    for (const key of ['code','description','pattern','recordPath','keyField']) {
      if (typeof signal[key] !== 'string' || signal[key].length > 500) return `${label} text fields must be at most 500 characters.`;
    }
    if (!signal.code.trim() || !signal.pattern.trim()) return `${label} code and file name pattern are required.`;
    const code = signal.code.trim().toLowerCase();
    if (codes.has(code)) return `${label} codes must be unique.`;
    codes.add(code);
    if (!monitoringGroups.includes(signal.group) || !monitoringDirections.includes(signal.direction) ||
      !monitoringFormats.includes(signal.format) || !monitoringColours.includes(signal.colour) ||
      !monitoringFailures.includes(signal.failedWhen) || typeof signal.enabled !== 'boolean') return `Invalid ${kind} signal setting.`;
    if (!Number.isSafeInteger(signal.tileOrder) || signal.tileOrder < 0 ||
      !Number.isInteger(signal.autoRefresh) || signal.autoRefresh < 0 || signal.autoRefresh > 60 ||
      !Number.isInteger(signal.frequency) || signal.frequency < 0 || signal.frequency > 60 ||
      !Number.isInteger(signal.maxWip) || signal.maxWip < 0 || signal.maxWip > 1440 ||
      !Number.isInteger(signal.overdue) || signal.overdue < 0 || signal.overdue > 1440) return 'Monitoring time values must be whole minutes within the allowed range, and tile order must be non-negative.';
    if (!Array.isArray(signal.paths) || signal.paths.some(path => !path ||
      !monitoringRoles.includes(path.role) || typeof path.path !== 'string' || !path.path.trim() ||
      path.path.length > 500 || typeof path.subfolders !== 'boolean')) return 'Each signal path requires a role, path and sub-folder setting.';
    const sourceError = checkSource(signal);
    if (sourceError) return sourceError;
  }
  return null;
}

export function validateFileSignals(signals, fileImpersonations) {
  return validatePathSignals(signals, { kind:'file-based', label:'Signal', checkSource: signal =>
    signal.impersonationId !== undefined && (typeof signal.impersonationId !== 'string' ||
      (signal.impersonationId && fileImpersonations && !fileImpersonations.some(item => item.id === signal.impersonationId)))
      ? `Select an existing file impersonation for signal "${signal.code}".` : null });
}

export function validateSftpSignals(signals, sftpServers) {
  if (!Array.isArray(sftpServers)) return 'SFTP servers must be a list.';
  return validatePathSignals(signals, { kind:'SFTP', label:'SFTP signal', checkSource: signal =>
    typeof signal.sftpServerId !== 'string' || !signal.sftpServerId ||
      !sftpServers.some(server => server && server.id === signal.sftpServerId)
      ? `Select an existing SFTP server for signal "${signal.code}".` : null });
}

export function validateFtpSignals(signals, ftpServers) {
  if (!Array.isArray(ftpServers)) return 'FTP servers must be a list.';
  return validatePathSignals(signals, { kind:'FTP', label:'FTP signal', checkSource: signal =>
    typeof signal.ftpServerId !== 'string' || !signal.ftpServerId ||
      !ftpServers.some(server => server && server.id === signal.ftpServerId)
      ? `Select an existing FTP server for signal "${signal.code}".` : null });
}

export function validateFileImpersonations(items) {
  if (!Array.isArray(items)) return 'File impersonations must be a list.';
  const ids = new Set(), names = new Set();
  for (const item of items) {
    if (!item || typeof item.id !== 'string' || !item.id.trim() || item.id.length > 100 ||
        typeof item.name !== 'string' || !item.name.trim() || item.name.trim().length > 200 ||
        typeof item.username !== 'string' || !item.username.trim() || item.username.trim().length > 200 ||
        typeof item.description !== 'string' || item.description.length > 500 ||
        (item.password !== undefined && (typeof item.password !== 'string' || item.password.length > 1000))) {
      return 'Each file impersonation requires a name, Windows user and valid description.';
    }
    if (ids.has(item.id) || names.has(item.name.trim().toLowerCase())) return 'File impersonation ids and names must be unique.';
    ids.add(item.id); names.add(item.name.trim().toLowerCase());
  }
  return null;
}

export function validateConnectionSettings(sqlConnections, sftpServers, ftpServers = []) {
  if (!Array.isArray(sqlConnections) || !Array.isArray(sftpServers) || !Array.isArray(ftpServers)) return 'Connections must be lists.';
  for (const [items, type] of [[sqlConnections, 'SQL Server'], [sftpServers, 'SFTP'], [ftpServers, 'FTP']]) {
    const ids = new Set();
    const names = new Set();
    for (const item of items) {
      if (!item || typeof item !== 'object' ||
          typeof item.id !== 'string' || !item.id.trim() || item.id.length > 100 ||
          typeof item.name !== 'string' || !item.name.trim() || item.name.trim().length > 200) {
        return `Each ${type} connection requires an id and name of up to 200 characters.`;
      }
      if (ids.has(item.id) || names.has(item.name.trim().toLowerCase())) return `${type} connection ids and names must be unique.`;
      ids.add(item.id);
      names.add(item.name.trim().toLowerCase());
    }
  }
  for (const item of sqlConnections) {
    if (typeof item.server !== 'string' || !item.server.trim() || item.server.trim().length > 200 ||
        typeof item.database !== 'string' || !item.database.trim() || item.database.trim().length > 200 ||
        !sqlAuthentications.includes(item.authentication) ||
        !Number.isInteger(item.timeout) || item.timeout < 1 || item.timeout > 120 ||
        typeof item.username !== 'string' || item.username.length > 200 ||
        typeof item.password !== 'undefined' && (typeof item.password !== 'string' || item.password.length > 1000)) {
      return 'Each SQL Server connection requires a server, database, authentication method, and timeout between 1 and 120 seconds.';
    }
    if (item.authentication === 'SQL account' && !item.username.trim()) return 'SQL account authentication requires a login user.';
    if (item.authentication === 'Windows (service account)' && Boolean(item.username.trim()) !== Boolean(item.password || item.hasSecret)) {
      return 'Windows impersonation requires both a user and password, or leave both blank to use the service account.';
    }
    if (item.authentication === 'SQL account' || item.authentication === 'Windows (service account)') {
      if (typeof item.password !== 'undefined' && typeof item.password !== 'string') return 'SQL authentication password must be text.';
    }
  }
  for (const item of sftpServers) {
    if (typeof item.host !== 'string' || !item.host.trim() || item.host.trim().length > 253 ||
        !Number.isInteger(item.port) || item.port < 1 || item.port > 65535 ||
        typeof item.username !== 'string' || !item.username.trim() || item.username.length > 200 ||
        !sftpAuthentications.includes(item.authentication) ||
        typeof item.privateKeyFile !== 'string' || item.privateKeyFile.length > 500 ||
        typeof item.password !== 'undefined' && (typeof item.password !== 'string' || item.password.length > 1000)) {
      return 'Each SFTP server requires a host, valid port, user, authentication method, and valid credential fields.';
    }
    if (item.authentication === 'Private key file' && !item.privateKeyFile.trim()) return 'Private key authentication requires a key file path.';
  }
  for (const item of ftpServers) {
    if (typeof item.host !== 'string' || !item.host.trim() || item.host.trim().length > 253 ||
        !Number.isInteger(item.port) || item.port < 1 || item.port > 65535 ||
        typeof item.username !== 'string' || !item.username.trim() || item.username.length > 200 ||
        typeof item.password !== 'undefined' && (typeof item.password !== 'string' || item.password.length > 1000)) {
      return 'Each FTP server requires a host, valid port, user, and valid credential fields.';
    }
  }
  return null;
}
