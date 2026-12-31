import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import MonitoringSettings from './MonitoringSettings.jsx';
import Monitoring from './Monitoring.jsx';
import FlowResultTables from './ResultTables.jsx';
import FlowQueryRun from './FlowQueryRun.jsx';
import AppUpdate, { VersionBadge } from './AppUpdate.jsx';
import FileBrowser from './FileBrowser.jsx';
import CacheUsage from './CacheUsage.jsx';
import SearchableList from './SearchableList.jsx';
import { defaultFlowTypeId, defaultFlowTypes } from '../flow-types.mjs';
import { sampleFlowQuery } from '../flow-sample-query.mjs';
import { validateFileSignals, validateFtpSignals, validateSftpSignals, validateSqlSignals } from '../monitoring-settings.mjs';
import Settings from './Settings.jsx';
import { describeChanges } from './admin-changes.js';
import { watchTheme } from './theme.js';
import './styles.css';
import './theme-dark.css';
import './design.css';

const Icon = ({ name, size = 20 }) => {
  const paths = {
    grid: 'M3 3h7v7H3zm11 0h7v7h-7zM3 14h7v7H3zm11 0h7v7h-7z',
    flow: 'M5 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 22a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM5 8v6a5 5 0 0 0 5 5h6',
    back: 'M19 12H5m6-6-6 6 6 6',
    signal: 'M5 16.5a10 10 0 0 1 14 0M8.5 13a5.5 5.5 0 0 1 7 0M12 9h.01M12 16a2 2 0 1 0 0-4 2 2 0 0 0 0 4',
    database: 'M12 3c4.4 0 8 1.3 8 3s-3.6 3-8 3-8-1.3-8-3 3.6-3 8-3zm-8 3v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
    folder: 'M3 7h7l2 2h9v10H3z',
    // Gear: Admin. (The old sun-like icon read as a light/dark toggle.)
    settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
    sliders: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',
    search: 'M10.5 18a7.5 7.5 0 1 1 0-15 7.5 7.5 0 0 1 0 15zm5.5-2 5 5',
    external: 'M14 3h7v7m0-7L10 14M19 14v6H4V5h6',
    check: 'M20 6 9 17l-5-5',
    clock: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zm0-17v7l5 3',
    refresh: 'M20 6v5h-5M4 18v-5h5M18.5 9A7 7 0 0 0 6 6l-2 3m1.5 6A7 7 0 0 0 18 18l2-3',
    shield: 'M12 22s8-3.8 8-10V5l-8-3-8 3v7c0 6.2 8 10 8 10zm-4-10 3 3 5-6',
    chevron: 'm9 18 6-6-6-6'
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
};

const getRoute = () => window.location.hash.replace(/^#\/?/, '') || 'home';

async function getConfiguration() {
  const response = await fetch('/api/admin/configuration', { cache: 'no-store' });
  const configuration = await response.json();
  if (!response.ok) throw new Error(configuration.message || 'Unable to load saved configuration.');
  if (!configuration.connection || !Array.isArray(configuration.paths)) {
    throw new Error('The API returned an invalid configuration.');
  }
  configuration.paths=configuration.paths.map(path=>({
    ...path,monitoring:path.monitoring===undefined?true:path.monitoring,
    signalType:path.signalType===undefined?'SFCCOM':path.signalType,
    threshold:path.threshold===undefined?100:path.threshold
  }));
  if(configuration.paths.some(path=>typeof path.monitoring!=='boolean'||typeof path.signalType!=='string'||!Number.isSafeInteger(path.threshold)||path.threshold<0)){
    throw new Error('The API returned invalid network path settings.');
  }
  if(configuration.flowChecks===undefined)configuration.flowChecks=[];
  if(configuration.flowTypes===undefined)configuration.flowTypes=defaultFlowTypes();
  if(configuration.fileSignals===undefined)configuration.fileSignals=[];
  if(configuration.portalAdmins===undefined)configuration.portalAdmins=[];
  if(configuration.sqlConnections===undefined)configuration.sqlConnections=[];
  if(configuration.sftpServers===undefined)configuration.sftpServers=[];
  if(configuration.ftpServers===undefined)configuration.ftpServers=[];
  if(configuration.fileImpersonations===undefined)configuration.fileImpersonations=[];
  if(configuration.sqlSignals===undefined)configuration.sqlSignals=[];
  if(configuration.sftpSignals===undefined)configuration.sftpSignals=[];
  if(configuration.ftpSignals===undefined)configuration.ftpSignals=[];
  const fileSignalError=validateFileSignals(configuration.fileSignals,configuration.fileImpersonations);
  if(fileSignalError)throw new Error(`Invalid monitoring settings: ${fileSignalError}`);
  const sqlSignalError=validateSqlSignals(configuration.sqlSignals,configuration.sqlConnections);
  if(sqlSignalError)throw new Error(`Invalid monitoring settings: ${sqlSignalError}`);
  const sftpSignalError=validateSftpSignals(configuration.sftpSignals,configuration.sftpServers);
  if(sftpSignalError)throw new Error(`Invalid monitoring settings: ${sftpSignalError}`);
  const ftpSignalError=validateFtpSignals(configuration.ftpSignals,configuration.ftpServers);
  if(ftpSignalError)throw new Error(`Invalid monitoring settings: ${ftpSignalError}`);
  if(Array.isArray(configuration.flowChecks))configuration.flowChecks=configuration.flowChecks.map(check=>{
    if(!check)return check;
    const match=configuration.sqlConnections.find(connection=>connection.server===check.server&&connection.database===check.database);
    return {...check,connectionId:check.connectionId||match?.id||'',enabled:check.enabled===undefined?true:check.enabled,checkFileExists:check.checkFileExists===undefined?false:check.checkFileExists,filePath:check.filePath===undefined?'':check.filePath,impersonationId:check.impersonationId===undefined?'':check.impersonationId};
  });
  if(!Array.isArray(configuration.flowChecks)||configuration.flowChecks.some(check=>!check||
    ['name','connectionId','query','filePath','impersonationId'].some(field=>typeof check[field]!=='string')||typeof check.enabled!=='boolean'||typeof check.checkFileExists!=='boolean')){
    throw new Error('The API returned invalid flow checking settings.');
  }
  return configuration;
}

// The frame around every page: a narrow menu on the left, the page on the right.
// Administration opens here too, so a visited Monitoring page stays loaded behind it and keeps refreshing.
function Landing({canAdmin=false,adUser='',page='monitoring',adminApi,onAdminChanges} = {}) {
  const [summary,setSummary]=useState(null);
  const [reload,setReload]=useState(0);
  const visited=useRef(false);
  const monitoring=page==='monitoring';
  if(monitoring)visited.current=true;
  else if(page!=='admin')visited.current=false;
  const go=name=>{window.location.hash=`#/${name}`};
  const item=(name,label,icon,extra='')=><button className={`nav-item ${extra}${page===name?' active':''}`} aria-current={page===name?'page':undefined} onClick={()=>go(name)}><Icon name={icon} size={25}/>{label}</button>;
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <nav aria-label="Main">
          {item('monitoring','Monitoring','grid')}
          {item('flow-checking','Flow checking','flow')}
          {item('folder-monitoring','Folders','folder')}
          {item('settings','Settings','sliders')}
          {canAdmin&&<><hr/>{item('admin','Admin','settings','admin-button')}</>}
        </nav>
        <div className="sidebar-foot">
          <div className="connected-user" title={adUser||'The authenticated user was not provided by the web server.'}><small>Connected as</small><strong>{adUser||'Identity unavailable'}</strong></div>
          <div className="brand"><Icon name="signal" size={24}/><span>Signal Central</span></div>
          <VersionBadge/>
        </div>
      </aside>
      <main className="main">
        <div className="content">
          {(monitoring||(page==='admin'&&visited.current))&&<Monitoring active={monitoring} reload={reload} onSummary={setSummary}/>}
          {page==='flow-checking'&&<FlowChecking/>}
          {page==='folder-monitoring'&&<FolderMonitoring/>}
          {page==='settings'&&<Settings/>}
          {page==='admin'&&<Admin adUser={adUser} summary={visited.current?summary:null} api={adminApi} onChanges={onAdminChanges} onSaved={()=>setReload(value=>value+1)} onClose={()=>go('monitoring')}/>}
        </div>
      </main>
    </div>
  );
}

function FlowChecking() {
  const [flowTypes,setFlowTypes]=useState([]);
  const [flowTypeId,setFlowTypeId]=useState('');
  const [typesLoading,setTypesLoading]=useState(true);
  const [serialNumber,setSerialNumber]=useState('');
  const [result,setResult]=useState(null);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState('');
  useEffect(()=>{
    const controller=new AbortController();
    fetch('/api/flow-types',{cache:'no-store',signal:controller.signal}).then(async response=>{
      const data=await response.json();
      if(!response.ok)throw new Error(data.message||'Unable to load flow types.');
      if(!Array.isArray(data)||data.some(type=>!type||typeof type.id!=='string'||typeof type.name!=='string'||typeof type.description!=='string'))throw new Error('Invalid flow types response.');
      if(!controller.signal.aborted){setFlowTypes(data);setFlowTypeId(data[0]?.id||'')}
    }).catch(error=>{if(!controller.signal.aborted)setError(error.message)})
      .finally(()=>{if(!controller.signal.aborted)setTypesLoading(false)});
    return ()=>controller.abort();
  },[]);
  const search=async event=>{
    event.preventDefault();
    if(loading)return;
    setResult(null);
    setError('');
    if(!serialNumber.trim()){setError('Enter a Serial Number.');return}
    if(!flowTypeId){setError('Select a flow type.');return}
    setLoading(true);
    try{
      const response=await fetch('/api/flow-checking',{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({serialNumber:serialNumber.trim(),flowTypeId})
      });
      if(!response.headers.get('content-type')?.includes('application/json'))throw new Error('Flow Checking API unavailable. Restart the API server.');
      const data=await response.json();
      if(!response.ok)throw new Error(data.message||'Unable to run Flow Checking.');
      if(typeof data.serialNumber!=='string'||!Array.isArray(data.results)||!data.results.every(item=>item&&typeof item.name==='string'&&
        ((item.error===null&&typeof item.hasRecords==='boolean'&&((!item.hasRecords&&typeof item.source==='string'&&!!item.source.trim())||
          (item.hasRecords&&typeof item.filePath==='string'&&!!item.filePath.trim())||
          (item.hasRecords&&Number.isSafeInteger(item.checkIndex)&&item.checkIndex>=0&&typeof item.source==='string'&&!!item.source.trim()&&Array.isArray(item.resultSets)&&item.resultSets.some(set=>set?.rows?.length>0)&&item.resultSets.every(set=>set&&
            Array.isArray(set.columns)&&set.columns.every(column=>typeof column==='string')&&Array.isArray(set.rows)&&
            set.rows.every(row=>Array.isArray(row)&&row.length===set.columns.length&&row.every(cell=>cell===null||typeof cell==='string'))))))||
          (typeof item.error==='string'&&item.hasRecords===null)))){
        throw new Error('The API returned invalid flow checking results.');
      }
      setResult(data);
    }catch(error){setError(error.message)}
    finally{setLoading(false)}
  };
  return <>
    <div className="page-heading"><div><h1>Flow checking</h1><p>Enter a serial number to see how far a unit has travelled.</p></div></div>
    <form className="panel flow-search" onSubmit={search}><label>Flow type<select aria-label="Flow type" value={flowTypeId} disabled={loading||typesLoading} onChange={event=>{setFlowTypeId(event.target.value);setResult(null);setError('')}}>{flowTypes.length===0&&<option value="">No flow types configured</option>}{flowTypes.map(type=><option key={type.id} value={type.id}>{type.name}</option>)}</select></label><label>Serial Number<input value={serialNumber} disabled={loading} onChange={event=>{setSerialNumber(event.target.value);setResult(null);setError('')}} placeholder="Enter Unit / Package SN"/></label><button className="refresh-button" disabled={loading||typesLoading||!flowTypeId} type="submit">{loading?'Checking...':'Search'}</button></form>
    {flowTypes.find(type=>type.id===flowTypeId)?.description&&<p>{flowTypes.find(type=>type.id===flowTypeId).description}</p>}
    {error&&<p className="connection-result error" role="alert">{error}</p>}
    {loading&&<p role="status">Running configured flow checks...</p>}
    {result&&<><p>Results for {result.serialNumber}</p>{result.results.length===0?<p>No enabled flow checks. Add or enable entries in Admin.</p>:<FlowResults results={result.results}/>}</>}
  </>;
}

function FlowResults({results}) {
  const [positions,setPositions]=useState(()=>results.map((_,index)=>{
    const group=Math.floor(index/5),offset=index%5;
    return {x:24+(offset<3?offset:4-offset)*314,y:24+(group*2+(offset<3?0:1))*240};
  }));
  const [drag,setDrag]=useState(null);
  const [selected,setSelected]=useState(null);
  const [details,setDetails]=useState([]);
  const openDetail=async(column,value,token)=>{
    const requestId=Symbol();
    setDetails(current=>[...current,{column,value,loading:true,requestId}]);
    try{
      const response=await fetch('/api/flow-checking/drilldown',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({index:selected.index,column,value,token})
      });
      if(!response.headers.get('content-type')?.includes('application/json'))throw new Error('Drill-down API unavailable. Restart the API server.');
      const data=await response.json();
      if(!response.ok)throw new Error(data.message||'Unable to load related records.');
      if(typeof data.table!=='string'||!Array.isArray(data.resultSets)||!data.resultSets.every(set=>set&&
        Array.isArray(set.columns)&&set.columns.every(column=>typeof column==='string')&&Array.isArray(set.rows)&&
        set.rows.every(row=>Array.isArray(row)&&row.length===set.columns.length&&row.every(cell=>cell===null||typeof cell==='string')))){
        throw new Error('The API returned invalid related records.');
      }
      setDetails(current=>current.map(detail=>detail.requestId===requestId?{...detail,loading:false,...data}:detail));
    }catch(error){setDetails(current=>current.map(detail=>detail.requestId===requestId?{...detail,loading:false,error:error.message}:detail))}
  };
  const move=(index,x,y)=>setPositions(current=>current.map((position,i)=>i===index?{x:Math.max(24,x),y:Math.max(24,y)}:position));
  const width=Math.max(400,...positions.map(position=>position.x+274));
  const height=Math.max(280,...positions.map(position=>position.y+204));
  return <><div className="flow-canvas-scroll"><div className="flow-canvas" style={{width,height}}>
    <svg className="flow-connectors" width={width} height={height} aria-label="Connections in configured flow sequence">
      <defs><marker id="flow-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#557fc8"/></marker></defs>
      {positions.slice(0,-1).map((from,index)=>{
        const to=positions[index+1];
        if(Math.abs(to.y-from.y)>=180){
          const down=to.y>from.y;
          const x1=from.x+125,y1=from.y+(down?180:0);
          const x2=to.x+125,y2=to.y+(down?0:180);
          const middle=(y1+y2)/2;
          return <path key={index} data-from={index+1} data-to={index+2} d={`M ${x1} ${y1} C ${x1} ${middle}, ${x2} ${middle}, ${x2} ${y2}`} fill="none" stroke="#557fc8" strokeWidth="2" markerEnd="url(#flow-arrow)"/>;
        }
        const right=to.x>=from.x;
        const x1=from.x+(right?250:0),y1=from.y+90;
        const x2=to.x+(right?0:250),y2=to.y+90;
        const middle=(x1+x2)/2;
        return <path key={index} data-from={index+1} data-to={index+2} d={`M ${x1} ${y1} C ${middle} ${y1}, ${middle} ${y2}, ${x2} ${y2}`} fill="none" stroke="#557fc8" strokeWidth="2" markerEnd="url(#flow-arrow)"/>;
      })}
    </svg>
    {results.map((item,index)=><article key={index} className={`panel flow-result flow-movable ${item.error?'failed':item.hasRecords?'matched':'no-records'}`} style={{left:positions[index].x,top:positions[index].y}}>
      {item.hasRecords&&!item.error&&!item.filePath&&<button type="button" className="flow-result-open" aria-label={`View results for ${item.name}`} onClick={()=>setSelected({...item,index:item.checkIndex})}/>}
      <button type="button" className="result-drag-handle" aria-label={`Move result ${index+1}: ${item.name}`} title="Drag to move, or use arrow keys"
        onPointerDown={event=>{if(event.button!==0)return;event.currentTarget.setPointerCapture(event.pointerId);setDrag({index,x:event.clientX,y:event.clientY,start:positions[index]})}}
        onPointerMove={event=>{if(drag?.index===index)move(index,drag.start.x+event.clientX-drag.x,drag.start.y+event.clientY-drag.y)}}
        onPointerUp={()=>setDrag(null)} onPointerCancel={()=>setDrag(null)} onLostPointerCapture={()=>setDrag(null)}
        onKeyDown={event=>{const directions={ArrowLeft:[-20,0],ArrowRight:[20,0],ArrowUp:[0,-20],ArrowDown:[0,20]};const delta=directions[event.key];if(delta){event.preventDefault();move(index,positions[index].x+delta[0],positions[index].y+delta[1])}}}>::</button>
      <h2>{item.name}</h2><p>{item.error?'Check failed':item.hasRecords?`Records found in ${item.filePath||item.source}`:`No records found in ${item.source}`}</p>{item.error&&<p role="alert">{item.error}</p>}
    </article>)}
  </div></div>
  {selected&&<dialog className="content-dialog flow-results-dialog" ref={element=>{if(element&&!element.open)element.showModal()}} onCancel={()=>setSelected(null)} onClose={()=>setSelected(null)} aria-labelledby="flow-results-heading">
    <div className="content-dialog-heading"><h2 id="flow-results-heading">{selected.name} - Query results</h2><button className="refresh-button" onClick={()=>setSelected(null)}>Close</button></div>
    <FlowResultTables resultSets={selected.resultSets} regionPrefix="Query" onDrilldown={openDetail}/>
  </dialog>}
  {details.map((detail,level)=><dialog key={level} className="content-dialog flow-results-dialog" ref={element=>{if(element&&!element.open)element.showModal()}} onCancel={()=>setDetails(current=>current.slice(0,level))} onClose={()=>setDetails(current=>current.slice(0,level))} aria-labelledby={`flow-detail-heading-${level}`}>
    <div className="content-dialog-heading"><h2 id={`flow-detail-heading-${level}`}>{detail.table||detail.column} - Related record</h2><button className="refresh-button" onClick={()=>setDetails(current=>current.slice(0,level))}>Close</button></div>
    <p>{detail.column}: {detail.value}</p>
    {detail.loading&&<p role="status">Loading related records...</p>}
    {detail.error&&<p role="alert" className="connection-result error">{detail.error}</p>}
    {detail.resultSets&&<FlowResultTables resultSets={detail.resultSets} regionPrefix="Related" onDrilldown={openDetail}/>}
    {detail.resultSets?.length===0&&<p>No matching records.</p>}
  </dialog>)}</>;
}

