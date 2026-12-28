import React, { useRef, useState } from 'react';
import { monitoringColours, monitoringDirections, monitoringGroups, newSqlSignal, sqlQueryWriteError, validateSqlSignals } from '../monitoring-settings.mjs';
import { sqlSignalSample } from '../sql-signal-sample.mjs';
import ResultTables from './ResultTables.jsx';

function QueryRunResults({ run, onClose }) {
  const { result } = run;
  return <dialog className="content-dialog flow-results-dialog" ref={element => { if (element && !element.open) element.showModal(); }} onCancel={onClose} onClose={onClose} aria-labelledby="sql-run-heading">
    <div className="content-dialog-heading"><h2 id="sql-run-heading">Run Query - Results</h2><button type="button" className="refresh-button" onClick={onClose}>Close</button></div>
    {run.running && <p role="status">Running query...</p>}
    {run.error && <p className="connection-result error" role="alert">{run.error}</p>}
    {result && <>
      <p>Ran {new Date(result.checkedAt).toLocaleString()} using the last 24 hours for {"'{LastUTCTimeStamp}'"}.</p>
      {result.warning
        ? <p className="connection-result error" role="alert">{result.warning}</p>
        : <p className="connection-result success" role="status">Tile status: {result.status}{result.errorMessage ? ` - ${result.errorMessage}` : ''}</p>}
      {result.resultSets.length > 0 ? <ResultTables resultSets={result.resultSets} regionPrefix="SQL query"/> : <p>The query returned no result tables.</p>}
    </>}
  </dialog>;
}

