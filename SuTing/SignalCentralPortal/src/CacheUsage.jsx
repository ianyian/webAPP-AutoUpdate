import React, { useEffect, useState } from 'react';
import SearchableList from './SearchableList.jsx';
import CacheRequestDialog, { Sparkline } from './CacheCharts.jsx';

const typeNames = { sql:'SQL', file:'File', sftp:'SFTP', ftp:'FTP' };
const windowName = hours => hours === 1 ? 'Last hour' : hours < 48 ? `Last ${hours} hours` : `Last ${hours / 24} days`;
const sizeText = bytes => bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
const total = (rows, name) => rows.reduce((sum, row) => sum + row[name], 0);
const periodNames = { 1:'Today', 7:'Last 7 days', 30:'Last 30 days' };
const rowKey = row => JSON.stringify([row.type, row.code, row.hours]);
const rowTitle = row => `${row.code}, ${typeNames[row.type]}, ${windowName(row.hours).toLowerCase()}`;

export default function CacheUsage() {
  const [days,setDays]=useState(1);
  const [usage,setUsage]=useState(null);
  const [loading,setLoading]=useState(true);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const [warning,setWarning]=useState('');
  const [refresh,setRefresh]=useState(0);
  const [selected,setSelected]=useState(null);
  useEffect(()=>{
    const timer=setInterval(()=>{if(!document.hidden)setRefresh(value=>value+1)},30000);
    return()=>clearInterval(timer);
  },[]);
  useEffect(()=>{
    const controller=new AbortController();
    const load=async()=>{
      setLoading(true);setError('');
      try{
        const response=await fetch(`/api/admin/cache-usage?days=${days}`,{cache:'no-store',signal:controller.signal});
        const result=await response.json();
        if(!response.ok)throw new Error(result.message||'Unable to load cache usage.');
        if(!Array.isArray(result.rows))throw new Error('Invalid cache usage response.');
        if(!controller.signal.aborted)setUsage(result);
      }catch(loadError){if(!controller.signal.aborted){setUsage(null);setError(loadError.message)}}
      finally{if(!controller.signal.aborted)setLoading(false)}
    };
    load();
    return()=>controller.abort();
  },[days,refresh]);
  const changeSaveContent=async saveContent=>{
    setSaving(true);setError('');setWarning('');
    try{
      const response=await fetch('/api/admin/cache-usage/settings',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({saveContent})});
      const result=await response.json();
      if(!response.ok)throw new Error(result.message||'Unable to save the cache usage setting.');
      setUsage(current=>current&&{...current,saveContent:result.saveContent});
      setWarning(result.historyWarning||'');
    }catch(saveError){setError(saveError.message)}
    finally{setSaving(false)}
  };
  const rows=usage?.rows||[];
  const requests=total(rows,'requests'),fromCache=total(rows,'cacheHits')+total(rows,'sharedWaits');
  return <>
    <div className="section-head"><div><h2>Cache usage</h2><p>How often monitoring results came from the server cache instead of a new source check. Kept for 30 days.</p></div>
      <div className="monitoring-actions"><select aria-label="Cache usage period" value={days} onChange={event=>setDays(Number(event.target.value))}><option value={1}>Today</option><option value={7}>Last 7 days</option><option value={30}>Last 30 days</option></select>
        <button type="button" className="refresh-button" disabled={loading} onClick={()=>setRefresh(value=>value+1)}>Refresh</button></div></div>
    {error&&<p className="connection-result error" role="alert">{error}</p>}
    {warning&&<p className="connection-result error" role="alert">{warning}</p>}
    {usage&&<>
      <p className="cache-summary">{requests} API requests, {fromCache} served without a new source check{requests>0?` (${Math.round(fromCache/requests*100)}%)`:''}, {total(rows,'sourceChecks')} source checks. {usage.entries} cached now ({sizeText(usage.bytes)}).</p>
      <label className="cache-content-toggle"><input type="checkbox" className="switch" checked={usage.saveContent} disabled={saving} onChange={event=>changeSaveContent(event.target.checked)}/>Save cache contents to the data folder</label>
      <p className="flow-note">For validation only: saved files hold query text, query results and file names. Open them in Files, under the data folder's cache-content folder. Each new check replaces the file for that signal and time window.</p>
    </>}
    <SearchableList items={rows} label="cache entries" followAdded={false} alwaysShowSearch
      searchText={row=>[row.code,typeNames[row.type],windowName(row.hours)]}>
      {shown=><div className="panel table-panel cache-usage-table"><table><thead><tr><th>Signal</th><th>Total API requests</th><th>From cache</th><th>Shared waits</th><th>Source checks</th><th>Errors</th><th>Current cache API requests</th><th>Cached now</th><th>Content file</th></tr></thead><tbody>
              {loading&&rows.length===0&&<tr><td colSpan="9">Loading cache usage...</td></tr>}
              {!loading&&!error&&rows.length===0&&<tr><td colSpan="9">No monitoring requests in this period.</td></tr>}
              {shown.map(({item:row})=><tr key={rowKey(row)}>
          <td><strong>{row.code}</strong><small>{typeNames[row.type]}, {windowName(row.hours).toLowerCase()}</small></td><td>{row.requests}</td><td>{row.cacheHits}</td><td>{row.sharedWaits}</td><td>{row.sourceChecks}{row.manualRefreshes>0&&<small>{row.manualRefreshes} manual</small>}</td><td>{row.errors}</td>
                    <td><button type="button" className="cache-trend" title="Show the request charts" aria-label={`Request charts for ${rowTitle(row)}`} onClick={()=>setSelected(row)}>
                      {row.currentRequests===null?<small>Caching disabled</small>:<span>{row.currentRequests}</span>}{row.trend&&<Sparkline values={row.trend}/>}
                    </button></td>
          <td title={row.cached?`Created ${new Date(row.cached.created).toLocaleString()}`:undefined}>{!row.cached?'No':row.cached.expired?'Expired':`Until ${new Date(row.cached.expires).toLocaleTimeString()}, ${sizeText(row.cached.size)}`}</td>
          <td>{row.contentFile||'—'}</td>
        </tr>)}
      </tbody></table></div>}
    </SearchableList>
    {selected&&<CacheRequestDialog row={rows.find(row=>rowKey(row)===rowKey(selected))||selected} title={rowTitle(selected)} days={days} periodName={periodNames[days]} refresh={refresh} onClose={()=>setSelected(null)}/>}
  </>;
}