function FolderMonitoring() {
  const [folders,setFolders]=useState([]);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [refresh,setRefresh]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    let timer;
    const load=async()=>{
      setLoading(true);
      setError('');
      setFolders([]);
      try{
        const response=await fetch('/api/folder-monitoring',{cache:'no-store',signal:controller.signal});
        if(!response.headers.get('content-type')?.toLowerCase().includes('application/json')){
          throw new Error(`Folder monitoring API returned an unexpected response (HTTP ${response.status}). Check the API server and proxy configuration.`);
        }
        const result=await response.json();
        if(!response.ok)throw new Error(result.message||'Unable to load folder monitoring.');
        if(!Array.isArray(result.folders)||!result.folders.every(folder=>folder&&
          typeof folder.name==='string'&&typeof folder.path==='string'&&Number.isSafeInteger(folder.threshold)&&folder.threshold>=0&&
          ((typeof folder.error==='string'&&folder.fileCount===null&&folder.earliestCreated===null)||
           (folder.error===null&&Number.isSafeInteger(folder.fileCount)&&folder.fileCount>=0&&
            ((folder.fileCount===0&&folder.earliestCreated===null)||
             (folder.fileCount>0&&typeof folder.earliestCreated==='string'&&!Number.isNaN(Date.parse(folder.earliestCreated)))))))){
          throw new Error('The API returned invalid folder monitoring data.');
        }
        if(!controller.signal.aborted){
          setFolders([...result.folders].sort((a,b)=>(b.fileCount??-1)-(a.fileCount??-1)));
        }
      }catch(error){
        if(!controller.signal.aborted){
          setError(error.message);
        }
      }finally{
        if(!controller.signal.aborted){
          setLoading(false);
          timer=setTimeout(()=>setRefresh(value=>value+1),60000);
        }
      }
    };
    load();
    const onFocus=()=>setRefresh(value=>value+1);
    window.addEventListener('focus',onFocus);
    return()=>{controller.abort();clearTimeout(timer);window.removeEventListener('focus',onFocus)};
  },[refresh]);
  return <section className="folder-monitoring" aria-labelledby="folder-monitoring-heading">
    <div className="page-heading"><div><h1 id="folder-monitoring-heading">Folder monitoring</h1><p>Files waiting in each folder and when the oldest one was created.</p></div><button className="refresh-button" disabled={loading} onClick={()=>setRefresh(value=>value+1)}><Icon name="refresh" size={16}/> {loading?'Refreshing...':'Refresh'}</button></div>
    {error&&<p className="connection-result error" role="alert">{error}</p>}
    <div className="panel table-panel folder-monitoring-table"><table><thead><tr><th>Folder</th><th>Network path</th><th>Files</th><th>Oldest file created</th></tr></thead><tbody>
      {loading&&<tr><td colSpan="4">Loading folder monitoring...</td></tr>}
      {!loading&&!error&&folders.length===0&&<tr><td colSpan="4">No network paths configured.</td></tr>}
      {!loading&&folders.map(folder=><tr key={folder.name}><td>{folder.name}</td><td className="folder-path">{folder.path}</td><td className={!folder.error&&folder.fileCount>folder.threshold?'file-count-over-threshold':undefined} title={`Threshold: ${folder.threshold}`}>{folder.error?'Unavailable':folder.fileCount.toLocaleString()}</td><td>{folder.error?<span className="folder-error" role="alert">{folder.error}</span>:folder.earliestCreated===null?'No files':new Date(folder.earliestCreated).toLocaleString()}</td></tr>)}
    </tbody></table></div>
  </section>;
}

