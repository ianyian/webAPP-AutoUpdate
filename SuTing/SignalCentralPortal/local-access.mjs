import { networkInterfaces } from 'node:os';

// Temporary: set to false to restore host-only Admin access.
const TEMPORARY_ALLOW_REMOTE_ADMIN = true;

export function isHostAddress(address) {
  if (!address) return false;
  const normalized = address.replace(/^::ffff:/, '').split('%')[0];
  return normalized === '127.0.0.1' || normalized === '::1' ||
    Object.values(networkInterfaces()).flat().some(entry => entry.address.split('%')[0] === normalized);
}

export function localAdminBoundary(req, res, next) {
  const path = req.url.split('?')[0];
  const canAdmin = TEMPORARY_ALLOW_REMOTE_ADMIN || isHostAddress(req.socket.remoteAddress);
  if (path === '/api/access' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ canAdmin }));
    return;
  }
  if ((path === '/api/admin/runtime-user' || path.startsWith('/api/admin/files/') || path === '/api/admin/test-connection' || path === '/api/admin/test-file-impersonation' ||
      (path.startsWith('/api/admin/app-update') && req.method !== 'GET') ||
      ((path === '/api/admin/configuration' || path.startsWith('/api/admin/configuration/')) && req.method !== 'GET')) && !canAdmin) {
    res.writeHead(403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: 'Administration is available only from a browser on the hosting server.' }));
    return;
  }
  next();
}

export const localAdminPlugin = {
  name: 'local-admin-access',
  configureServer(server) { server.middlewares.use(localAdminBoundary); },
  configurePreviewServer(server) { server.middlewares.use(localAdminBoundary); }
};
