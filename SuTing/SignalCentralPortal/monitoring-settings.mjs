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

// File-based and SFTP signals share every setting except where the paths are read from.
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

export function validateConnectionSettings(sqlConnections, sftpServers) {
  if (!Array.isArray(sqlConnections) || !Array.isArray(sftpServers)) return 'Connections must be lists.';
  for (const [items, type] of [[sqlConnections, 'SQL Server'], [sftpServers, 'SFTP']]) {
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
  return null;
}