const adminSections=[
  ['Configuration',[['signals','Signals and connections'],['flows','Flow checks'],['paths','Network file paths'],['access','Who can open Admin']]],
  ['System',[['update','Application update'],['files','Files'],['transfer','Export and import'],['history','Configuration settings history'],['connected','Connected user'],['cache','Cache usage']]]
];

function ConfigurationHistory() {
  const [entries,setEntries]=useState([]);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [refresh,setRefresh]=useState(0);
  const [selected,setSelected]=useState(null);
  useEffect(()=>{
    const controller=new AbortController();
    const load=async()=>{
      setLoading(true);setError('');
      try{
        const response=await fetch('/api/admin/configuration-history',{cache:'no-store',signal:controller.signal});
        const result=await response.json();
        if(!response.ok)throw new Error(result.message||'Unable to load configuration history.');
        if(!Array.isArray(result.entries)||result.entries.some(entry=>!entry||!Array.isArray(entry.changes)))throw new Error('Invalid configuration history response.');
        if(!controller.signal.aborted){setEntries(result.entries);setSelected(null)}
      }catch(loadError){if(!controller.signal.aborted){setEntries([]);setError(loadError.message)}}
      finally{if(!controller.signal.aborted)setLoading(false)}
    };
    load();
    return()=>controller.abort();
  },[refresh]);
  return <>
    <div className="section-head"><div><h2>Configuration settings history</h2><p>Changes saved through Signal Central during the last 30 days, newest first.</p></div>
      <button type="button" className="refresh-button" disabled={loading} onClick={()=>setRefresh(value=>value+1)}>Refresh</button></div>
    <p className="flow-note">Passwords and unclassified values are redacted. Changes made outside Signal Central are not recorded.</p>
    {error&&<p className="connection-result error" role="alert">{error}</p>}
    <SearchableList items={entries} label="configuration history" followAdded={false} alwaysShowSearch
      searchText={entry=>[entry.when,new Date(entry.when).toLocaleString(),entry.user||'Identity unavailable',entry.source,
        ...entry.changes.flatMap(change=>[change.setting,change.before,change.after])]}>
      {rows=><div className="panel table-panel configuration-history-table"><table><thead><tr><th>Changed</th><th>By</th><th>Source</th><th>Changes</th><th></th></tr></thead><tbody>
        {loading&&entries.length===0&&<tr><td colSpan="5">Loading configuration history...</td></tr>}
        {!loading&&!error&&entries.length===0&&<tr><td colSpan="5">No configuration changes in the last 30 days.</td></tr>}
        {rows.map(({item:entry,index})=><tr key={index} className="configuration-history-row" onClick={()=>setSelected(entry)}>
          <td>{new Date(entry.when).toLocaleString()}</td><td>{entry.user||'Identity unavailable'}</td><td>{entry.source}</td>
          <td>{entry.changes.length} {entry.changes.length===1?'change':'changes'}</td>
          <td><button type="button" className="content-link" aria-haspopup="dialog">View details</button></td>
        </tr>)}
      </tbody></table></div>}
    </SearchableList>
    {selected&&<dialog className="content-dialog flow-results-dialog" ref={element=>{if(element&&!element.open)element.showModal()}}
      onCancel={()=>setSelected(null)} onClose={()=>setSelected(null)} aria-labelledby="configuration-history-detail-heading">
      <div className="content-dialog-heading"><div><h2 id="configuration-history-detail-heading">Configuration change details</h2>
        <p>{new Date(selected.when).toLocaleString()} · {selected.user||'Identity unavailable'} · {selected.source}</p></div>
        <button type="button" className="cancel-button" onClick={()=>setSelected(null)}>Close</button></div>
      <div className="flow-result-table"><table><thead><tr><th>Setting</th><th>From</th><th>To</th></tr></thead><tbody>
        {selected.changes.map((change,index)=><tr key={index}><td>{change.setting}</td><td>{change.before}</td><td>{change.after}</td></tr>)}
      </tbody></table></div>
    </dialog>}
  </>;
}

