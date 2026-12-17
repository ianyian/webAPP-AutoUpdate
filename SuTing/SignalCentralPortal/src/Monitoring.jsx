import React, { useEffect, useRef, useState } from 'react';
import ResultTables from './ResultTables.jsx';

const groups = ['ERP', 'Customer', 'Internal'];
const filters = ['All signals', 'Failed', 'Overdue', 'OK', 'Unknown', 'Not loaded'];
const statusClass = status => ({ OK:'tile-ok', Failed:'tile-failed', Overdue:'tile-overdue', Unknown:'tile-unknown' })[status] || 'tile-not-loaded';
const filterClass = name => name === 'All signals' ? 'all' : statusClass(name).replace('tile-', '');
const DISPLAY_MODE_KEY = 'signal-central-display-mode';

// "just now", "5 min ago", "3 h ago", "2 d ago": readable from a distance; the exact time is in the tooltip.
function ago(value, now) {
  const minutes = Math.max(0, Math.round((now - new Date(value).getTime()) / 60000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / 1440)} d ago`;
}

const signalKey = signal => `${signal.type === 'sql' ? 'sql' : 'file'}:${signal.code}`;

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

async function fileContent(code, id, signal) {
  const response = await fetch(`/api/monitoring/${encodeURIComponent(code)}/files/${id}`, { cache: 'no-store', signal });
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
        const data = await fetch(`/api/monitoring/${encodeURIComponent(signal.code)}/search?q=${encodeURIComponent(search)}`, { cache: 'no-store', signal: controller.signal }).then(jsonResponse);
        if (!Array.isArray(data.matches)) throw new Error('Invalid search result.');
        if (!controller.signal.aborted) setMatches(new Set(data.matches));
      } catch (error) {
        if (!controller.signal.aborted) setSearchError(`Search could not be completed: ${error.message}`);
      }
    }, 300);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, result, signal.code]);
  const openFile = async (file, trigger) => {
    previewTrigger.current = trigger;
    contentRequest.current?.abort();
    const controller = new AbortController();
    contentRequest.current = controller;
    setPreviewFile(file); setContent(null); setContentError(''); setLoadingContent(true);
    try {
      const text = await fileContent(signal.code, file.id, controller.signal);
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
      <div><p className="signal-dialog-eyebrow">FILE-BASED SIGNAL</p><h2 id="signal-files-heading">{signal.code} files</h2><p>Browse matching files across configured paths.</p></div>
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
        const url = signal.type === 'sql' ? `/api/monitoring-sql/${encodeURIComponent(signal.code)}?hours=${hours}` : `/api/monitoring/${encodeURIComponent(signal.code)}?hours=${hours}`;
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
  const selectedSignal = signals.find(signal => signalKey(signal) === selected);
  return <div className="signals-monitoring">
    <div className="signals-toolbar"><div><p className="eyebrow">WORKSPACE / MONITORING</p><h1>Signals</h1><p>Click a file tile to browse files or a SQL tile to view query results. Tiles marked AUTO refresh themselves.</p></div>
      <div className="signals-controls"><input aria-label="Find signal" value={query} onChange={event => setQuery(event.target.value)} placeholder="Find signal..."/><select aria-label="Time window" value={hours} onChange={event => setHours(Number(event.target.value))}><option value={1}>Last hour</option><option value={6}>Last 6 hours</option><option value={24}>Last 24 hours</option><option value={168}>Last 7 days</option><option value={720}>Last 30 days</option></select><button className="cancel-button" onClick={() => setDisplayMode(value => !value)} title="Hide navigation for a wall screen">{displayMode ? 'Exit display mode' : 'Display mode'}</button><button className="save-button" onClick={() => setGeneration(value => value + 1)}>Refresh all</button></div>
    </div>
    {error && <p className="connection-result error" role="alert">{error}</p>}
    {loading && <p role="status">Loading signals...</p>}
    <div className="signal-filters">{filters.map(name => <button key={name} className={`filter-${filterClass(name)} ${filter === name ? 'selected' : ''}`} aria-pressed={filter === name} onClick={() => setFilter(name)}><span className="filter-dot" aria-hidden="true"/>{name} <strong>{name === 'All signals' ? signals.length : signals.filter(signal => statusOf(signal) === name).length}</strong></button>)}</div>
    {!loading && !error && !signals.length && <p>No enabled signals configured in Monitoring Settings.</p>}
    {!loading && signals.length > 0 && !visible.length && <p>No signals match the current filters.</p>}
    {groups.map(group => {
      const items = visible.filter(signal => signal.group === group).sort((a, b) => a.tileOrder - b.tileOrder || a.code.localeCompare(b.code));
      const problems = items.filter(signal => ['Failed', 'Overdue', 'Unknown'].includes(statusOf(signal))).length;
      return items.length > 0 && <section className="signal-group" key={group}><h2>{group} <span>{items.length} {items.length === 1 ? 'signal' : 'signals'}{problems > 0 && <> · <b>{problems} need attention</b></>}</span></h2><div className="signal-tile-grid">{items.map(signal => {
        const key = signalKey(signal);
        const result = results[key];
        const isSql = signal.type === 'sql';
        const status = statusOf(signal);
        const reasons = [...(isSql && result?.errorMessage ? [result.errorMessage] : []), ...(result?.reasons || [])];
        const contents = <>
          {isSql && <span className="tile-connection"><span>Server: {signal.server}</span><span>Database: {signal.database}</span></span>}
          <span className="tile-heading"><strong title={signal.code}>{signal.code}</strong><span>{isSql ? 'SQL' : 'FILE'} · {signal.direction === 'Inbound' ? 'IN' : 'OUT'}</span></span>
          <span className="tile-description">{signal.description}</span>
          <span className="tile-count">{!isSql && <><span className="tile-number">{result?.count ?? '—'}</span>{' '}</>}<span className="tile-status">{status}</span></span>
          {!isSql && <span className="tile-meta" title={result?.latest ? `Latest arrival ${new Date(result.latest).toLocaleString()}` : undefined}>{result?.latest ? `Last file ${ago(result.latest, now)}` : 'No arrival available'}</span>}
          {reasons.length > 0 && <span className="tile-reason" title={reasons.join(' ')}>{reasons[0]}</span>}
          <span className="tile-footer"><span title={result?.checkedAt ? new Date(result.checkedAt).toLocaleString() : undefined}>{result?.checkedAt ? `Checked ${new Date(result.checkedAt).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' })}` : 'Not checked'}</span>{signal.autoRefresh > 0 && <span className="tile-auto">AUTO {signal.autoRefresh} min</span>}</span>
          {refreshing[key] && <span className="tile-refreshing" aria-hidden="true"><span className="tile-refresh-spinner"/>Refreshing...</span>}
        </>;
        return <article className={`monitoring-tile ${statusClass(result?.status)}`} style={{ '--tile-colour': signal.colour }} key={key}>
          <button className="signal-tile-main" onClick={() => setSelected(key)} aria-label={isSql ? `Open ${signal.code} SQL query results` : `Open ${signal.code} files`}>{contents}</button>
          <span className="tile-refresh-announcement" role="status">{refreshing[key] ? `Refreshing ${signal.code} ${isSql ? 'SQL' : 'file'} signal` : ''}</span>
          <button className="tile-refresh" aria-label={`Refresh ${signal.code}${isSql ? ' SQL signal' : ''}`} disabled={!!refreshing[key]} onClick={() => refreshers.current[key]?.()}>↻</button>
        </article>;
      })}</div></section>;
    })}
    {selectedSignal && (selectedSignal.type === 'sql'
      ? <SqlResults signal={selectedSignal} result={results[signalKey(selectedSignal)]} refreshing={refreshing[signalKey(selectedSignal)]} onClose={() => setSelected(null)}/>
      : <FileBrowser key={signalKey(selectedSignal)} signal={selectedSignal} result={results[signalKey(selectedSignal)]} onClose={() => setSelected(null)} onRefresh={() => refreshers.current[signalKey(selectedSignal)]?.()}/>)}
  </div>;
}
