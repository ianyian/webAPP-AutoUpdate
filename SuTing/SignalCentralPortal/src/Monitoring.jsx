import React, { useEffect, useRef, useState } from 'react';
import ResultTables from './ResultTables.jsx';

const groups = ['ERP', 'Customer', 'Internal'];
const filters = ['All signals', 'Failed', 'Overdue', 'OK', 'Unknown', 'Not loaded'];
const statusClass = status => ({ OK:'tile-ok', Failed:'tile-failed', Overdue:'tile-overdue', Unknown:'tile-unknown' })[status] || 'tile-not-loaded';
const filterClass = name => name === 'All signals' ? 'all' : statusClass(name).replace('tile-', '');
const DISPLAY_MODE_KEY = 'signal-central-display-mode';
const LAYOUT_KEY = 'signal-central-signals-layout';
// category: tiles grouped by ERP / Customer / Internal (default).
// ticker: healthy signals scroll past in a strip, problems are pinned large below, worst first.
// compact: the grouped tiles, smaller, for many signals on one screen.
export const layouts = [['category', 'By category'], ['ticker', 'Ticker + alerts'], ['compact', 'Compact tiles']];
const SEVERITY = { Failed: 0, Overdue: 1, Unknown: 2 };
const readLayout = () => { try { const value = localStorage.getItem(LAYOUT_KEY); return layouts.some(([id]) => id === value) ? value : 'category'; } catch { return 'category'; } };