function ConnectedUsers() {
  const [users,setUsers]=useState([]);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [refresh,setRefresh]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    let timer;
    const load=async()=>{
      setLoading(true);setError('');
      try{
        const response=await fetch('/api/admin/connected-users',{cache:'no-store',signal:controller.signal});
        if(!response.headers.get('content-type')?.includes('application/json'))throw new Error('Connected users API unavailable.');
        const result=await response.json();
        if(!response.ok)throw new Error(result.message||'Unable to load connected users.');
        if(!Array.isArray(result.users)||result.users.some(user=>!user||
          (user.identity!==null&&(typeof user.identity!=='string'||!user.identity.trim()))||
          typeof user.lastSeen!=='string'||Number.isNaN(Date.parse(user.lastSeen))))throw new Error('Invalid connected users response.');
        if(!controller.signal.aborted)setUsers(result.users);
      }catch(loadError){
        if(!controller.signal.aborted){setUsers([]);setError(loadError.message)}
      }finally{
        if(!controller.signal.aborted){setLoading(false);timer=setTimeout(load,30000)}
      }
    };
    load();
    return()=>{controller.abort();clearTimeout(timer)};
  },[refresh]);
  return <>
    <div className="section-head"><div><h2>Connected user</h2><p>Accounts seen in the last 2 minutes. Multiple tabs share one row; unidentified visitors share one row.</p></div>
      <button type="button" className="refresh-button" disabled={loading} onClick={()=>setRefresh(value=>value+1)}>Refresh</button></div>
    <p className="flow-note">Browser sleep or network interruptions can make an open tab disappear. This list resets when the API restarts.</p>
    {error&&<p className="connection-result error" role="alert">{error}</p>}
    <div className="panel table-panel"><table><thead><tr><th>Windows user</th><th>Last seen</th></tr></thead><tbody>
      {loading&&users.length===0&&<tr><td colSpan="2">Loading connected users...</td></tr>}
      {!loading&&!error&&users.length===0&&<tr><td colSpan="2">No active users.</td></tr>}
      {users.map(user=><tr key={user.identity||''}><td>{user.identity||'Identity unavailable'}</td><td>{new Date(user.lastSeen).toLocaleString()}</td></tr>)}
    </tbody></table></div>
  </>;
}

