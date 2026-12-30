// Admin file browser: view and edit the application's own files from the Admin page.
// Two roots only, nothing outside them can be reached:
//   data - APP_DATA_DIR (configuration.json ...), shared by all versions, never touched by an update
//   app  - the running version's folder (<runtimeDir>/releases/<version>/ under the launcher)
//   launcher - only the launcher's own config file (e.g. C:\SignalCentral\config.signalcentral.json);
//              read by the launcher at start-up, so it applies after "Restart service"
// Files in "app" are replaced by the next release package unless they are marked protected: the list is kept
// in <data>/protected-files.json and the launcher copies those files from the old version into the new one.
//
// - GET /api/admin/files/roots
// - GET /api/admin/files/list?root=&path=
// - GET /api/admin/files/content?root=&path=
// - PUT /api/admin/files/content     { root, path, text, modified }   (previous content goes to <data>/backups/)
// - PUT /api/admin/files/protected   { path, protected }              (app root only)
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

export const PROTECTED_LIST = 'protected-files.json';
const MAX_EDIT_BYTES = 2 * 1024 * 1024;
const KEEP_BACKUPS = 10;

export function fileRoots({ dataDir, appDir, launcherConfig }) {
  const roots = {
    data: { id: 'data', label: 'Data (kept across updates)', path: dataDir, alwaysKept: true },
    app: { id: 'app', label: 'Application (running version)', path: appDir, alwaysKept: false }
  };
  if (launcherConfig) {
    roots.launcher = { id: 'launcher', label: 'Launcher settings', path: dirname(launcherConfig),
      onlyFile: basename(launcherConfig), alwaysKept: true, needsServiceRestart: true };
  }
  return roots;
}

// Launcher config: explicit from the launcher, else <runtimeDir>/../config.signalcentral.json (older launcher.js).
export function findLauncherConfig(env = process.env) {
  if (env.LAUNCHER_CONFIG) return env.LAUNCHER_CONFIG;
  if (!env.RUNTIME_DIR) return null;
  const guess = join(dirname(resolve(env.RUNTIME_DIR)), 'config.signalcentral.json');
  return existsSync(guess) ? guess : null;
}

const httpError = (status, message) => Object.assign(new Error(message), { status });

// Normalised relative path with forward slashes ('' = root). Rejects absolute paths and '..'.
export function cleanRelative(path) {
  const text = String(path ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (!text) return '';
  const parts = text.split('/');
  if (isAbsolute(text) || /^[a-zA-Z]:/.test(text) || parts.some(part => part === '..' || part === '.' || part === '')) {
    throw httpError(400, 'Invalid path.');
  }
  return parts.join('/');
}

// Resolves root + relative path and makes sure the real location (after links) is still inside the root.
async function locate(root, relPath, { mustExist = true } = {}) {
  const rel = cleanRelative(relPath);
  // A single-file root exposes that file only (not the rest of its folder).
  if (root.onlyFile && rel !== '' && rel !== root.onlyFile) throw httpError(403, `Only ${root.onlyFile} can be opened here.`);
  const absolute = resolve(root.path, ...(rel ? rel.split('/') : []));
  const inside = (base, target) => { const r = relative(base, target); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };
  if (!inside(root.path, absolute)) throw httpError(400, 'Invalid path.');
  if (mustExist) {
    if (!existsSync(absolute)) throw httpError(404, `Not found: ${rel || '/'}`);
    const [realRoot, realTarget] = await Promise.all([realpath(root.path), realpath(absolute)]);
    if (!inside(realRoot, realTarget)) throw httpError(400, 'The path points outside the allowed folder.');
  }
  return { rel, absolute };
}

export async function readProtected(dataDir) {
  try {
    const parsed = JSON.parse((await readFile(join(dataDir, PROTECTED_LIST), 'utf8')).replace(/^\uFEFF/, ''));
    return Array.isArray(parsed.paths) ? parsed.paths.filter(p => typeof p === 'string') : [];
  } catch {
    return [];
  }
}

async function writeAtomic(file, text) {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, text, 'utf8');
  await rename(temporary, file);
}

const isProtectedBy = (rel, list) => list.some(p => rel === p || rel.startsWith(`${p}/`));

