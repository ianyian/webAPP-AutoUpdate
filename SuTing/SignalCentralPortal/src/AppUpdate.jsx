import React, { useCallback, useEffect, useRef, useState } from 'react';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const formatSize = bytes => bytes == null ? '' : bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
const isOlder = (a, b) => {
  const pa = a.split('.').map(Number), pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] < pb[i];
  return false;
};

// The launcher writes its status messages in Chinese; show English text here.
const statusText = status => ({
  installing: 'Copying and extracting the package...',
  switching: 'Restarting the application...',
  success: `Updated to v${status.target}.`,
  rolledBack: `v${status.target} failed to start. Rolled back to v${status.from}.`,
  failed: `Update to v${status.target} failed: ${status.message}`
})[status.state] || status.message;

export const RESTART_SERVICE_CONFIRM = 'Restart the Signal Central service now? The launcher re-reads its settings file and starts the application again. The site is unavailable for about 10-20 seconds.';
export const RESTART_CONFIRM = 'Restart the application now? It reloads configuration.json and the monitored folders. Users will lose the connection for a few seconds.';

// Asks the launcher to restart the running version and reloads the page once a new process answers.
// setProgress receives { kind: 'busy' | 'success' | 'error', text }.
// With { service: true } the launcher restarts as well (re-reads its own config file); the Windows service starts it again.
export async function restartApplication(setProgress, isActive = () => true, { service = false } = {}) {
  setProgress({ kind: 'busy', text: 'Restart requested...' });
  let request;
  try {
    const response = await fetch(service ? '/api/admin/app-update/restart-service' : '/api/admin/app-update/restart', { method: 'POST' });
    request = await response.json().catch(() => ({}));
    if (response.status !== 202) throw new Error(request.message || `Restart request failed (${response.status}).`);
  } catch (requestError) {
    setProgress({ kind: 'error', text: requestError.message });
    return;
  }
  // Done when /api/version answers from a new process (startedAt changes).
  const deadline = Date.now() + 2 * 60 * 1000;
  while (isActive() && Date.now() < deadline) {
    await sleep(1500);
    try {
      const status = await (await fetch('/api/admin/app-update/status', { cache: 'no-store' })).json();
      if (status.action?.startsWith('restart') && status.id === request.id && status.state === 'failed') {
        setProgress({ kind: 'error', text: 'The application did not come back after the restart. Check the service log on the server.' });
        return;
      }
      const running = await (await fetch('/api/version', { cache: 'no-store' })).json();
      if (running.startedAt && running.startedAt !== request.startedAt) {
        setProgress({ kind: 'success', text: 'Application restarted. Reloading...' });
        await sleep(1500);
        window.location.reload();
        return;
      }
      setProgress({ kind: 'busy', text: 'Restarting the application...' });
    } catch {
      setProgress({ kind: 'busy', text: 'Application is restarting...' });
    }
  }
  if (isActive()) setProgress({ kind: 'error', text: 'Timed out waiting for the restart. Check the service log on the server.' });
}

// Small badge showing the running version; used in the top bars.
export function VersionBadge() {
  const [version, setVersion] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/version', { cache: 'no-store', signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then(info => setVersion(info?.version ?? null))
      .catch(() => {});
    return () => controller.abort();
  }, []);
  if (!version) return null;
  return <span className="version-badge" title="Running application version">{version === 'dev' ? 'dev build' : `v${version}`}</span>;
}

