// Lists what differs between the saved configuration and the one on screen, in words for the "unsaved changes" bar.
const clean = item => {
  if (item === null || typeof item !== 'object') return item;
  const { password, ...rest } = item;
  if (rest.threshold !== undefined) rest.threshold = String(rest.threshold);
  return password ? { ...rest, password } : rest;
};
const text = item => JSON.stringify(clean(item));
const lists = [
  ['portalAdmins', 'Admin account', item => item],
  ['sqlConnections', 'SQL connection', item => item.name, item => item.id],
  ['sftpServers', 'SFTP server', item => item.name, item => item.id],
  ['ftpServers', 'FTP server', item => item.name, item => item.id],
  ['fileImpersonations', 'file access account', item => item.name, item => item.id],
  ['fileSignals', 'file signal', item => item.code],
  ['sqlSignals', 'SQL signal', item => item.code],
  ['sftpSignals', 'SFTP signal', item => item.code],
  ['ftpSignals', 'FTP signal', item => item.code],
  ['flowTypes', 'flow type', item => item.name, item => item.id],
  ['flowChecks', 'flow check', item => item.name],
  ['paths', 'network path', item => item.name]
];

export function describeChanges(saved, current) {
  if (!saved) return [];
  const changes = [];
  for (const [field, noun, name, identity = name] of lists) {
    const before = saved[field] || [], after = current[field] || [];
    if (JSON.stringify(before.map(text)) === JSON.stringify(after.map(text))) continue;
    const label = item => name(item) || `new ${noun}`;
    // Match by identity; an item whose name was edited is matched by its position.
    const used = new Set();
    const found = after.map((item, index) => {
      let match = before.findIndex((other, i) => !used.has(i) && identity(other) === identity(item));
      if (match < 0 && before.length === after.length && !after.some(other => identity(other) === identity(before[index]))) match = index;
      if (match >= 0) used.add(match);
      return match;
    });
    let described = false;
    const say = message => { changes.push(message); described = true; };
    after.forEach((item, index) => {
      const old = before[found[index]];
      if (!old) return say(`Added ${noun} ${label(item)}`.replace(`${noun} new ${noun}`, `new ${noun}`));
      if (text(old) === text(item)) return;
      if (typeof item.enabled === 'boolean' && text({ ...old, enabled: item.enabled }) === text(item)) return say(`${item.enabled ? 'Enabled' : 'Disabled'} ${label(item)}`);
      say(`Edited ${noun} ${label(item)}`);
    });
    before.forEach((item, index) => { if (!used.has(index)) say(`Removed ${noun} ${label(item)}`); });
    if (!described) changes.push(`Changed the order of ${noun}s`);
  }
  if (JSON.stringify(saved.connection) !== JSON.stringify(current.connection)) changes.push('Edited query timeout');
  return changes;
}