async function backup(dataDir, rootId, rel, absolute) {
  const dir = join(dataDir, 'backups', rootId, ...dirname(rel).split('/').filter(p => p && p !== '.'));
  const name = rel.split('/').pop();
  await mkdir(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  await copyFile(absolute, join(dir, `${name}.${stamp}.bak`));
  const old = (await readdir(dir)).filter(f => f.startsWith(`${name}.`) && f.endsWith('.bak')).sort();
  for (const f of old.slice(0, Math.max(0, old.length - KEEP_BACKUPS))) await rm(join(dir, f), { force: true });
}

export function registerFileAdmin(app, { dataDir, appDir, launcherConfig = findLauncherConfig(), onFileSaved, shouldAuditFile }) {
  const roots = fileRoots({ dataDir, appDir, launcherConfig });
  const rootOf = id => {
    const root = roots[id];
    if (!root) throw httpError(400, 'Unknown root.');
    return root;
  };
  const handle = fn => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try { res.json(await fn(req)); }
    catch (error) { res.status(error.status || 500).json({ message: error.message }); }
  };

  app.get('/api/admin/files/roots', handle(async () => ({
    roots: Object.values(roots).map(({ id, label, path, alwaysKept, onlyFile, needsServiceRestart }) =>
      ({ id, label, path: onlyFile ? join(path, onlyFile) : path, alwaysKept, needsServiceRestart: Boolean(needsServiceRestart) })),
    managed: Boolean(process.env.RUNTIME_DIR)
  })));

  app.get('/api/admin/files/list', handle(async req => {
    const root = rootOf(req.query.root);
    await mkdir(root.path, { recursive: true });
    const { rel, absolute } = await locate(root, req.query.path);
    if (!(await stat(absolute)).isDirectory()) throw httpError(400, 'Not a folder.');
    const protectedList = root.alwaysKept ? [] : await readProtected(dataDir);
    const entries = [];
    for (const dirent of await readdir(absolute, { withFileTypes: true })) {
      if (root.onlyFile && dirent.name !== root.onlyFile) continue;
      const path = rel ? `${rel}/${dirent.name}` : dirent.name;
      let info = null;
      try { info = await stat(join(absolute, dirent.name)); } catch { /* broken link */ }
      entries.push({
        name: dirent.name, path,
        type: info?.isDirectory() ? 'folder' : 'file',
        size: info?.isFile() ? info.size : null,
        modified: info?.mtime.toISOString() ?? null,
        protected: root.alwaysKept || isProtectedBy(path, protectedList),
        protectedByParent: !root.alwaysKept && !protectedList.includes(path) && isProtectedBy(path, protectedList)
      });
    }
    entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'folder' ? -1 : 1));
    return { root: root.id, path: rel, absolute, alwaysKept: root.alwaysKept, needsServiceRestart: Boolean(root.needsServiceRestart), entries };
  }));

  app.get('/api/admin/files/content', handle(async req => {
    const root = rootOf(req.query.root);
    const { rel, absolute } = await locate(root, req.query.path);
    const info = await stat(absolute);
    if (!info.isFile()) throw httpError(400, 'Not a file.');
    if (info.size > MAX_EDIT_BYTES) throw httpError(413, `File is larger than ${MAX_EDIT_BYTES / 1048576} MB and cannot be opened here.`);
    const buffer = await readFile(absolute);
    if (buffer.includes(0)) throw httpError(415, 'This is a binary file and cannot be opened as text.');
    return { root: root.id, path: rel, text: buffer.toString('utf8'), size: info.size, modified: info.mtime.toISOString() };
  }));

  app.put('/api/admin/files/content', handle(async req => {
    const { root: rootId, path, text, modified } = req.body ?? {};
    const root = rootOf(rootId);
    if (typeof text !== 'string') throw httpError(400, 'Missing file content.');
    if (Buffer.byteLength(text) > MAX_EDIT_BYTES) throw httpError(413, 'Content is too large.');
    const { rel, absolute } = await locate(root, path);
    const info = await stat(absolute);
    if (!info.isFile()) throw httpError(400, 'Not a file.');
    if (modified && info.mtime.toISOString() !== modified) {
      throw httpError(409, 'The file was changed by someone else after you opened it. Open it again before saving.');
    }
    if (extname(rel).toLowerCase() === '.json') {
      try { JSON.parse(text.replace(/^\uFEFF/, '')); }
      catch (error) { throw httpError(400, `Not saved: the JSON is not valid (${error.message}).`); }
    }
    const audit = onFileSaved && shouldAuditFile?.(rel);
    const before = audit ? await readFile(absolute, 'utf8') : null;
    await backup(dataDir, root.id, rel, absolute);
    await writeAtomic(absolute, text);
    const saved = await stat(absolute);
    const historyWarning = audit ? await onFileSaved(req, root.id, rel, before, text) : undefined;
    return { saved: true, path: rel, size: saved.size, modified: saved.mtime.toISOString(),
      ...(historyWarning ? { historyWarning } : {}) };
  }));

  app.put('/api/admin/files/protected', handle(async req => {
    const { path, protected: on } = req.body ?? {};
    const { rel } = await locate(roots.app, path);
    if (!rel) throw httpError(400, 'The whole application folder cannot be protected.');
    const list = new Set(await readProtected(dataDir));
    if (on) list.add(rel); else list.delete(rel);
    const paths = [...list].sort();
    await writeAtomic(join(dataDir, PROTECTED_LIST), `${JSON.stringify({
      note: 'Files and folders (relative to the release folder) that the launcher copies from the running version into each new version.',
      paths
    }, null, 2)}\n`);
    return { paths };
  }));
}