// Admin card body: lists release packages, switches versions and restarts the app through the launcher.
export default function AppUpdate() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState(null); // { kind: 'busy' | 'success' | 'error', text }
  const busy = progress?.kind === 'busy';
  const active = useRef(true);

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/admin/app-update/releases', { cache: 'no-store' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'Unable to load release packages.');
      if (active.current) { setData(result); setError(''); }
    } catch (loadError) {
      if (active.current) setError(loadError.message);
    }
  }, []);

  useEffect(() => { active.current = true; load(); return () => { active.current = false; }; }, [load]);

  async function update(version) {
    if (!window.confirm(`Switch the application to v${version}? Users will lose the connection for a few seconds while it restarts.`)) return;
    setProgress({ kind: 'busy', text: 'Update requested...' });
    try {
      const response = await fetch('/api/admin/app-update', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version })
      });
      if (response.status !== 202) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.message || `Update request failed (${response.status}).`);
      }
    } catch (requestError) {
      setProgress({ kind: 'error', text: requestError.message });
      return;
    }
    // The API restarts during the update, so failed requests are expected; keep polling.
    const deadline = Date.now() + 5 * 60 * 1000;
    while (active.current && Date.now() < deadline) {
      await sleep(1500);
      try {
        const status = await (await fetch('/api/admin/app-update/status', { cache: 'no-store' })).json();
        if (status.target === version && (status.state === 'failed' || status.state === 'rolledBack')) {
          setProgress({ kind: 'error', text: statusText(status) });
          load();
          return;
        }
        if (status.target === version && status.state !== 'success') setProgress({ kind: 'busy', text: statusText(status) });
        const running = await (await fetch('/api/version', { cache: 'no-store' })).json();
        if (running.version === version && status.state === 'success') {
          setProgress({ kind: 'success', text: `Updated to v${version}. Reloading...` });
          await sleep(1500);
          window.location.reload();
          return;
        }
      } catch {
        setProgress({ kind: 'busy', text: 'Application is restarting...' });
      }
    }
    if (active.current) setProgress({ kind: 'error', text: 'Timed out waiting for the update. Check the launcher log on the server.' });
  }

  async function restart() {
    if (!window.confirm(RESTART_CONFIRM)) return;
    await restartApplication(setProgress, () => active.current);
  }

  if (error) return <p className="connection-result error">{error}</p>;
  if (!data) return <p className="connection-result" role="status">Loading release packages...</p>;

  const { current, latest } = data;
  const canUpdate = data.managed && latest && latest !== current;
  return <div className="app-update">
    <div className="app-update-summary">
      <div><span>Running version</span><strong>{current === 'dev' ? 'dev build' : `v${current}`}</strong></div>
      <div><span>Latest on share</span><strong>{latest ? `v${latest}` : '-'}</strong></div>
      <div className="app-update-actions">
        <button type="button" className="cancel-button" disabled={busy} onClick={load}>Refresh list</button>
        <button type="button" className="cancel-button" disabled={busy || !data.managed} onClick={restart}
          title={data.managed ? 'Restart the application to apply changes to configuration.json or monitored folders' : 'Restart needs the launcher'}>
          Restart application
        </button>
        <button type="button" className="save-button" disabled={busy || !canUpdate} onClick={() => update(latest)}>
          {!data.managed ? 'Update needs launcher' : canUpdate ? `Update to v${latest}` : 'Up to date'}
        </button>
      </div>
    </div>
    {!data.managed && <p className="connection-result certificate-warning">This instance was not started by the launcher (for example <code>npm run dev</code> or <code>npm start</code>), so it can list packages but cannot install them. To install or roll back, stop it and start <code>node launcher\launcher.js config.signalcentral.example.json</code> from the repository folder (or F5 → <strong>Signal Central (launcher, auto-update)</strong> in VS Code).</p>}
    {data.share && <p className="app-update-share">Release share: <code>{data.share}</code></p>}
    {data.shareError && <p className="connection-result error">{data.shareError}</p>}
    {progress && <p className={`connection-result app-update-progress ${progress.kind}`} role="status">{progress.text}</p>}
    {data.releases.length > 0 && <div className="app-update-table"><table>
      <thead><tr><th>Version</th><th>Package</th><th>Size</th><th>Created</th><th>Status</th><th></th></tr></thead>
      <tbody>{data.releases.map(release => <tr key={release.version} className={release.current ? 'current' : ''}>
        <td><strong>v{release.version}</strong></td>
        <td>{release.file || <span className="muted">installed only</span>}</td>
        <td>{formatSize(release.size)}</td>
        <td>{release.modified ? new Date(release.modified).toLocaleString() : ''}</td>
        <td>
          {release.current && <span className="release-tag running">Running</span>}
          {release.installed && !release.current && <span className="release-tag">Installed</span>}
          {release.version === latest && <span className="release-tag latest">Latest</span>}
        </td>
        <td>{!release.current && data.managed && <button type="button" className="refresh-button" disabled={busy} onClick={() => update(release.version)}>
          {current !== 'dev' && isOlder(release.version, current) ? 'Roll back' : 'Install'}
        </button>}</td>
      </tr>)}</tbody>
    </table></div>}
    {data.releases.length === 0 && !data.shareError && <p className="connection-result">No release packages found.</p>}
  </div>;
}
