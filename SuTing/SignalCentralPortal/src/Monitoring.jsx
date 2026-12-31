import React, { useEffect, useRef, useState } from 'react';
import ResultTables from './ResultTables.jsx';
import { usePager } from './pager.jsx';
import { BoardIcon, MonitorBoard, StatusDot, TvBoard } from './SignalBoard.jsx';
import { DISPLAY_MODE_KEY, LAYOUT_KEY, layouts, readDisplay, readLayout, saveDisplay, tvDesigns } from './display-settings.js';
import { groups, isNewProblem, isProblem, remember, signalKey, verdict } from './signal-view.js';

const filters = ['All signals', 'Failed', 'Overdue', 'OK', 'Unknown', 'Not loaded'];
// Pointing at a signal pauses the pages; after this long without moving they turn again.
const REST = 15000;
// A signal that has just become a problem comes first and is labelled "New" for this long.
const NEW_FOR = 5 * 60000;

// File and remote signals share the file-browser API shape under different prefixes.
const filesApi = signal => ['sftp', 'ftp'].includes(signal.type) ? `/api/monitoring-${signal.type}` : '/api/monitoring';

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

function SqlResults({ signal, result, refreshing, onClose, onRefresh }) {
  return <dialog className="content-dialog flow-results-dialog" ref={element => { if (element && !element.open) element.showModal(); }} onCancel={onClose} onClose={onClose} aria-labelledby="sql-results-heading">
    <div className="content-dialog-heading"><div><h2 id="sql-results-heading">{signal.code} - Query results</h2><p>{signal.description}{signal.server ? `. ${signal.server} / ${signal.database}` : ''}</p></div><div className="monitoring-actions"><button className="refresh-button" disabled={refreshing} onClick={onRefresh}>Refresh</button><button className="cancel-button" onClick={onClose}>Close</button></div></div>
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
      <div><p className="signal-dialog-eyebrow">{['sftp', 'ftp'].includes(signal.type) ? `${signal.type.toUpperCase()} SIGNAL` : 'FILE-BASED SIGNAL'}</p><h2 id="signal-files-heading">{signal.code} files</h2><p>{['sftp', 'ftp'].includes(signal.type) ? `Browse matching files on ${signal.type.toUpperCase()} server ${signal.server}.` : 'Browse matching files across configured paths.'}</p></div>
      <div className="monitoring-actions"><button className="refresh-button" onClick={onRefresh}>Refresh files</button><button className="cancel-button" onClick={onClose}>Close</button></div>
    </div>
    <label className="signal-file-search">Search files and contents<input value={query} onChange={event => setQuery(event.target.value)} placeholder="Search filename or content"/></label>
    {query.trim() && !matches && !searchError && <p role="status">Searching file contents...</p>}
    {searchError && <p className="connection-result error" role="alert">{searchError}</p>}
    {!result && <p role="status">Loading files...</p>}
    {result?.paths && result.status !== 'OK' && result.reasons?.length > 0 && <p className={`signal-reason ${result.status === 'Overdue' ? 'overdue' : ''}`}><strong>{result.status}.</strong> {result.reasons.join(' ')}</p>}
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

// `active` is false while Administration is open: signals keep refreshing, only the page is hidden.
export default function Monitoring({ active = true, reload = 0, onSummary } = {}) {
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
  const loadedGeneration = useRef(0);
  const forceNextLoad = useRef(false);
  const [now, setNow] = useState(Date.now());
  const [displayMode, setDisplayMode] = useState(() => localStorage.getItem(DISPLAY_MODE_KEY) === 'on');
  const [layout, setLayout] = useState(readLayout);
  const [display, setDisplay] = useState(readDisplay);
  const [held, setHeld] = useState(false);
  const pointing = useRef(0);
  const history = useRef({ hours, statuses: {} });
  const [newSince, setNewSince] = useState({});
  const tv = active && displayMode;
  const pager = usePager(() => !active || held || selected !== null || (!tv && Date.now() - pointing.current < REST), signalKey);
  // Jump once per new problem: to the latest one, not back to an earlier one that is still labelled.
  const jumped = useRef(0);
  useEffect(() => {
    const latest = Object.entries(newSince).filter(([, since]) => since > jumped.current);
    if (!latest.length) return;
    jumped.current = Math.max(...latest.map(([, since]) => since));
    pager.jump(latest.map(([key]) => key));
  }, [newSince]);
  const restartPages = pager.restart;
  useEffect(() => { if (active) setDisplay(readDisplay()); }, [active]);
  useEffect(() => { restartPages(); }, [layout, displayMode, display.tvDesign, filter, query]);
  useEffect(() => { try { localStorage.setItem(LAYOUT_KEY, layout); } catch { /* storage unavailable: keep the choice for this visit */ } }, [layout]);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 30000); return () => clearInterval(timer); }, []);
  useEffect(() => {
    document.body.classList.toggle('display-mode', tv);
    return () => document.body.classList.remove('display-mode');
  }, [tv]);
  const showTv = on => {
    setDisplayMode(on); setHeld(false); pointing.current = 0;
    try { localStorage.setItem(DISPLAY_MODE_KEY, on ? 'on' : 'off'); } catch { /* storage unavailable: applies to this visit */ }
    // Full screen is a bonus: a browser may refuse it, and TV mode works without it.
    if (on) document.documentElement.requestFullscreen?.()?.catch?.(() => {});
    else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  };
  useEffect(() => {
    if (!tv) return;
    let wasFull = !!document.fullscreenElement;
    const onFullscreen = () => { if (document.fullscreenElement) wasFull = true; else if (wasFull) showTv(false); };
    const onKey = event => {
      if (selected !== null) return;
      if (event.key === 'Escape') showTv(false);
      if (/SELECT|INPUT/.test(event.target.tagName)) return;
      if (event.key === 'ArrowRight') pager.turn(1);
      if (event.key === 'ArrowLeft') pager.turn(-1);
    };
    document.addEventListener('fullscreenchange', onFullscreen);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('fullscreenchange', onFullscreen); document.removeEventListener('keydown', onKey); };
  }, [tv, selected]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError('');
    fetch('/api/monitoring', { cache: 'no-store', signal: controller.signal }).then(jsonResponse)
      .then(data => {
        if (!Array.isArray(data)) throw new Error('Invalid monitoring signal list.');
        forceNextLoad.current = generation !== loadedGeneration.current;
        loadedGeneration.current = generation;
        setSignals(data);
      })
      .catch(error => { if (!controller.signal.aborted) setError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [generation, reload]);
  useEffect(() => {
    const controller = new AbortController();
    const timers = new Map();
    const busy = new Set();
    const force = forceNextLoad.current;
    forceNextLoad.current = false;
    setResults({});
    // Another time window can change a status by itself; that is not a new problem.
    if (history.current.hours !== hours) { history.current = { hours, statuses: {} }; setNewSince({}); }
    const track = (key, status) => {
      const { statuses } = history.current;
      if (isNewProblem(statuses[key], status)) setNewSince(current => ({ [key]: Date.now(), ...Object.fromEntries(Object.entries(current).filter(([other, since]) => other !== key && Date.now() - since < NEW_FOR)) }));
      statuses[key] = remember(statuses[key], status);
    };
    setRefreshing({});
    const load = async (signal, manual = false) => {
      const key = signalKey(signal);
      if (busy.has(key)) return;
      busy.add(key);
      setRefreshing(current => ({ ...current, [key]: true }));
      clearTimeout(timers.get(key));
      let delay = signal.autoRefresh * 60000;
      try {
        const base = signal.type === 'sql' ? `/api/monitoring-sql/${encodeURIComponent(signal.code)}` : `${filesApi(signal)}/${encodeURIComponent(signal.code)}`;
        const url = `${base}?hours=${hours}${manual ? '&refresh=1' : ''}`;
        const response = await fetch(url, { cache: 'no-store', signal: controller.signal });
        // The result may already be old in the server cache: ask again when it expires there.
        const expiresIn = response.headers.get('x-cache-expires-in-ms');
        if (expiresIn !== null) delay = Math.min(delay, Math.max(Number(expiresIn), 1000));
        const data = await jsonResponse(response);
        if (!controller.signal.aborted) { setResults(current => ({ ...current, [key]: data })); track(key, data.status); }
      } catch (error) {
        if (!controller.signal.aborted) { setResults(current => ({ ...current, [key]: { status: 'Unknown', reasons: [error.message], count: null, paths: null, resultSets: error.resultSets, checkedAt: error.checkedAt } })); track(key, 'Unknown'); }
      } finally {
        busy.delete(key);
        if (!controller.signal.aborted) {
          setRefreshing(current => {
            const next = { ...current };
            delete next[key];
            return next;
          });
          if (signal.autoRefresh > 0) timers.set(key, setTimeout(() => load(signal), delay));
        }
      }
    };
    refreshers.current = Object.fromEntries(signals.map(signal => [signalKey(signal), () => load(signal, true)]));
    signals.forEach(signal => load(signal, force));
    return () => { controller.abort(); timers.forEach(clearTimeout); refreshers.current = {}; };
  }, [signals, hours]);
  const statusOf = signal => results[signalKey(signal)]?.status || 'Not loaded';
  const ordered = [...signals].sort((a, b) => groups.indexOf(a.group) - groups.indexOf(b.group) || a.tileOrder - b.tileOrder || a.code.localeCompare(b.code));
  const visible = ordered.filter(signal => (filter === 'All signals' || statusOf(signal) === filter) &&
    `${signal.code} ${signal.description}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const reasonsOf = signal => { const result = results[signalKey(signal)]; return [...(signal.type === 'sql' && result?.errorMessage ? [result.errorMessage] : []), ...(result?.reasons || [])]; };
  const view = {
    now, hours, status: statusOf, reasons: reasonsOf,
    isNew: signal => isProblem(statusOf(signal)) && now - (newSince[signalKey(signal)] ?? -Infinity) < NEW_FOR,
    result: signal => results[signalKey(signal)],
    refreshing: signal => !!refreshing[signalKey(signal)],
    open: signal => setSelected(signalKey(signal)),
    refresh: signal => refreshers.current[signalKey(signal)]?.()
  };
  const statuses = signals.map(statusOf);
  const summary = error ? 'Cannot load signals' : signals.length ? verdict(statuses) : loading ? 'Loading signals' : 'No signals configured';
  const problems = !!error || statuses.some(status => ['Failed', 'Overdue', 'Unknown'].includes(status));
  useEffect(() => { onSummary?.({ text: summary, problems }); }, [summary, problems]);
  const selectedSignal = signals.find(signal => signalKey(signal) === selected);
  const refreshSelected = () => refreshers.current[selected]?.();
  const dialogs = active && selectedSignal && (selectedSignal.type === 'sql'
    ? <SqlResults signal={selectedSignal} result={results[selected]} refreshing={refreshing[selected]} onClose={() => setSelected(null)} onRefresh={refreshSelected}/>
    : <FileBrowser key={selected} signal={selectedSignal} result={results[selected]} onClose={() => setSelected(null)} onRefresh={refreshSelected}/>);
  if (!active) return null;
  if (tv) return <><TvBoard signals={ordered} view={view} display={display} designs={tvDesigns} pager={pager} held={held} error={error} loading={loading}
    onDesign={tvDesign => setDisplay(saveDisplay({ tvDesign }))} onHold={() => setHeld(value => !value)} onExit={() => showTv(false)}/>{dialogs}</>;
  return <div className="signals-monitoring"
    onPointerMove={event => { pointing.current = event.target.closest?.('.monitoring-tile') ? Date.now() : 0; }}
    onPointerLeave={() => { pointing.current = 0; }}
    onKeyDown={() => { pointing.current = Date.now(); }}>
    <div className="page-heading"><div><h1>{summary}</h1><p>Select a signal to see its files or query results.</p></div>
      <div className="signals-controls"><input type="search" aria-label="Find signal" value={query} onChange={event => setQuery(event.target.value)} placeholder="Find signal"/><select aria-label="Time window" value={hours} onChange={event => setHours(Number(event.target.value))}><option value={1}>Last hour</option><option value={6}>Last 6 hours</option><option value={24}>Last 24 hours</option><option value={168}>Last 7 days</option></select><select aria-label="Dashboard layout" value={layout} onChange={event => setLayout(event.target.value)}>{layouts.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select><button className="cancel-button" onClick={() => setGeneration(value => value + 1)}><BoardIcon name="refresh"/>Refresh all</button><button className="save-button" onClick={() => showTv(true)} title="Fill the screen for a TV"><BoardIcon name="tv"/>TV mode</button></div>
    </div>
    {error && <p className="connection-result error" role="alert">{error}</p>}
    {loading && <p role="status">Loading signals...</p>}
    <div className="signal-filters">{filters.map(name => {
      const count = name === 'All signals' ? signals.length : statuses.filter(status => status === name).length;
      return <button key={name} className={count ? '' : 'none'} aria-pressed={filter === name} onClick={() => setFilter(name)}><StatusDot status={name}/>{name} <strong>{count}</strong></button>;
    })}</div>
    {!loading && !error && !signals.length && <p className="empty-note">No enabled signals yet. An administrator can add them under Admin, Signals and connections.</p>}
    {!loading && signals.length > 0 && !visible.length && <p className="empty-note">No signals match. Clear the search or choose "All signals".</p>}
    <MonitorBoard signals={visible} all={ordered} view={view} layout={layout} showAllOk={filter === 'All signals' && !query.trim()} display={display} pager={pager} held={held} onHold={() => setHeld(value => !value)}/>
    {dialogs}
  </div>;
}
