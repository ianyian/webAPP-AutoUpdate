import React, { useState } from 'react';
import { monitoringDirections, monitoringGroups } from '../monitoring-settings.mjs';

const pageSizes = [10, 25, 50];
const filterFields = [
  { name:'Group', all:'All groups', options:monitoringGroups, value:item => item.group },
  { name:'Direction', all:'All directions', options:monitoringDirections, value:item => item.direction },
  { name:'Enabled', all:'Enabled and disabled', options:['Enabled', 'Disabled'], value:item => item.enabled ? 'Enabled' : 'Disabled' }
];

export default function SearchableList({ items, label, searchText, signalFilters = false, followAdded = true, alwaysShowSearch = false, children }) {
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState({});
  const [page, setPage] = useState(0);
  const [size, setSize] = useState(pageSizes[0]);
  const [count, setCount] = useState(items.length);
  // Editable lists append new items; history keeps newest entries first.
  if (count !== items.length) {
    setCount(items.length);
    if (items.length > count && followAdded) { setQuery(''); setChosen({}); setPage(Infinity); }
  }

  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const filters = signalFilters ? filterFields : [];
  const matches = items.map((item, index) => ({ item, index })).filter(({ item }) => {
    const text = searchText(item).join('\n').toLowerCase();
    return terms.every(term => text.includes(term))
      && filters.every(filter => !chosen[filter.name] || filter.value(item) === chosen[filter.name]);
  });
  const pages = Math.max(1, Math.ceil(matches.length / size));
  const current = Math.min(page, pages - 1);
  const start = current * size;
  const rows = matches.slice(start, start + size);

  return <>
    {(alwaysShowSearch || items.length > 0) && <div className="list-controls">
      <input type="search" className="list-search" aria-label={`Search ${label}`} placeholder={`Search ${label}…`} value={query} onChange={event => { setQuery(event.target.value); setPage(0); }}/>
      {filters.map(filter => <select key={filter.name} aria-label={`Filter by ${filter.name.toLowerCase()}`} value={chosen[filter.name] || ''} onChange={event => { setChosen({ ...chosen, [filter.name]:event.target.value }); setPage(0); }}>
        <option value="">{filter.all}</option>
        {filter.options.map(option => <option key={option} value={option}>{option}</option>)}
      </select>)}
    </div>}
    {children(rows)}
    {items.length > 0 && matches.length === 0 && <p className="list-empty" role="status">No {label} match the {query ? `search "${query}"` : 'filters'}{query && Object.values(chosen).some(Boolean) ? ' and filters' : ''}.</p>}
    {items.length > pageSizes[0] && <nav className="list-pager" aria-label={`${label} pages`}>
      <span role="status">Showing {matches.length ? start + 1 : 0}–{start + rows.length} of {matches.length}{matches.length < items.length && ` (filtered from ${items.length})`}</span>
      <label>Rows per page <select value={size} onChange={event => { setSize(Number(event.target.value)); setPage(0); }}>{pageSizes.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
      <button type="button" className="refresh-button" disabled={current === 0} onClick={() => setPage(current - 1)}>Previous</button>
      <span>Page {current + 1} of {pages}</span>
      <button type="button" className="refresh-button" disabled={current >= pages - 1} onClick={() => setPage(current + 1)}>Next</button>
    </nav>}
  </>;
}