function Admin({adUser='',summary=null,api=null,onChanges,onSaved,onClose} = {}) {
  const [draggedFlow,setDraggedFlow]=useState(null);
  const [flowTypeChoice,setFlowTypeChoice]=useState('');
  const [flowCheckChoice,setFlowCheckChoice]=useState(null);
  const [flowSearch,setFlowSearch]=useState('');
  const [section,setSection]=useState('signals');
  const [filesOpened,setFilesOpened]=useState(false);
  const [fileChanged,setFileChanged]=useState(false);
  // The configuration as last loaded or saved; null until it has loaded, so an unread configuration cannot be overwritten.
  const [baseline,setBaseline]=useState(null);
  const openSection=key=>{
    setSection(key);
    if(key==='files')setFilesOpened(true);
    window.scrollTo?.(0,0);
  };
  const [saved,setSaved]=useState(false);
  const [connection,setConnection]=useState({timeout:'30'});
  const [paths,setPaths]=useState([]);
  const [flowChecks,setFlowChecks]=useState([]);
  const [flowTypes,setFlowTypes]=useState(defaultFlowTypes());
  const [fileSignals,setFileSignals]=useState([]);
  const [sqlSignals,setSqlSignals]=useState([]);
  const [sftpSignals,setSftpSignals]=useState([]);
  const [ftpSignals,setFtpSignals]=useState([]);
  const [sqlConnections,setSqlConnections]=useState([]);
  const [sftpServers,setSftpServers]=useState([]);
  const [ftpServers,setFtpServers]=useState([]);
  const [fileImpersonations,setFileImpersonations]=useState([]);
  const [loading,setLoading]=useState(true);
  const [saveState,setSaveState]=useState('');
  const [saveMessage,setSaveMessage]=useState('');
  const [transferState,setTransferState]=useState('');
  const [transferMessage,setTransferMessage]=useState('');
  const [runtimeUser,setRuntimeUser]=useState('');
  const [runtimeUserError,setRuntimeUserError]=useState('');
  const [portalAdmins,setPortalAdmins]=useState([]);
  const [savedPortalAdmins,setSavedPortalAdmins]=useState([]);
  const [portalAdminDraft,setPortalAdminDraft]=useState('');
  const busy=loading||saveState==='saving'||transferState!=='';
  // The parts of a configuration that Administration edits, in the shape kept on screen.
  const onScreen=configuration=>({
    connection:{timeout:String(configuration.connection.timeout)},paths:configuration.paths,flowChecks:configuration.flowChecks,
    flowTypes:configuration.flowTypes||defaultFlowTypes(),fileSignals:configuration.fileSignals,sqlSignals:configuration.sqlSignals,
    sftpSignals:configuration.sftpSignals||[],ftpSignals:configuration.ftpSignals||[],sqlConnections:configuration.sqlConnections,sftpServers:configuration.sftpServers,ftpServers:configuration.ftpServers||[],
    fileImpersonations:configuration.fileImpersonations||[],portalAdmins:Array.isArray(configuration.portalAdmins)?configuration.portalAdmins:[]
  });
  const applyConfiguration=configuration=>{
    setConnection({timeout:String(configuration.connection.timeout)});
    setPaths(configuration.paths);
    setFlowChecks(configuration.flowChecks);
    setFlowTypes(configuration.flowTypes||defaultFlowTypes());
    setFileSignals(configuration.fileSignals);
    setSqlSignals(configuration.sqlSignals);
    setSftpSignals(configuration.sftpSignals||[]);
    setFtpSignals(configuration.ftpSignals||[]);
    setSqlConnections(configuration.sqlConnections);
    setSftpServers(configuration.sftpServers);
    setFtpServers(configuration.ftpServers||[]);
    setFileImpersonations(configuration.fileImpersonations||[]);
    const savedAdmins=Array.isArray(configuration.portalAdmins)?configuration.portalAdmins:[];
    setPortalAdmins(savedAdmins);
    setSaved(false);
  };
  const loadConfiguration=async()=>{
    setLoading(true);
    setSaveMessage('');
    setSaved(false);
    setTransferMessage('');
    try{
      const configuration=await getConfiguration();
      applyConfiguration(configuration);
      setBaseline(onScreen(configuration));
      setSavedPortalAdmins(Array.isArray(configuration.portalAdmins)?configuration.portalAdmins:[]);
    }catch(error){
      setSaveMessage(error.message);
    }finally{
      setLoading(false);
    }
  };
  useEffect(()=>{
    const controller=new AbortController();
    loadConfiguration();
    const loadRuntimeUser=async()=>{
      try{
        const response=await fetch('/api/admin/runtime-user',{cache:'no-store',signal:controller.signal});
        const result=await response.json();
        if(!response.ok)throw new Error(result.message||'Unable to determine the API process user.');
        if(typeof result.username!=='string'||!result.username.trim())throw new Error('The API returned an invalid process user.');
        if(!controller.signal.aborted)setRuntimeUser(result.username);
      }catch(error){if(!controller.signal.aborted)setRuntimeUserError(error.message)}
    };
    loadRuntimeUser();
    return()=>controller.abort();
  },[]);
  const updatePaths=next=>{
    setPaths(next);
    setSaved(false);
    setSaveMessage('');
  };
  const addPath=()=>updatePaths([...paths,{name:'',value:'',monitoring:true,signalType:'SFCCOM',threshold:100}]);
  const updateFlowChecks=next=>{
    setFlowChecks(next);
    setSaved(false);
    setSaveMessage('');
  };
  const moveFlowCheck=(from,to)=>{
    if(busy||from===to||from<0||to<0||from>=flowChecks.length||to>=flowChecks.length)return;
    if((flowChecks[from].flowTypeId??defaultFlowTypeId)!==(flowChecks[to].flowTypeId??defaultFlowTypeId))return;
    const next=[...flowChecks];
    const [check]=next.splice(from,1);
    next.splice(to,0,check);
    // Keep the editor on the same check after the positions change.
    const open=selectedCheck.index;
    setFlowCheckChoice(open===from?to:from<open&&to>=open?open-1:from>open&&to<=open?open+1:open);
    updateFlowChecks(next);
  };
  const selectedType=flowTypes.find(type=>type.id===flowTypeChoice)||flowTypes[0];
  const typeChecks=flowChecks.map((check,index)=>({check,index}))
    .filter(({check})=>(check.flowTypeId??defaultFlowTypeId)===selectedType?.id)
    .map((entry,position)=>({...entry,position:position+1}));
  const selectedCheck=typeChecks.find(entry=>entry.index===flowCheckChoice)||typeChecks[0];
  const listedChecks=typeChecks.filter(({check})=>`${check.name}\n${check.query}\n${sqlConnections.find(item=>item.id===check.connectionId)?.name||''}`.toLowerCase().includes(flowSearch.trim().toLowerCase()));
  const missingFlowFields=check=>[
    !check.name.trim()&&'name',
    !sqlConnections.some(item=>item.id===check.connectionId)&&'SQL connection',
    !check.query.trim()&&'SQL query',
    check.checkFileExists&&!check.filePath?.trim()&&'network path',
    check.checkFileExists&&check.impersonationId==='__select__'&&'file-based impersonation'
  ].filter(Boolean);
  const addFlowCheck=()=>{
    setFlowCheckChoice(flowChecks.length);
    setFlowSearch('');
    updateFlowChecks([...flowChecks,{flowTypeId:selectedType.id,name:'',connectionId:'',query:'',enabled:true,checkFileExists:false,filePath:'',impersonationId:''}]);
  };
  const removeFlowCheck=index=>{
    const rest=typeChecks.filter(entry=>entry.index!==index);
    const next=rest.find(entry=>entry.index>index)||rest[rest.length-1];
    setFlowCheckChoice(next?next.index-(next.index>index?1:0):null);
    updateFlowChecks(flowChecks.filter((_,i)=>i!==index));
  };
  const generateSampleQuery=index=>{
    const check=flowChecks[index];
    const sample=sampleFlowQuery({checkFileExists:check.checkFileExists});
    if(check.query.trim()&&check.query!==sample&&!window.confirm('Replace the current SQL Query with the sample query? The current query will be lost unless you cancel and copy it first.'))return;
    updateFlowChecks(flowChecks.map((item,i)=>i===index?{...item,query:sample}:item));
  };
  const updateFlowTypes=next=>{setFlowTypes(next);setSaved(false);setSaveMessage('')};
  const addPortalAdmin=()=>{
    const user=portalAdminDraft.trim();
    if(!user)return;
    if(portalAdmins.some(item=>item.toLowerCase()===user.toLowerCase())){setSaveMessage('This AD user has already been added.');return}
    setPortalAdmins([...portalAdmins,user]);
    setPortalAdminDraft('');
    setSaved(false);
    setSaveMessage('');
  };
  const addFlowType=()=>{
    const bytes=globalThis.crypto.getRandomValues(new Uint8Array(16));
    const id=Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');
    setFlowTypeChoice(id);
    setFlowSearch('');
    updateFlowTypes([...flowTypes,{id,name:'',description:''}]);
  };
  const saveConfiguration=async()=>{
    if(saveState==='saving'||!baseline)return false;
    setSaved(false);
    setSaveMessage('');
    setTransferMessage('');
    setSaveState('saving');
    try{
      if(paths.some(path=>path.threshold===''||!Number.isSafeInteger(Number(path.threshold))||Number(path.threshold)<0)){
        throw new Error('Threshold must be a non-negative safe integer.');
      }
      const response=await fetch('/api/admin/configuration',{
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body:JSON.stringify({
          portalAdmins,
          connection:{...connection,timeout:Number(connection.timeout)},
          flowChecks,
          flowTypes,
          fileSignals,
          sqlSignals,
          sftpSignals,
          ftpSignals,
          sqlConnections,
          sftpServers,
          ftpServers,
          fileImpersonations,
          paths:paths.map(path=>({...path,threshold:Number(path.threshold)}))
        })
      });
      const result=await response.json();
      if(!response.ok||result.success!==true)throw new Error(result.message||'Unable to save configuration.');
      const expectedPortalAdmins=[...new Set(portalAdmins.map(user=>user.trim()).filter(Boolean))];
      if(!Array.isArray(result.portalAdmins)||JSON.stringify(result.portalAdmins)!==JSON.stringify(expectedPortalAdmins)){
        throw new Error('The server did not confirm saving the Portal Admin users. Restart or update the Signal Central API, then try again.');
      }
      setPortalAdmins(result.portalAdmins);
      setSavedPortalAdmins(result.portalAdmins);
      const savedSql=sqlConnections.map(({password,protectedSecret,requiresPassword,...item})=>({...item,hasSecret:item.authentication==='SQL account'||(item.authentication==='Windows (service account)'&&Boolean((item.username||'').trim())&&(Boolean(password)||item.hasSecret))}));
      const savedSftp=sftpServers.map(({password,protectedSecret,requiresPassword,...item})=>({...item,hasSecret:item.authentication==='Password'||Boolean(password)||item.hasSecret}));
      const savedFtp=ftpServers.map(({password,protectedSecret,requiresPassword,...item})=>({...item,hasSecret:true}));
      const savedImpersonations=fileImpersonations.map(({password,protectedSecret,requiresPassword,...item})=>({...item,hasSecret:true}));
      setSqlConnections(savedSql);
      setSftpServers(savedSftp);
      setFtpServers(savedFtp);
      setFileImpersonations(savedImpersonations);
      setBaseline({connection,paths,flowChecks,flowTypes,fileSignals,sqlSignals,sftpSignals,ftpSignals,sqlConnections:savedSql,sftpServers:savedSftp,ftpServers:savedFtp,fileImpersonations:savedImpersonations,portalAdmins:result.portalAdmins});
      setSaved(true);
      if(result.historyWarning)setSaveMessage(result.historyWarning);
      onSaved?.();
      return !result.historyWarning;
    }catch(error){
      const saveError=error.message;
      const requestedAdmins=[...new Map(portalAdmins.map(user=>[user.trim().toLowerCase(),user.trim()])).values()];
      const savedAdmins=[...new Map(savedPortalAdmins.map(user=>[user.trim().toLowerCase(),user.trim()])).values()];
      if(JSON.stringify(requestedAdmins)!==JSON.stringify(savedAdmins)){
        try{
          const response=await fetch('/api/admin/portal-admins',{
            method:'POST',
            headers:{'Content-Type':'application/json'},
            body:JSON.stringify({portalAdmins:requestedAdmins})
          });
          const result=await response.json();
          if(!response.ok||result.success!==true||!Array.isArray(result.portalAdmins)||
            JSON.stringify(result.portalAdmins)!==JSON.stringify(requestedAdmins)){
            throw new Error(result.message||'The API did not confirm the Portal Admin users.');
          }
          setPortalAdmins(result.portalAdmins);
          setSavedPortalAdmins(result.portalAdmins);
          setBaseline(current=>({...current,portalAdmins:result.portalAdmins}));
          setSaveMessage(`Portal Admin users were saved. The other configuration was not saved: ${saveError}${result.historyWarning ? ` ${result.historyWarning}` : ''}`);
          return;
        }catch(portalAdminError){
          setSaveMessage(`${saveError} Portal Admin users were also not saved: ${portalAdminError.message}`);
          return;
        }
      }
      setSaveMessage(saveError);
    }finally{
      setSaveState('');
    }
  };
  const exportSettings=async(portable)=>{
    setTransferState('exporting');setSaveMessage('');setTransferMessage('');
    try{
      if(paths.some(path=>path.threshold===''||!Number.isSafeInteger(Number(path.threshold))||Number(path.threshold)<0))throw new Error('Threshold must be a non-negative safe integer.');
      const response=await fetch('/api/admin/configuration/export',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({connection:{...connection,timeout:Number(connection.timeout)},paths:paths.map(path=>({...path,threshold:Number(path.threshold)})),flowChecks,flowTypes,fileSignals,sqlSignals,sftpSignals,ftpSignals,sqlConnections,sftpServers,ftpServers,fileImpersonations,portable})
      });
      const result=await response.json();
      if(!response.ok)throw new Error(result.message||'Unable to export settings.');
      const url=URL.createObjectURL(new Blob([JSON.stringify(result,null,2)],{type:'application/json'}));
      const link=document.createElement('a');
      link.href=url;link.download=portable?'signal-central-configuration-portable.json':'signal-central-configuration.json';
      document.body.appendChild(link);link.click();link.remove();URL.revokeObjectURL(url);
      setTransferMessage(portable?'Portable settings exported without passwords or key passphrases. Re-enter them after importing.':'Settings exported. Encrypted credentials require the same Windows account and machine to restore.');
    }catch(error){setSaveMessage(error.message)}
    finally{setTransferState('')}
  };
  const importSettings=async event=>{
    const file=event.target.files?.[0];
    event.target.value='';
    if(!file)return;
    if(!window.confirm('Replace on-screen settings with this file? This machine\'s saved connections (SQL Server, SFTP, FTP, file impersonation) and Portal Admin list are kept; flow checks and signals are linked to them by ID or name. Nothing is saved until Save configuration.'))return;
    setTransferState('importing');setSaveMessage('');setTransferMessage('');
    try{
      if(file.size>10*1024*1024)throw new Error('Configuration file exceeds the 10 MiB limit.');
      let payload;
      try{payload=JSON.parse(await file.text())}
      catch(error){throw new Error(`Unable to read configuration JSON: ${error.message}`)}
      const response=await fetch('/api/admin/configuration/import',{
        method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)
      });
      const result=await response.json();
      if(!response.ok||result.success!==true)throw new Error(result.message||'Unable to import settings.');
      applyConfiguration(result.configuration);
      const missing=[...result.configuration.sqlConnections,...result.configuration.sftpServers,...(result.configuration.ftpServers||[]),...(result.configuration.fileImpersonations||[])].filter(item=>item.requiresPassword).map(item=>item.name);
      const added=Array.isArray(result.addedConnections)?result.addedConnections:[];
      setTransferMessage(`Settings imported. This machine's connections and Portal Admin list were kept. ${added.length?`Added connections not found on this machine: ${added.join(', ')}. `:''}${missing.length?`Re-enter passwords or key passphrases under Signals and connections → Connections for: ${missing.join(', ')}. `:''}Review them, then Save configuration to apply, or Discard to restore saved settings.`);
    }catch(error){setSaveMessage(error.message)}
    finally{setTransferState('')}
  };
  const changes=describeChanges(baseline,{connection,paths,flowChecks,flowTypes,fileSignals,sqlSignals,sftpSignals,ftpSignals,sqlConnections,sftpServers,ftpServers,fileImpersonations,portalAdmins});
  const unsaved=[...changes,...(fileChanged?['Edited a server file (Files)']:[])];
  if(api)api.current={save:saveConfiguration};
  useEffect(()=>{
    onChanges?.({list:unsaved,configuration:changes.length>0});
    if(!unsaved.length)return;
    const warn=event=>{event.preventDefault();event.returnValue=''};
    window.addEventListener('beforeunload',warn);
    return()=>window.removeEventListener('beforeunload',warn);
  },[unsaved.join('|')]);
  useEffect(()=>()=>onChanges?.({list:[],configuration:false}),[]);
  const heading=(title,text,action)=><div className="section-head"><div><h2>{title}</h2><p>{text}</p></div>{action}</div>;
  return <div className="admin-page">
    <div className="page-heading"><div><h1>Administration</h1><p className="admin-profile">{summary&&'Monitoring keeps running while you are here. '}<span>API process account</span> <strong>{runtimeUser||(runtimeUserError?'User unavailable':'Loading user...')}</strong>{runtimeUserError&&<span role="alert">{runtimeUserError}</span>}</p></div>
      {summary&&<button type="button" className={`live-status ${summary.problems?'problem':''}`} onClick={onClose}>{summary.text}</button>}
      <button type="button" className="cancel-button" onClick={onClose}><Icon name="back" size={19}/>Back to monitoring</button>
    </div>
    {saved&&<span className="saved-toast" role="status"><Icon name="check" size={18}/> Configuration saved</span>}
    <div className="admin-columns">
      <nav className="admin-nav" aria-label="Administration sections">{adminSections.map(([group,items])=><React.Fragment key={group}><p>{group}</p>{items.map(([key,label])=><button type="button" key={key} aria-current={section===key?'true':undefined} onClick={()=>openSection(key)}>{label}</button>)}</React.Fragment>)}</nav>
      <div className="admin-main">
        {loading&&<p className="connection-result" role="status">Loading saved configuration...</p>}
        {saveMessage&&!changes.length&&<p className="connection-result error" role="alert">{saveMessage}</p>}
        {transferMessage&&<p className="connection-result" role="status">{transferMessage}</p>}
        <section className="admin-section" hidden={section!=='signals'}>
          {heading('Signals and connections','What the dashboard watches, and the servers and accounts it uses.')}
          <MonitoringSettings signals={fileSignals} busy={busy} onChange={next=>{setFileSignals(next);setSaved(false);setSaveMessage('')}} sqlSignals={sqlSignals} onSqlSignalsChange={next=>{setSqlSignals(next);setSaved(false);setSaveMessage('')}} sftpSignals={sftpSignals} onSftpSignalsChange={next=>{setSftpSignals(next);setSaved(false);setSaveMessage('')}} ftpSignals={ftpSignals} onFtpSignalsChange={next=>{setFtpSignals(next);setSaved(false);setSaveMessage('')}} sqlConnections={sqlConnections} sftpServers={sftpServers} ftpServers={ftpServers} fileImpersonations={fileImpersonations} flowChecks={flowChecks} onConnectionsChange={next=>{if(next.sqlConnections)setSqlConnections(next.sqlConnections);if(next.sftpServers)setSftpServers(next.sftpServers);if(next.ftpServers)setFtpServers(next.ftpServers);if(next.fileImpersonations)setFileImpersonations(next.fileImpersonations);setSaved(false);setSaveMessage('')}}/>
        </section>
        <section className="admin-section flow-checking-panel" hidden={section!=='flows'}>
          {heading('Flow checks','Queries that run, in this order, when someone checks a serial number.',<button className="add-button" disabled={busy} onClick={addFlowType}>+ Add flow type</button>)}
          <div id="admin-flows">
          <p className="flow-note">SQL Server connections are managed under Signals and connections. Each flow check uses the selected connection's server, database, authentication and timeout.</p>
          {flowTypes.length===0&&<p className="flow-check-empty">No flow types configured.</p>}
          {flowTypes.map((type,typeIndex)=>type===selectedType&&<section className="flow-type" key={type.id}>
          <div className="flow-check-heading flow-type-heading"><select className="flow-type-picker" aria-label="Flow type to edit" value={type.id} onChange={event=>{setFlowTypeChoice(event.target.value);setFlowCheckChoice(null);setFlowSearch('')}}>{flowTypes.map(item=><option key={item.id} value={item.id}>{item.name||'New flow type'}</option>)}</select><span className="flow-count">{typeChecks.length} checks</span><button className="text-button" disabled={busy} onClick={()=>{
            if(typeChecks.length){setSaveMessage('Remove the checks in this flow type before removing it.');return}
            updateFlowTypes(flowTypes.filter(item=>item.id!==type.id));
          }}>Remove flow type</button></div>
          <div id={`flow-type-${type.id}`}>
          <div className="form-grid"><label>Flow type<input aria-label={`Flow type ${typeIndex+1}`} maxLength={200} value={type.name} disabled={busy} onChange={event=>updateFlowTypes(flowTypes.map(item=>item.id===type.id?{...item,name:event.target.value}:item))}/></label><label>Description<input aria-label={`Flow type description ${typeIndex+1}`} maxLength={500} value={type.description} disabled={busy} onChange={event=>updateFlowTypes(flowTypes.map(item=>item.id===type.id?{...item,description:event.target.value}:item))}/></label></div>
          <div className="flow-master">
          <div className="flow-list">
            {typeChecks.length>0&&<input type="search" className="list-search" aria-label="Search flow checks" placeholder="Search flow checks…" value={flowSearch} onChange={event=>setFlowSearch(event.target.value)}/>}
            {typeChecks.length===0&&<p className="flow-check-empty">No flow checks configured.</p>}
            {typeChecks.length>0&&listedChecks.length===0&&<p className="flow-check-empty">No flow checks match the search.</p>}
            <ol>{listedChecks.map(({check,index,position})=>{
              const missing=missingFlowFields(check);
              return <li className={`flow-list-row${index===selectedCheck.index?' selected':''}${draggedFlow===index?' dragging':''}`} data-flow-index={index} key={index}>
                <button type="button" className="flow-drag-handle" disabled={busy} aria-label={`Reorder flow check ${index+1}`} title="Drag to reorder, or use Up and Down arrow keys" onPointerDown={event=>{if(event.button!==0)return;event.currentTarget.setPointerCapture(event.pointerId);setDraggedFlow(index)}} onPointerUp={event=>{if(draggedFlow===null)return;const target=document.elementFromPoint(event.clientX,event.clientY)?.closest('[data-flow-index]');if(target)moveFlowCheck(draggedFlow,Number(target.dataset.flowIndex));setDraggedFlow(null)}} onPointerCancel={()=>setDraggedFlow(null)} onLostPointerCapture={()=>setDraggedFlow(null)} onKeyDown={event=>{if(event.key==='ArrowUp'||event.key==='ArrowDown'){event.preventDefault();moveFlowCheck(index,index+(event.key==='ArrowUp'?-1:1))}}}>⋮⋮</button>
                <button type="button" className="flow-list-item" aria-current={index===selectedCheck.index?'true':undefined} onClick={()=>setFlowCheckChoice(index)}><span>{position}</span><span className="flow-list-name">{check.name.trim()||'Unnamed check'}</span>{!check.enabled&&<span className="flow-count">Off</span>}{missing.length>0&&<span className="flow-list-warning" role="img" aria-label={`Missing ${missing.join(', ')}`} title={`Missing ${missing.join(', ')}`}>⚠</span>}</button>
              </li>;
            })}</ol>
            <button type="button" className="add-button" disabled={busy} onClick={addFlowCheck}>+ Add flow check</button>
          </div>
          {typeChecks.filter(entry=>entry===selectedCheck).map(({check,index,position})=><div className="flow-check-entry" key={index}>
            <div className="flow-check-heading"><strong>Flow check {position}{check.name.trim()&&<span className="flow-check-name"> · {check.name}</span>}</strong><label className="flow-enable"><input type="checkbox" aria-label={`Enable flow check ${index+1}`} checked={check.enabled} disabled={busy} onChange={event=>updateFlowChecks(flowChecks.map((item,i)=>i===index?{...item,enabled:event.target.checked}:item))}/>Enable</label><button className="text-button" disabled={busy} aria-label={`Remove flow check ${index+1}`} onClick={()=>removeFlowCheck(index)}>Remove</button></div>
            {missingFlowFields(check).length>0&&<p className="flow-impersonation-hint flow-list-warning">⚠ Missing {missingFlowFields(check).join(', ')}</p>}
            <div className="form-grid">
              <label>Flow Checking Name<input aria-label={`Flow Checking Name ${index+1}`} maxLength={200} value={check.name} disabled={busy} onChange={event=>updateFlowChecks(flowChecks.map((item,i)=>i===index?{...item,name:event.target.value}:item))}/></label>
              <label>SQL Server connection<select aria-label={`SQL Server connection ${index+1}`} value={check.connectionId||''} disabled={busy} onChange={event=>updateFlowChecks(flowChecks.map((item,i)=>i===index?{...item,connectionId:event.target.value}:item))}><option value="">Select a SQL Server connection</option>{sqlConnections.map(connection=><option key={connection.id} value={connection.id}>{connection.name}</option>)}</select></label>
            </div>
            <div className="flow-query-actions"><button type="button" className="add-button flow-sample-button" disabled={busy} aria-label={`Generate Sample SQL Query for flow check ${index+1}`} onClick={()=>generateSampleQuery(index)}>Generate Sample SQL Query</button><span>Inserts a commented example that explains the @sn parameter, how results are displayed, drill-down and things to take note of. It follows the "check file exists in path" setting below; save configuration to keep it.</span></div>
            <label className="flow-query-label">SQL Query<textarea spellCheck={false} aria-label={`SQL Query ${index+1}`} rows={14} value={check.query} disabled={busy} onChange={event=>updateFlowChecks(flowChecks.map((item,i)=>i===index?{...item,query:event.target.value}:item))}/></label>
            <div className="flow-query-actions"><FlowQueryRun label={`Run Query for flow check ${index+1}`} name={check.name} query={check.query} connection={sqlConnections.find(connection=>connection.id===check.connectionId)} checkFileExists={check.checkFileExists} disabled={busy}/><span>Run Query and Save configuration reject direct writes to physical tables. Table variables and temporary tables are allowed. Dynamic SQL and stored procedures are not inspected.</span></div>
            <label className="flow-file-toggle"><input type="checkbox" checked={check.checkFileExists} disabled={busy} onChange={event=>updateFlowChecks(flowChecks.map((item,i)=>i===index?{...item,checkFileExists:event.target.checked}:item))}/>check file exists in path</label>
            {check.checkFileExists&&<label className="flow-query-label">Network path<input aria-label={`File network path ${index+1}`} maxLength={200} value={check.filePath} disabled={busy} placeholder="\\server\share" onChange={event=>updateFlowChecks(flowChecks.map((item,i)=>i===index?{...item,filePath:event.target.value}:item))}/></label>}
            {check.checkFileExists&&<label className="flow-file-toggle"><input type="checkbox" aria-label={`Use file-based impersonation ${index+1}`} checked={Boolean(check.impersonationId)} disabled={busy} onChange={event=>updateFlowChecks(flowChecks.map((item,i)=>i===index?{...item,impersonationId:event.target.checked?(fileImpersonations[0]?.id||'__select__'):''}:item))}/>use file-based impersonation to access the path</label>}
            {check.checkFileExists&&!check.impersonationId&&<p className="flow-impersonation-hint">The network path is accessed with the API service account.</p>}
            {check.checkFileExists&&check.impersonationId&&<label className="flow-query-label">File-based impersonation<select aria-label={`File-based impersonation ${index+1}`} value={check.impersonationId} disabled={busy} onChange={event=>updateFlowChecks(flowChecks.map((item,i)=>i===index?{...item,impersonationId:event.target.value}:item))}><option value="__select__">Select a file-based impersonation</option>{fileImpersonations.map(account=><option key={account.id} value={account.id}>{account.name}</option>)}</select></label>}
            {check.checkFileExists&&check.impersonationId&&fileImpersonations.length===0&&<p className="flow-impersonation-hint">No file-based impersonations configured. Add one under Signals and connections → Connections first.</p>}
          </div>)}
          </div>
          </div>
          </section>)}
          </div>
        </section>
        <section className="admin-section" hidden={section!=='paths'}>
          {heading('Network file paths','Folders shown on the Folders page. The file count turns red above the limit.',<button className="add-button" disabled={busy} onClick={addPath}>+ Add path</button>)}
          <div className="path-table panel">
            <div className="path-head"><span>Display name</span><span>Network path</span><span>Show on Folders page</span><span>Signal type</span><span>File limit</span><span></span></div>
            {paths.map((p,i)=><div className="path-row" key={i}><input aria-label={`Display name ${i+1}`} maxLength={200} value={p.name} disabled={busy} placeholder="Enter display name" onChange={e=>updatePaths(paths.map((x,j)=>j===i?{...x,name:e.target.value}:x))}/><input aria-label={`Network path ${i+1}`} maxLength={200} value={p.value} disabled={busy} placeholder="\\\\server\\share" onChange={e=>updatePaths(paths.map((x,j)=>j===i?{...x,value:e.target.value}:x))}/><input type="checkbox" aria-label={`Monitoring ${i+1}`} checked={p.monitoring} disabled={busy} onChange={e=>updatePaths(paths.map((x,j)=>j===i?{...x,monitoring:e.target.checked}:x))}/><input aria-label={`SignalType ${i+1}`} maxLength={200} value={p.signalType} disabled={busy} placeholder="SFCCOM" onChange={e=>updatePaths(paths.map((x,j)=>j===i?{...x,signalType:e.target.value}:x))}/><input type="number" min="0" max={Number.MAX_SAFE_INTEGER} step="1" aria-label={`Threshold ${i+1}`} value={p.threshold} disabled={busy} onChange={e=>updatePaths(paths.map((x,j)=>j===i?{...x,threshold:e.target.value}:x))}/><button aria-label={`Remove path ${i+1}`} disabled={busy} onClick={()=>updatePaths(paths.filter((_,j)=>j!==i))}>×</button></div>)}
            {!loading&&paths.length===0&&<p className="empty-note">No network paths configured.</p>}
          </div>
        </section>
        <section className="admin-section" hidden={section!=='access'}>
          {heading('Who can open Admin','Only the Windows accounts listed here see the Admin button.')}
          <div className="panel portal-panel"><div className="portal-admin-summary">
              <span className={`portal-access-badge ${portalAdmins.length?'restricted':'open'}`}>{portalAdmins.length?'Restricted':'Open access'}</span>
              <p>{portalAdmins.length?`${portalAdmins.length} Active Directory user${portalAdmins.length===1?'':'s'} may open Administration.`:'No allowlist configured. Every authenticated or network-accessible user may open Administration.'}</p>
            </div>
            {adUser&&<div className="portal-current-user"><span>Detected account</span><strong>{adUser}</strong></div>}
            <div className="portal-admin-form">
              <label>Active Directory account<input aria-label="Active Directory account" value={portalAdminDraft} disabled={busy} maxLength={200} onChange={event=>setPortalAdminDraft(event.target.value)} onKeyDown={event=>{if(event.key==='Enter'){event.preventDefault();addPortalAdmin()}}} placeholder="DOMAIN\Username"/></label>
              <button type="button" className="add-button" disabled={busy||!portalAdminDraft.trim()} onClick={addPortalAdmin}>+ Add user</button>
            </div>
            {portalAdmins.length>0?<div className="portal-admin-table" role="table" aria-label="Allowed Portal Admin users">
              <div className="portal-admin-table-head" role="row"><span role="columnheader">AD account</span><span role="columnheader">Action</span></div>
              {portalAdmins.map((user,index)=><div className="portal-admin-row" role="row" key={user.toLowerCase()}><strong role="cell">{user}</strong><button type="button" className="text-button portal-remove-button" disabled={busy} aria-label={`Remove ${user}`} onClick={()=>{setPortalAdmins(portalAdmins.filter((_,itemIndex)=>itemIndex!==index));setSaved(false);setSaveMessage('')}}>Remove</button></div>)}
            </div>:<div className="portal-admin-empty">No users are maintained.</div>}
            <p className="portal-admin-hint">Use <strong>DOMAIN\Username</strong> for a precise domain match. Saving updates the server configuration and access check immediately.</p></div>
        </section>
        <section className="admin-section" hidden={section!=='update'}>
          {heading('Application update','Install a release, roll back or restart. These act at once and disconnect everyone, TVs included, for a few seconds.')}
          <div className="panel"><AppUpdate/></div>
        </section>
        <section className="admin-section" hidden={section!=='files'}>
          {heading('Files','Open and edit server files. Each file saves on its own, straight to the server. Tick Keep on update so a new release does not replace a file.')}
          <div className="panel">{filesOpened&&<FileBrowser onChange={setFileChanged}/>}</div>
        </section>
        <section className="admin-section" hidden={section!=='transfer'}>
          {heading('Export and import','Copy the configuration to a file, or load one from another machine.')}
          <div className="panel transfer-row"><div><h3>Export for this machine</h3><p>Includes encrypted passwords. Only the same Windows account on this server can read them.</p></div><button className="cancel-button" disabled={busy} onClick={()=>exportSettings(false)}>{transferState==='exporting'?'Exporting...':'Export settings'}</button></div>
          <div className="panel transfer-row"><div><h3>Export for another machine</h3><p>Leaves out all passwords. You enter them again after importing.</p></div><button className="cancel-button" disabled={busy} onClick={()=>exportSettings(true)}>Export without passwords</button></div>
          <div className="panel transfer-row"><div><h3>Import settings</h3><p>Replaces the settings on screen. Connections and Admin accounts on this machine are kept. Nothing is live until you save.</p></div><button className="cancel-button" disabled={busy} onClick={()=>document.getElementById('admin-import-settings').click()}>{transferState==='importing'?'Importing...':'Import settings'}</button><input id="admin-import-settings" type="file" accept=".json,application/json" aria-label="Import settings file" hidden disabled={busy} onChange={importSettings}/></div>
        </section>
        <section className="admin-section" hidden={section!=='history'}>
          {section==='history'&&<ConfigurationHistory/>}
        </section>
        <section className="admin-section" hidden={section!=='connected'}>
          {section==='connected'&&<ConnectedUsers/>}
        </section>
        <section className="admin-section" hidden={section!=='cache'}>
          {section==='cache'&&<CacheUsage/>}
        </section>
      </div>
    </div>
    {changes.length>0&&<div className="save-bar" role="region" aria-label="Unsaved changes"><div><strong>{changes.length} unsaved {changes.length===1?'change':'changes'}</strong><span>{changes.slice(-3).join('. ')}{changes.length>3?` and ${changes.length-3} more`:''}</span>{saveMessage&&<span className="save-error" role="alert">{saveMessage}</span>}</div>
      <button className="cancel-button" disabled={busy} onClick={loadConfiguration}>Discard</button><button className="save-button" disabled={busy} onClick={saveConfiguration}>{saveState==='saving'?'Saving...':'Save configuration'}</button></div>}
  </div>;
}

