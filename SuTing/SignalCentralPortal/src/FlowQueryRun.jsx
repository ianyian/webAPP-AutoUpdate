import React, { useRef, useState } from 'react';
import { sqlQueryWriteError } from '../monitoring-settings.mjs';
import ResultTables from './ResultTables.jsx';

// Kept while the page is open so several checks can be tried with the same serial number.
let lastSerialNumber = '';

export default function FlowQueryRun({ label, name, query, connection, checkFileExists, disabled }) {
  const [run, setRun] = useState(null);
  const [serialNumber, setSerialNumber] = useState(lastSerialNumber);
  const runId = useRef(0);
  const problem = () => !connection ? 'Select a SQL Server connection first.'
    : !query.trim() ? 'Enter a SQL query to run.' : sqlQueryWriteError(query);
  const open = () => setRun({ error:problem(), blocked:Boolean(problem()) });
  const close = () => { runId.current++; setRun(null); };
  const execute = async () => {
    if (run.running || run.blocked) return;
    if (!serialNumber.trim()) { setRun({ error:'Enter a Serial Number.' }); return; }
    const id = ++runId.current;
    setRun({ running:true });
    try {
      const response = await fetch('/api/admin/run-flow-query', {
        method:'POST', headers:{ 'Content-Type':'application/json' },
        body:JSON.stringify({ connection, query, serialNumber })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result.success !== true) throw new Error(result.message || 'Unable to run the SQL query.');
      if (id === runId.current) setRun({ result });
    } catch (error) {
      if (id === runId.current) setRun({ error:error.message });
    }
  };
  const result = run?.result;
  const firstRow = result?.resultSets.find(set => set.rows.length > 0)?.rows[0];
  return <>
    <button type="button" className="refresh-button" disabled={disabled} aria-label={label} onClick={open}>Run Query</button>
    {run && <dialog className="content-dialog flow-results-dialog" ref={element => { if (element && !element.open) element.showModal(); }} onCancel={close} onClose={close} aria-labelledby="flow-run-heading">
      <div className="content-dialog-heading"><h2 id="flow-run-heading">Run Query - {name.trim() || 'Unnamed check'}</h2><button type="button" className="refresh-button" onClick={close}>Close</button></div>
      <p>Runs the query now against {connection ? `"${connection.name}"` : 'the selected connection'}, including unsaved changes.</p>
      <div className="flow-run-form">
        <label>Serial Number (@sn)<input autoFocus value={serialNumber} disabled={run.blocked} onChange={event => { lastSerialNumber = event.target.value; setSerialNumber(event.target.value); }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); execute(); } }}/></label>
        <button type="button" className="save-button" disabled={run.running || run.blocked} onClick={execute}>Run</button>
      </div>
      {run.running && <p role="status">Running query...</p>}
      {run.error && <p className="connection-result error" role="alert">{run.error}</p>}
      {result && <>
        <p className="connection-result success" role="status">Ran {new Date(result.checkedAt).toLocaleString()}: {firstRow ? 'records found.' : 'no records found.'}</p>
        {checkFileExists && firstRow && <p>File name that would be looked for (first column of the first row): <strong>{firstRow[0] ?? 'NULL'}</strong></p>}
        {result.resultSets.length > 0 ? <ResultTables resultSets={result.resultSets} regionPrefix="Flow query"/> : <p>The query returned no result tables.</p>}
      </>}
    </dialog>}
  </>;
}