// "just now", "5 min ago", "3 h ago", "2 d ago": readable from a distance; the exact time is in the tooltip.
function ago(value, now) {
  const minutes = Math.max(0, Math.round((now - new Date(value).getTime()) / 60000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} d ago`;
}

const signalKey = signal => `${signal.type || 'file'}:${signal.code}`;
// File and SFTP signals share the file-browser API shape under different prefixes.
const filesApi = signal => signal.type === 'sftp' ? '/api/monitoring-sftp' : '/api/monitoring';
const typeName = signal => ({ sql: 'SQL', sftp: 'SFTP' })[signal.type] || 'FILE';

async function jsonResponse(response) {
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.message || 'Monitoring request failed.');
    error.resultSets = data.resultSets;
    error.checkedAt = data.checkedAt;
    throw error;
  }
  return data;
}

function SqlResults({ signal, result, refreshing, onClose }) {
  return <dialog className="content-dialog flow-results-dialog" ref={element => { if (element && !element.open) element.showModal(); }} onCancel={onClose} onClose={onClose} aria-labelledby="sql-results-heading">
    <div className="content-dialog-heading"><h2 id="sql-results-heading">{signal.code} - Query results</h2><button className="refresh-button" onClick={onClose}>Close</button></div>
    {refreshing && <p role="status">Refreshing results...</p>}
    {result?.checkedAt && <p>Checked {new Date(result.checkedAt).toLocaleString()}</p>}
    {result?.reasons?.map((reason, index) => <p className="connection-result error" role="alert" key={index}>{reason}</p>)}
    {!result && !refreshing && <p>No query results available.</p>}
    {!result && refreshing && <p>Waiting for query results.</p>}
    {result?.resultSets?.length > 0 && <ResultTables resultSets={result.resultSets} regionPrefix="SQL query"/>}
    {result && !result.resultSets?.length && <p>No query result tables available.</p>}
  </dialog>;
}

async function fileContent(signalConfig, id, signal) {
  const response = await fetch(`${filesApi(signalConfig)}/${encodeURIComponent(signalConfig.code)}/files/${id}`, { cache: 'no-store', signal });
  if (!response.ok) {
    const data = await response.json();
    throw new Error(data.message || 'Unable to read the file.');
  }
  return response.text();
}

function FileBrowser({ signal, result, onClose, onRefresh }) {
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState(null);
  const [searchError, setSearchError] = useState('');
  const [content, setContent] = useState(null);
  const [previewFile, setPreviewFile] = useState(null);
  const [contentError, setContentError] = useState('');
  const [loadingContent, setLoadingContent] = useState(false);
  const contentRequest = useRef(null);
  const previewDialog = useRef(null);
  const previewTrigger = useRef(null);
  useEffect(() => () => contentRequest.current?.abort(), []);
  useEffect(() => {
    const search = query.trim().toLocaleLowerCase();
    setSearchError('');
    if (!search || !result?.paths) { setMatches(null); return; }
    const controller = new AbortController();
    setMatches(null);
    const timer = setTimeout(async () => {
      try {
        const data = await fetch(`${filesApi(signal)}/${encodeURIComponent(signal.code)}/search?q=${encodeURIComponent(search)}`, { cache: 'no-store', signal: controller.signal }).then(jsonResponse);
        if (!Array.isArray(data.matches)) throw new Error('Invalid search result.');
        if (!controller.signal.aborted) setMatches(new Set(data.matches));
      } catch (error) {
        if (!controller.signal.aborted) setSearchError(`Search could not be completed: ${error.message}`);
      }
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, result, signal]);
  const openFile = async (file, trigger) => {
    previewTrigger.current = trigger;
    contentRequest.current?.abort();
    const controller = new AbortController();
    contentRequest.current = controller;
    setPreviewFile(file); setContent(null); setContentError(''); setLoadingContent(true);
    try {
      const text = await fileContent(signal, file.id, controller.signal);
      if (!controller.signal.aborted) setContent({ name: file.name, text });
    } catch (error) {
      if (!controller.signal.aborted) setContentError(error.message);
    } finally {
      if (!controller.signal.aborted) setLoadingContent(false);
    }
  };
  const closePreview = () => {
    contentRequest.current?.abort();
    previewDialog.current?.close();
    setPreviewFile(null); setContent(null); setContentError(''); setLoadingContent(false);
    if (previewTrigger.current?.isConnected) previewTrigger.current.focus();
  };
  return <><dialog className="content-dialog signal-files-dialog" ref={element => { if (element && !element.open) element.showModal(); }} onCancel={onClose} onClose={onClose} aria-labelledby="signal-files-heading">
    <div className="signal-files-header">
      <div><p className="signal-dialog-eyebrow">{signal.type === 'sftp' ? 'SFTP SIGNAL' : 'FILE-BASED SIGNAL'}</p><h2 id="signal-files-heading">{signal.code} files</h2><p>{signal.type === 'sftp' ? `Browse matching files on SFTP server ${signal.server}.` : 'Browse matching files across configured paths.'}</p></div>
      <div className="monitoring-actions"><button className="refresh-button" onClick={onRefresh}>Refresh files</button><button className="cancel-button" onClick={onClose}>Close</button></div>
    </div>
    <label className="signal-file-search">Search files and contents<input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search filename or content"/></label>
    {query.trim() && !matches && !searchError && <p role="status">Searching file contents...</p>}
    {searchError && <p className="connection-result error" role="alert">{searchError}</p>}
    {!result && <p role="status">Loading files...</p>}
    {result && !result.paths && <p className="connection-result error" role="alert">{result.reasons.join(' ')}</p>}
    {result?.paths.map((path, index) => {
      const visibleFiles = path.error ? [] : path.files.filter(file => !query.trim() || matches?.has(file.id));
      return <section className="signal-file-path" key={index}>
        <div className="signal-file-path-heading"><div><h3>{path.role}</h3><p>{path.path}</p></div>{!path.error && (!query.trim() || matches) && <span className="signal-file-count">{visibleFiles.length} {visibleFiles.length === 1 ? 'file' : 'files'}</span>}</div>
        {path.error ? <p className="folder-error" role="alert">{path.error}</p> : <>
          {visibleFiles.length > 0 && <ul>
            {visibleFiles.map(file => <li key={file.id}><button className="signal-file-link" onClick={event => openFile(file, event.currentTarget)}>{file.name}</button><span>Created {new Date(file.created).toLocaleString()}</span></li>)}
          </ul>}
          {visibleFiles.length === 0 && (!query.trim() || matches) && <p className="signal-file-empty">{query.trim() && path.files.length ? 'No files match your search.' : 'No matching files.'}</p>}
        </>}
      </section>;
    })}
  </dialog>
  {previewFile && <dialog className="content-dialog signal-preview-dialog" ref={element => { previewDialog.current = element; if (element && !element.open) element.showModal(); }} onCancel={event => { event.preventDefault(); closePreview(); }} aria-labelledby="signal-preview-heading">
    <div className="signal-preview-header"><div><p className="signal-dialog-eyebrow">FILE PREVIEW</p><h2 id="signal-preview-heading">{previewFile.name}</h2><p>{signal.code} &middot; Created {new Date(previewFile.created).toLocaleString()}</p></div><button className="cancel-button" onClick={closePreview}>Close preview</button></div>
    {contentError && <p className="connection-result error" role="alert">{contentError}</p>}
    {loadingContent && <p role="status">Loading file content...</p>}
    {content && <pre className="signal-preview-content">{content.text || '(Empty file)'}</pre>}
  </dialog>}</>;
}

export default function Monitoring() {
  const [signals, setSignals] = useState([]);
  const [results, setResults] = useState({});
  const [refreshing, setRefreshing] = useState({});
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [hours, setHours] = useState(24);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('All signals');
  const [selected, setSelected] = useState(null);
  const [generation, setGeneration] = useState(0);
  const refreshers = useRef({});
  const [now, setNow] = useState(Date.now());
  const [displayMode, setDisplayMode] = useState(() => localStorage.getItem(DISPLAY_MODE_KEY) === 'on');
  const [layout, setLayout] = useState(readLayout);
  useEffect(() => { try { localStorage.setItem(LAYOUT_KEY, layout); } catch { /* storage unavailable: keep the choice for this visit */ } }, [layout]);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(timer); }, []);
  useEffect(() => {
    document.body.classList.toggle('display-mode', displayMode);
    localStorage.setItem(DISPLAY_MODE_KEY, displayMode ? 'on' : 'off');
    return () => document.body.classList.remove('display-mode');
  }, [displayMode]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError('');
    fetch('/api/monitoring', { cache: 'no-store', signal: controller.signal }).then(jsonResponse)
      .then(data => { if (!Array.isArray(data)) throw new Error('Invalid monitoring signal list.'); setSignals(data); })
      .catch(error => { if (!controller.signal.aborted) setError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [generation]);
  useEffect(() => {
    const controller = new AbortController();
    const timers = new Map();
    const busy = new Set();
    setResults({});
    setRefreshing({});
    const load = async signal => {
      const key = signalKey(signal);
      if (busy.has(key)) return;
      busy.add(key);
      setRefreshing(current => ({ ...current, [key]: true }));
      clearTimeout(timers.get(key));
      try {
        const url = signal.type === 'sql' ? `/api/monitoring-sql/${encodeURIComponent(signal.code)}?hours=${hours}` : `${filesApi(signal)}/${encodeURIComponent(signal.code)}?hours=${hours}`;
        const data = await fetch(url, { cache: 'no-store', signal: controller.signal }).then(jsonResponse);
        if (!controller.signal.aborted) setResults(current => ({ ...current, [key]: data }));
      } catch (error) {
        if (!controller.signal.aborted) setResults(current => ({ ...current, [key]: { status: 'Unknown', reasons: [error.message], count: null, paths: null, resultSets: error.resultSets, checkedAt: error.checkedAt } }));
      } finally {
        busy.delete(key);
        if (!controller.signal.aborted) {
          setRefreshing(current => {
            const next = { ...current };
            delete next[key];
            return next;
          });
          if (signal.autoRefresh > 0) timers.set(key, setTimeout(() => load(signal), signal.autoRefresh * 60000));
        }
      }
    };
    refreshers.current = Object.fromEntries(signals.map(signal => [signalKey(signal), () => load(signal)]));
    signals.forEach(load);
    return () => { controller.abort(); timers.forEach(clearTimeout); refreshers.current = {}; };
  }, [signals, hours]);
  const statusOf = signal => results[signalKey(signal)]?.status || 'Not loaded';
  const visible = signals.filter(signal => (filter === 'All signals' || statusOf(signal) === filter) &&
    `${signal.code} ${signal.description}`.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  const renderTile = signal => {
        const key = signalKey(signal);
        const result = results[key];
        const isSql = signal.type === 'sql';
        const status = statusOf(signal);
        const reasons = [...(isSql && result?.errorMessage ? [result.errorMessage] : []), ...(result?.reasons || [])];
        const contents = <>
          {isSql && <span className="tile-connection"><span>Server: {signal.server}</span><span>Database: {signal.database}</span></span>}
          {signal.type === 'sftp' && <span className="tile-connection"><span title={signal.host}>SFTP: {signal.server}</span></span>}
          <span className="tile-heading"><strong title={signal.code}>{signal.code}</strong><span>{typeName(signal)} · {signal.direction === 'Inbound' ? 'IN' : 'OUT'}</span></span>
          <span className="tile-description">{signal.description}</span>
          <span className="tile-count">{!isSql && <><span className="tile-number">{result?.count ?? '—'}</span>{' '}</>}<span className="tile-status">{status}</span></span>
          {!isSql && <span className="tile-meta" title={result?.latest ? `Latest arrival ${new Date(result.latest).toLocaleString()}` : undefined}>{result?.latest ? `Last file ${ago(result.latest, now)}` : 'No arrival available'}</span>}
          {reasons.length > 0 && <span className="tile-reason" title={reasons.join(' ')}>{reasons[0]}</span>}
          <span className="tile-footer"><span title={result?.checkedAt ? new Date(result.checkedAt).toLocaleString() : undefined}>{result?.checkedAt ? `Checked ${new Date(result.checkedAt).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' })}` : 'Not checked'}</span>{signal.autoRefresh > 0 && <span className="tile-auto">AUTO {signal.autoRefresh} min</span>}</span>
          {refreshing[key] && <span className="tile-refreshing" aria-hidden="true"><span className="tile-refresh-spinner"/>Refreshing...</span>}
        </>;
        return <article className={`monitoring-tile ${statusClass(result?.status)}`} style={{ '--tile-colour': signal.colour }} key={key}>
          <button className="signal-tile-main" onClick={() => setSelected(key)} aria-label={isSql ? `Open ${signal.code} SQL query results` : `Open ${signal.code} files`}>{contents}</button>
          <span className="tile-refresh-announcement" role="status">{refreshing[key] ? `Refreshing ${signal.code} ${isSql ? 'SQL' : signal.type === 'sftp' ? 'SFTP' : 'file'} signal` : ''}</span>
          <button className="tile-refresh" aria-label={`Refresh ${signal.code}${isSql ? ' SQL signal' : ''}`} disabled={!!refreshing[key]} onClick={() => refreshers.current[key]?.()}>↻</button>
        </article>;
  };
  const reasonsOf = signal => { const result = results[signalKey(signal)]; return [...(signal.type === 'sql' && result?.errorMessage ? [result.errorMessage] : []), ...(result?.reasons || [])]; };
  const typeLabel = signal => `${typeName(signal)} · ${signal.direction === 'Inbound' ? 'IN' : 'OUT'}`;
  const tickerLayout = () => {
    const latestOf = signal => { const latest = results[signalKey(signal)]?.latest; return latest ? new Date(latest).getTime() : 0; };
    const problems = visible.filter(signal => statusOf(signal) in SEVERITY)
      .sort((a, b) => SEVERITY[statusOf(a)] - SEVERITY[statusOf(b)] || latestOf(a) - latestOf(b) || a.code.localeCompare(b.code));
    const healthy = visible.filter(signal => !(statusOf(signal) in SEVERITY))
      .sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group) || a.tileOrder - b.tileOrder || a.code.localeCompare(b.code));
    const okCount = healthy.filter(signal => statusOf(signal) === 'OK').length;
    // Repeat the chips so one copy is always wider than the screen, then run two copies for a seamless loop.
    const copies = healthy.length ? Math.max(1, Math.ceil(12 / healthy.length)) : 0;
    const strip = Array.from({ length: copies }, () => healthy).flat();
    const chip = (signal, index, hidden) => {
      const key = signalKey(signal);
      const result = results[key];
      return <button key={`${hidden ? 'b' : 'a'}${index}`} className={`ticker-chip ${statusOf(signal) === 'OK' ? '' : 'ticker-chip-pending'}`} tabIndex={hidden || index >= healthy.length ? -1 : undefined} aria-hidden={hidden || index >= healthy.length ? true : undefined} onClick={() => setSelected(key)} aria-label={`Open ${signal.code}`}>
        <span className="ticker-code">{signal.code}</span>
        <span className="ticker-count">{signal.type === 'sql' ? 'SQL' : result?.count ?? '—'}</span>
        <span className="ticker-meta">{signal.group} · {typeLabel(signal)}</span>
        <span className="ticker-meta ticker-age">{statusOf(signal) === 'OK' ? (result?.latest ? ago(result.latest, now) : 'OK') : 'Checking...'}</span>
      </button>;
    };
    return <>
      <section className="signal-ticker" aria-label="Signals running normally">
        <div className="ticker-label"><span className="filter-dot" aria-hidden="true"/>OK <strong>{okCount}</strong></div>
        <div className="ticker-viewport">{healthy.length ? <div className="ticker-track" style={{ '--ticker-duration': `${Math.max(30, strip.length * 5)}s` }}>{strip.map((signal, index) => chip(signal, index, false))}{strip.map((signal, index) => chip(signal, index, true))}</div> : <p className="ticker-empty">No healthy signals right now.</p>}</div>
      </section>
      <section className="signal-alerts" aria-labelledby="signal-alerts-heading">
        <h2 id="signal-alerts-heading">Needs attention <span>{problems.length ? `${problems.length} ${problems.length === 1 ? 'signal' : 'signals'}, worst first` : ''}</span></h2>
        {problems.length === 0 && healthy.length > 0 && <p className="alerts-all-ok">{okCount === healthy.length ? 'All signals OK' : 'No problems found so far'}</p>}
        <div className={`alert-grid${problems.length <= 3 ? ' alert-grid-few' : ''}`}>{problems.map(signal => {
          const key = signalKey(signal);
          const result = results[key];
          const status = statusOf(signal);
          const reasons = reasonsOf(signal);
          return <article className={`alert-card alert-${status.toLowerCase()}`} key={key}>
            <button className="alert-main" onClick={() => setSelected(key)} aria-label={`Open ${signal.code} ${signal.type === 'sql' ? 'SQL query results' : 'files'}`}>
              <span className="alert-heading"><strong title={signal.code}>{signal.code}</strong><span className="alert-status"><span className="alert-dot" aria-hidden="true"/>{status}</span></span>
              <span className="alert-meta">{signal.group} · {typeLabel(signal)}{signal.type !== 'sql' && result?.count != null ? ` · ${result.count} ${result.count === 1 ? 'file' : 'files'}` : ''}</span>
              {reasons.length > 0 && <span className="alert-reason" title={reasons.join(' ')}>{reasons[0]}</span>}
              <span className="alert-age"><span>{signal.type === 'sql' ? 'Checked' : 'Last file'}</span><b>{signal.type === 'sql' ? (result?.checkedAt ? ago(result.checkedAt, now) : 'Not checked') : (result?.latest ? ago(result.latest, now) : 'No arrival available')}</b></span>
            </button>
            <button className="tile-refresh" aria-label={`Refresh ${signal.code}${signal.type === 'sql' ? ' SQL signal' : ''}`} disabled={!!refreshing[key]} onClick={() => refreshers.current[key]?.()}>↻</button>
          </article>;
        })}</div>
      </section>
    </>;
  };
  const selectedSignal = signals.find(signal => signalKey(signal) === selected);
  return <div className="signals-monitoring">
    <div className="signals-toolbar"><div><p className="eyebrow">WORKSPACE / MONITORING</p><h1>Signals</h1><p>Click a file tile to browse files or a SQL tile to view query results. Tiles marked AUTO refresh themselves.</p></div>
      <div className="signals-controls"><input aria-label="Find signal" value={query} onChange={event => setQuery(event.target.value)} placeholder="Find signal..."/><select aria-label="Time window" value={hours} onChange={event => setHours(Number(event.target.value))}><option value={1}>Last hour</option><option value={6}>Last 6 hours</option><option value={24}>Last 24 hours</option><option value={168}>Last 7 days</option><option value={720}>Last 30 days</option></select><select aria-label="Dashboard layout" value={layout} onChange={event => setLayout(event.target.value)}>{layouts.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select><button className="cancel-button" onClick={() => setDisplayMode(value => !value)} title="Hide navigation for a wall screen">{displayMode ? 'Exit display mode' : 'Display mode'}</button><button className="save-button" onClick={() => setGeneration(value => value + 1)}>Refresh all</button></div>
    </div>
    {error && <p className="connection-result error" role="alert">{error}</p>}
    {loading && <p role="status">Loading signals...</p>}
    <div className="signal-filters">{filters.map(name => <button key={name} className={`filter-${filterClass(name)} ${filter === name ? 'selected' : ''}`} aria-pressed={filter === name} onClick={() => setFilter(name)}><span className="filter-dot" aria-hidden="true"/>{name} <strong>{name === 'All signals' ? signals.length : signals.filter(signal => statusOf(signal) === name).length}</strong></button>)}</div>
    {!loading && !error && !signals.length && <p>No enabled signals configured in Monitoring Settings.</p>}
    {!loading && signals.length > 0 && !visible.length && <p>No signals match the current filters.</p>}
    {layout === 'ticker' ? tickerLayout() : groups.map(group => {
      const items = visible.filter(signal => signal.group === group).sort((a, b) => a.tileOrder - b.tileOrder || a.code.localeCompare(b.code));
      const problems = items.filter(signal => ['Failed', 'Overdue', 'Unknown'].includes(statusOf(signal))).length;
      return items.length > 0 && <section className="signal-group" key={group}><h2>{group} <span>{items.length} {items.length === 1 ? 'signal' : 'signals'}{problems > 0 && <> · <b>{problems} need attention</b></>}</span></h2><div className={`signal-tile-grid${layout === 'compact' ? ' compact' : ''}`}>{items.map(renderTile)}</div></section>;
    })}
    {selectedSignal && (selectedSignal.type === 'sql'
      ? <SqlResults signal={selectedSignal} result={results[signalKey(selectedSignal)]} refreshing={refreshing[signalKey(selectedSignal)]} onClose={() => setSelected(null)}/>
      : <FileBrowser key={signalKey(selectedSignal)} signal={selectedSignal} result={results[signalKey(selectedSignal)]} onClose={() => setSelected(null)} onRefresh={() => refreshers.current[signalKey(selectedSignal)]?.()}/>)}
  </div>;
}