// Asked when someone leaves Administration with unsaved changes.
function LeaveAdmin({changes,busy,onStay,onDiscard,onSave}) {
  return <dialog className="content-dialog leave-dialog" ref={element=>{if(element&&!element.open)element.showModal()}} onCancel={event=>{event.preventDefault();onStay()}} aria-labelledby="leave-heading">
    <h2 id="leave-heading">{changes.configuration?'Save your changes first?':'Leave without saving the file?'}</h2>
    <p>{changes.list.join('. ')}.</p>
    <div className="monitoring-actions"><button className="cancel-button" disabled={busy} onClick={onStay}>Keep editing</button><button className="cancel-button danger" disabled={busy} onClick={onDiscard}>Discard</button>
      {changes.configuration&&changes.list.length>0&&<button className="save-button" disabled={busy} onClick={onSave}>{busy?'Saving...':'Save configuration'}</button>}</div>
  </dialog>;
}

function App(){
 const [route,setRoute]=useState(getRoute());
 const [access,setAccess]=useState(null);
 const [accessError,setAccessError]=useState('');
 const [presenceError,setPresenceError]=useState('');
 useEffect(()=>{
   const controller=new AbortController();
   const load=async()=>{
     try{
       const response=await fetch('/api/access',{cache:'no-store',signal:controller.signal});
       if(!response.headers.get('content-type')?.includes('application/json'))throw new Error('Access API unavailable. Restart the API and development server.');
       const result=await response.json();
       if(!response.ok||typeof result.canAdmin!=='boolean')throw new Error(result.message||'Unable to check Admin access.');
       if(!controller.signal.aborted)setAccess(result);
     }catch(error){if(!controller.signal.aborted)setAccessError(error.message)}
   };
   load();
   return()=>controller.abort();
 },[]);
 useEffect(()=>{
   if(!access)return;
   const controller=new AbortController();
   let busy=false;
   const send=async()=>{
     if(busy)return;
     busy=true;
     try{
       const response=await fetch('/api/presence',{method:'POST',cache:'no-store',signal:controller.signal});
       if(response.status!==204)throw new Error('Unable to report this browser as connected.');
       if(!controller.signal.aborted)setPresenceError('');
     }catch(error){if(!controller.signal.aborted)setPresenceError(`Connected user tracking unavailable: ${error.message}`)}
     finally{busy=false}
   };
   const onVisible=()=>{if(document.visibilityState==='visible')send()};
   send();
   const timer=setInterval(send,30000);
   document.addEventListener('visibilitychange',onVisible);
   window.addEventListener('online',send);
   return()=>{controller.abort();clearInterval(timer);document.removeEventListener('visibilitychange',onVisible);window.removeEventListener('online',send)};
 },[access]);
 useEffect(()=>watchTheme(),[]);
 const adminApi=useRef(null);
 const adminChanges=useRef({list:[],configuration:false});
 const current=useRef(route);
 const [leaving,setLeaving]=useState(null);
 const [savingFirst,setSavingFirst]=useState(false);
 const show=next=>{current.current=next;setRoute(next)};
 useEffect(()=>{
   const h=()=>{
     const next=getRoute();
     if(current.current==='admin'&&next!=='admin'&&adminChanges.current.list.length){
       // Stay on Administration until the unsaved changes are dealt with.
       window.history.replaceState(null,'','#/admin');
       setLeaving({next,changes:adminChanges.current});
     }else show(next);
   };
   window.addEventListener('hashchange',h);
   return()=>window.removeEventListener('hashchange',h);
 },[]);
 const leave=()=>{
   const {next}=leaving;
   adminChanges.current={list:[],configuration:false};
   setLeaving(null);
   window.location.hash=`#/${next==='home'?'monitoring':next}`;
 };
 const saveAndLeave=async()=>{
   setSavingFirst(true);
   const done=await adminApi.current?.save();
   setSavingFirst(false);
   if(done)leave();else setLeaving(null);
 };
 if(accessError)return <p className="connection-result error" role="alert">{accessError}</p>;
 if(!access)return <p role="status">Checking access...</p>;
 if(route==='admin'&&!access.canAdmin)return <p className="connection-result error" role="alert">You are not authorized to access the administration page.</p>;
 const page=['flow-checking','folder-monitoring','settings','admin'].includes(route)?route:'monitoring';
 return <>{presenceError&&<p className="connection-result error" role="alert">{presenceError}</p>}<Landing canAdmin={access.canAdmin} adUser={access.adUser||''} page={page} adminApi={adminApi} onAdminChanges={changes=>{adminChanges.current=changes}}/>
   {leaving&&<LeaveAdmin changes={leaving.changes} busy={savingFirst} onStay={()=>setLeaving(null)} onDiscard={leave} onSave={saveAndLeave}/>}</>;
}

createRoot(document.getElementById('root')).render(<App />);