export default function SqlSignalSettings({ signals, connections, onChange, busy }) {
  const [editing, setEditing] = useState(null);
  const [error, setError] = useState('');
  const [run, setRun] = useState(null);
  const runId = useRef(0);
  const closeRun = () => { runId.current++; setRun(null); };
  const runQuery = async () => {
    const { draft } = editing;
    const connection = connections.find(item => item.id === draft.connectionId);
    const id = ++runId.current;
    if (!connection) { setRun({ error:'Select a SQL Server connection first.' }); return; }
    if (!draft.query.trim()) { setRun({ error:'Enter a SQL query to run.' }); return; }
    const writeError = sqlQueryWriteError(draft.query);
    if (writeError) { setRun({ error:writeError }); return; }
    setRun({ running:true });
    try {
      const response = await fetch('/api/admin/run-sql-signal-query', {
        method:'POST', headers:{ 'Content-Type':'application/json' },
        body:JSON.stringify({ connection, query:draft.query, frequency:Number(draft.frequency), overdue:Number(draft.overdue) })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result.success !== true) throw new Error(result.message || 'Unable to run the SQL query.');
      if (id === runId.current) setRun({ result });
    } catch (runError) {
      if (id === runId.current) setRun({ error:runError.message });
    }
  };
  const open = index => {
    setError(''); closeRun();
    setEditing({ index, draft:index === null ? newSqlSignal() : structuredClone(signals[index]) });
  };
  const set = (field, value) => {
    setEditing(current => ({ ...current, draft:{ ...current.draft, [field]:value } }));
  };
  const save = () => {
    const writeError = sqlQueryWriteError(editing.draft.query);
    if (writeError) { setError(writeError); return; }
    const updated = [...signals];
    if (editing.index === null) updated.push(editing.draft); else updated[editing.index] = editing.draft;
    const validation = validateSqlSignals(updated, connections);
    if (validation) { setError(validation); return; }
    onChange(updated); setEditing(null);
  };
  const remove = () => {
    if (window.confirm('Delete this SQL Server signal?')) {
      onChange(signals.filter((_, index) => index !== editing.index));
      setEditing(null);
    }
  };
  return <div className="monitoring-list">
    <div className="monitoring-list-heading"><strong>Template: SQL Server signal</strong><button className="add-button" disabled={busy} onClick={() => open(null)}>+ Add SQL Server Signal</button></div>
    <div className="monitoring-table"><table><thead><tr>{['','Signal','Description','Group','Dir','Connection','Key column','Frequency','Enabled',''].map((name,index) => <th key={index}>{name}</th>)}</tr></thead>
      <tbody>{signals.map((signal,index) => <tr key={index}>
        <td><span className="monitoring-swatch" style={{ background:signal.colour }}/></td><td>{signal.code}</td><td>{signal.description}</td><td>{signal.group}</td><td>{signal.direction}</td>
        <td>{connections.find(connection => connection.id === signal.connectionId)?.name || 'Missing connection'}</td>
        <td>{signal.keyColumn || '—'}</td><td>{signal.frequency} min</td>
        <td><input type="checkbox" aria-label={`Enable ${signal.code}`} checked={signal.enabled} disabled={busy} onChange={event => onChange(signals.map((item,i) => i === index ? { ...item, enabled:event.target.checked } : item))}/></td>
        <td><button className="refresh-button" disabled={busy} onClick={() => open(index)}>Edit</button></td>
      </tr>)}</tbody></table>
      {signals.length === 0 && <p>No SQL Server signals configured.</p>}
    </div>
    {editing && <dialog className="content-dialog monitoring-dialog" ref={element => { if (element && !element.open) element.showModal(); }} onCancel={() => setEditing(null)} onClose={() => setEditing(null)} aria-labelledby="sql-signal-heading">
      <div className="content-dialog-heading"><h2 id="sql-signal-heading">{editing.index === null ? 'Add' : 'Edit'} SQL Server Signal</h2><div className="monitoring-actions">
        {editing.index !== null && <button type="button" className="cancel-button" onClick={remove}>Delete</button>}
        <button type="button" className="cancel-button" onClick={() => setEditing(null)}>Cancel</button><button type="button" className="save-button" onClick={save}>Save</button>
      </div></div>
      <p className="monitoring-hint">Changes are staged until Save configuration. SQL queries run when the monitoring tile loads or refreshes and may have side effects.</p>
      {error && <p className="connection-result error" role="alert">{error}</p>}
      <div className="monitoring-form">
        <h3>General</h3><div className="monitoring-grid">
          {[['code','Signal code'],['description','Description (shown on tile)']].map(([key,label]) => <label key={key}>{label}<input maxLength={500} value={editing.draft[key]} onChange={event => set(key,event.target.value)}/></label>)}
          {[['group','Tile group',monitoringGroups],['direction','Direction',monitoringDirections]].map(([key,label,options]) => <label key={key}>{label}<select value={editing.draft[key]} onChange={event => set(key,event.target.value)}>{options.map(option => <option key={option}>{option}</option>)}</select></label>)}
          <label>Tile order<input type="number" min="0" step="1" value={editing.draft.tileOrder} onChange={event => set('tileOrder',event.target.value === '' ? '' : Number(event.target.value))}/></label>
        </div>
        <fieldset className="monitoring-colours"><legend>Tile colour</legend>{monitoringColours.map(colour => <label key={colour} title={colour}><input type="radio" name="sql-monitoring-colour" value={colour} checked={editing.draft.colour === colour} onChange={() => set('colour',colour)}/><span style={{ background:colour }}/></label>)}</fieldset>
        <h3>Query</h3><div className="monitoring-grid">
          <label>SQL Server connection<select value={editing.draft.connectionId} onChange={event => set('connectionId',event.target.value)}><option value="">Select a SQL Server connection</option>{connections.map(connection => <option key={connection.id} value={connection.id}>{connection.name}</option>)}</select></label>
        </div>
        <div className="sql-query-heading"><label htmlFor="sql-signal-query">SQL Query</label><div className="sql-query-actions"><button type="button" className="refresh-button" onClick={() => {
          if (!editing.draft.query.trim() || window.confirm('Replace the current SQL query with the sample script?')) set('query', sqlSignalSample);
        }}>Generate Sample Script</button><button type="button" className="refresh-button" disabled={run?.running} onClick={runQuery}>Run Query</button></div></div>
        <textarea id="sql-signal-query" className="sql-query-input" rows={8} maxLength={1000000} value={editing.draft.query} onChange={event => set('query',event.target.value)}/>
        <p className="monitoring-hint">Save and Run Query reject direct writes to physical tables. Writes to table variables and temporary tables are allowed. Dynamic SQL and stored procedures are not inspected.</p>
        <p className="monitoring-hint">Run Query executes the query now against the selected connection, including any side effects, and shows the results.</p>
        <p className="monitoring-hint">Use {'{ExpectedFrequencyInMin}'} and {'{OverdueWhenNothingInMin}'} for the configured minute values.</p>
        <p className="monitoring-hint">Use {"'{LastUTCTimeStamp}'"} for the UTC timestamp at the start of the selected monitoring time window, for example: {"WHERE CreateDT >= '{LastUTCTimeStamp}'"}. Last 6 hours uses the time six hours before query execution.</p>
        {connections.length === 0 && <p className="monitoring-hint">Add a SQL Server connection on the Connections tab first.</p>}
        <h3>Monitoring rules</h3><p className="monitoring-hint">Zero disables automatic refresh. The query determines how to interpret the timing values, including zero.</p><div className="monitoring-grid">
          {[['autoRefresh','Tile auto-refresh',60],['frequency','Expected frequency',60],['overdue','Overdue when nothing within',1440]].map(([key,label,max]) => <label key={key}>{label} (minutes)<input type="number" min="0" max={max} step="1" value={editing.draft[key]} onChange={event => set(key,event.target.value === '' ? '' : Number(event.target.value))}/></label>)}
        </div>
      </div>
      {run && <QueryRunResults run={run} onClose={closeRun}/>}
    </dialog>}
  </div>;
}
