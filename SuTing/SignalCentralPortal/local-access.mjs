import { readFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';

export function isHostAddress(address) {
  if (!address) return false;
  const normalized = address.replace(/^::ffff:/, '').split('%')[0];
  return normalized === '127.0.0.1' || normalized === '::1' ||
    Object.values(networkInterfaces()).flat().some(entry => entry.address.split('%')[0] === normalized);
}

// Only trust the header that the IIS rewrite rule overwrites with AUTH_USER; any other
// identity header is passed through from the browser and could be spoofed.
export function getAuthenticatedAdUser(req) {
  const value = req.headers?.['x-iis-user'];
  return typeof value === 'string' ? value.trim() : '';
}

export function isAllowedPortalAdmin(identity, allowedUsers) {
  if (!Array.isArray(allowedUsers) || allowedUsers.length === 0) return true;
  const normalizedIdentity = identity.trim().toLowerCase();
  if (!normalizedIdentity) return false;
  const identityName = normalizedIdentity.includes('\\') ? normalizedIdentity.split('\\').pop() : normalizedIdentity;
  return allowedUsers.some(user => {
    if (typeof user !== 'string' || !user.trim()) return false;
    const normalizedUser = user.trim().toLowerCase();
    return normalizedUser.includes('\\')
      ? normalizedIdentity === normalizedUser
      : identityName === normalizedUser;
  });
}

// Admin APIs that only Portal Admins may call, whatever the method.
const adminOnlyPaths = new Set(['runtime-user', 'portal-admins', 'connected-users', 'configuration-history', 'cache-usage', 'cache-usage/settings', 'cache-usage/detail', 'test-connection', 'test-sql-connection', 'test-sftp-server',
  'test-ftp-server', 'test-file-impersonation', 'run-sql-signal-query', 'run-flow-query'].map(name => `/api/admin/${name}`));

export function createLocalAdminBoundary(configurationFile) {
  return async function localAdminBoundary(req, res, next) {
    // Express routes ignore letter case and a trailing slash, so the check must too.
    const path = req.url.split('?')[0].toLowerCase().replace(/\/+$/, '');
    let allowedUsers = [];
    try {
      const configuration = JSON.parse(await readFile(configurationFile, 'utf8'));
      allowedUsers = Array.isArray(configuration.portalAdmins) ? configuration.portalAdmins : [];
    } catch (error) {
      if (error.code !== 'ENOENT') console.error('Unable to read Portal Admin settings:', error.message);
    }

    const identity = getAuthenticatedAdUser(req);
    const canAdmin = isAllowedPortalAdmin(identity, allowedUsers);
    if (path === '/api/access' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ canAdmin, adUser: identity || null }));
      return;
    }
    if ((adminOnlyPaths.has(path) || path.startsWith('/api/admin/files/') ||
        (path.startsWith('/api/admin/app-update') && req.method !== 'GET') ||
        ((path === '/api/admin/configuration' || path.startsWith('/api/admin/configuration/')) && req.method !== 'GET')) && !canAdmin) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'You are not authorized to access the administration page.' }));
      return;
    }
    next();
  };
}

export function localAdminBoundary(req, res, next) {
  if (req.url.split('?')[0] === '/api/access' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ canAdmin: true, adUser: getAuthenticatedAdUser(req) || null }));
    return;
  }
  next();
}

export const localAdminPlugin = {
  name: 'local-admin-access',
  configureServer(server) { server.middlewares.use(localAdminBoundary); },
  configurePreviewServer(server) { server.middlewares.use(localAdminBoundary); }
};
