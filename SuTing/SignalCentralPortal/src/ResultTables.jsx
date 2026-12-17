import React from 'react';

export default function ResultTables({ resultSets, regionPrefix, onDrilldown }) {
  return resultSets.map((set, index) => <section key={index}>
    {(resultSets.length > 1 || regionPrefix === 'SQL query') && <h3>Result set {index + 1}{regionPrefix === 'SQL query' && ` (${set.rows.length} ${set.rows.length === 1 ? 'record' : 'records'})`}</h3>}
    <div className="flow-result-table" role="region" aria-label={`${regionPrefix} result set ${index + 1}`} tabIndex={0}><table><thead><tr>{set.columns.map((column, i) => <th scope="col" key={i}>{column || `Column ${i + 1}`}</th>)}</tr></thead><tbody>
      {set.rows.map((row, i) => <tr key={i}>{row.map((cell, j) => {
        const token = set.drilldowns?.[i]?.[j];
        const canDrilldown = onDrilldown && typeof token === 'string' && cell !== null;
        return <td key={j} onDoubleClick={canDrilldown ? () => onDrilldown(set.columns[j], cell, token) : undefined}>{canDrilldown
          ? <button type="button" className="flow-drilldown-cell" title="Double-click to view the related record" onClick={event => { if (event.detail === 0) onDrilldown(set.columns[j], cell, token); }}>{cell || '(empty)'}</button>
          : cell === null ? <em>NULL</em> : cell}</td>;
      })}</tr>)}
    </tbody></table>{set.rows.length === 0 && <p>{regionPrefix === 'Related' ? 'No matching records.' : 'No records.'}</p>}</div>
  </section>);
}
