import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RESTART_CONFIRM, RESTART_SERVICE_CONFIRM, restartApplication } from './AppUpdate.jsx';

const formatSize = bytes => bytes == null ? '' : bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : bytes >= 1024 ? `${Math.round(bytes / 1024)} KB` : `${bytes} B`;

async function api(url, options) {
  const response = await fetch(url, { cache: 'no-store', ...options });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.message || `Request failed (${response.status}).`);
  return result;
}
const put = (url, body) => api(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// Admin card body: browse the data folder and the running version's folder, edit text files,
// and mark application files as protected so a new release package does not replace them.
export default function FileBrowser({ onChange } = {}) {
  const [roots, setRoots] = useState([]);
  const [root, setRoot] = useState('data');
  const [folder, setFolder] = useState(null);
  const [file, setFile] = useState(null); // { path, text, original, modified }
  const [message, setMessage] = useState(null); // { kind, text }
  const [busy, setBusy] = useState(false);
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);

  const openFolder = useCallback(async (rootId, path = '') => {
    try {
      const result = await api(`/api/admin/files/list?root=${encodeURIComponent(rootId)}&path=${encodeURIComponent(path)}`);
      if (active.current) { setRoot(rootId); setFolder(result); }
    } catch (error) {
      if (active.current) setMessage({ kind: 'error', text: error.message });
    }
  }, []);

  useEffect(() => {
    api('/api/admin/files/roots')
      .then(result => { setRoots(result.roots); openFolder('data'); })
      .catch(error => setMessage({ kind: 'error', text: error.message }));
  }, [openFolder]);

  const dirty = file && file.text !== file.original;
  useEffect(() => { onChange?.(!!dirty); }, [!!dirty]);
  const confirmDiscard = () => !dirty || window.confirm('Discard your unsaved changes?');

  async function openFile(path, rootId = root) {
    if (!confirmDiscard()) return;
    setMessage(null);
    try {
      const result = await api(`/api/admin/files/content?root=${encodeURIComponent(rootId)}&path=${encodeURIComponent(path)}`);
      setFile({ root: rootId, path: result.path, text: result.text, original: result.text, modified: result.modified });
    } catch (error) {
      setMessage({ kind: 'error', text: error.message });
    }
  }

  async function save() {
    setBusy(true);
    try {
      const result = await put('/api/admin/files/content', { root: file.root, path: file.path, text: file.text, modified: file.modified });
      setFile(current => ({ ...current, original: current.text, modified: result.modified }));
      const service = Boolean(roots.find(r => r.id === file.root)?.needsServiceRestart);
      const savedMessage = service
        ? `Saved ${file.path}. The previous version was backed up. The launcher reads this file only when it starts: restart the service to apply it.`
        : `Saved ${file.path}. The previous version was backed up. Restart the application to make sure every change is applied.`;
      setMessage({ kind: result.historyWarning ? 'error' : 'success', restart: service ? 'service' : 'app',
        text: `${savedMessage}${result.historyWarning ? ` ${result.historyWarning}` : ''}` });
      if (folder) openFolder(folder.root, folder.path);
    } catch (error) {
      setMessage({ kind: 'error', text: error.message });
    } finally {
      setBusy(false);
    }
  }

  async function toggleProtected(entry, on) {
    setFolder(current => ({ ...current, entries: current.entries.map(e => e.path === entry.path ? { ...e, protected: on } : e) }));
    try {
      await put('/api/admin/files/protected', { path: entry.path, protected: on });
      openFolder(folder.root, folder.path);
    } catch (error) {
      setMessage({ kind: 'error', text: error.message });
    }
  }

  async function restart(service) {
    if (!window.confirm(service ? RESTART_SERVICE_CONFIRM : RESTART_CONFIRM)) return;
    setBusy(true);
    await restartApplication(progress => active.current && setMessage(progress), () => active.current, { service });
    if (active.current) setBusy(false);
  }

  const crumbs = folder ? ['', ...(folder.path ? folder.path.split('/').map((_, i, parts) => parts.slice(0, i + 1).join('/')) : [])] : [];
  const currentRoot = roots.find(r => r.id === root);

  return <div className="file-browser">
    <div className="file-browser-bar">
      <div className="file-roots" role="tablist" aria-label="Folder">
        {roots.map(r => <button key={r.id} type="button" role="tab" aria-selected={root === r.id}
          className={root === r.id ? 'active' : ''} onClick={() => confirmDiscard() && (setFile(null), openFolder(r.id))}>{r.label}</button>)}
      </div>
    </div>
    {currentRoot && <p className="app-update-share">{currentRoot.needsServiceRestart ? 'File' : 'Folder'}: <code>{currentRoot.path}</code>{currentRoot.needsServiceRestart
      ? ' - launcher settings (port, release folder, data folder). Not changed by updates; applied after Restart service. Changing the port also needs the IIS site updated.'
      : currentRoot.alwaysKept
      ? ' - everything here is kept when the application is updated.'
      : ' - replaced by the next release package, except files and folders ticked as Keep on update.'}</p>}
    {message && <p className={`connection-result app-update-progress ${message.kind}`} role="status">{message.text}
      {message.restart && <> <button type="button" className="refresh-button inline" disabled={busy} onClick={() => restart(message.restart === 'service')}>
        {message.restart === 'service' ? 'Restart service' : 'Restart application'}</button></>}</p>}

    {file ? <div className="file-editor">
      <div className="file-editor-head">
        <strong><code>{file.path}</code>{dirty && ' (modified)'}</strong>
        <div className="app-update-actions">
          <button type="button" className="cancel-button" disabled={busy} onClick={() => confirmDiscard() && setFile(null)}>Close</button>
          <button type="button" className="save-button" disabled={busy || !dirty} onClick={save}>Save</button>
        </div>
      </div>
      <textarea aria-label={`Content of ${file.path}`} spellCheck={false} value={file.text} disabled={busy}
        onChange={event => setFile(current => ({ ...current, text: event.target.value }))}/>
    </div> : folder && <>
      <nav className="file-crumbs" aria-label="Current folder">
        {crumbs.map((path, i) => <React.Fragment key={path || 'root'}>
          {i > 0 && <span>/</span>}
          <button type="button" onClick={() => openFolder(folder.root, path)}>{path ? path.split('/').pop() : currentRoot?.label.split(' (')[0]}</button>
        </React.Fragment>)}
      </nav>
      <div className="app-update-table file-table"><table>
        <thead><tr><th>Name</th><th>Size</th><th>Modified</th><th title="Keep this file or folder when a new release package is installed">Keep on update</th><th></th></tr></thead>
        <tbody>
          {folder.entries.length === 0 && <tr><td colSpan="5" className="muted">Empty folder</td></tr>}
          {folder.entries.map(entry => <tr key={entry.path}>
            <td><button type="button" className="file-link" onClick={() => entry.type === 'folder' ? openFolder(folder.root, entry.path) : openFile(entry.path)}>
              {entry.type === 'folder' ? <strong>{entry.name}/</strong> : entry.name}</button></td>
            <td>{formatSize(entry.size)}</td>
            <td>{entry.modified ? new Date(entry.modified).toLocaleString() : ''}</td>
            <td><input type="checkbox" aria-label={`Keep ${entry.path} on update`} checked={entry.protected}
              disabled={folder.alwaysKept || entry.protectedByParent}
              title={folder.alwaysKept ? 'Always kept: updates do not touch this folder' : entry.protectedByParent ? 'Kept because its folder is ticked' : ''}
              onChange={event => toggleProtected(entry, event.target.checked)}/></td>
            <td><button type="button" className="refresh-button" aria-label={`${entry.type === 'folder' ? 'Open' : 'Edit'} ${entry.path}`}
              onClick={() => entry.type === 'folder' ? openFolder(folder.root, entry.path) : openFile(entry.path)}>{entry.type === 'folder' ? 'Open' : 'Edit'}</button></td>
          </tr>)}
        </tbody>
      </table></div>
    </>}
  </div>;
}
