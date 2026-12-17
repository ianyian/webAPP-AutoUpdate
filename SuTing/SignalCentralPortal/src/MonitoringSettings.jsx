import React, { useState } from 'react';
import SqlSignalSettings from './SqlSignalSettings.jsx';
import { monitoringGroups, monitoringDirections, monitoringFormats, monitoringRoles, monitoringFailures, monitoringColours, sqlAuthentications, sftpAuthentications, newFileSignal, validateFileSignals } from '../monitoring-settings.mjs';

export default function MonitoringSettings({signals, onChange, sqlSignals, onSqlSignalsChange, busy, sqlConnections, sftpServers, onConnectionsChange}) {
  const [tab,setTab]=useState('File-based signals');
  const [editing,setEditing]=useState(null);
  const [error,setError]=useState('');
  const [sqlEditing,setSqlEditing]=useState(null);
  const [sftpEditing,setSftpEditing]=useState(null);
  const [connectionError,setConnectionError]=useState('');
  const [connectionTests,setConnectionTests]=useState({});
  const open=(index)=>{setError('');setEditing({index,draft:index===null?newFileSignal():structuredClone(signals[index])})};
  const set=(field,value)=>setEditing(current=>({...current,draft:{...current.draft,[field]:value}}));
  const save=()=>{
    const updated=[...signals];
    if(editing.index===null)updated.push(editing.draft);else updated[editing.index]=editing.draft;
    const validation=validateFileSignals(updated);
    if(validation){setError(validation);return}
    onChange(updated);setEditing(null);
  };
  const remove=()=>{
    if(window.confirm('Delete this file-based signal?')){
      onChange(signals.filter((_,index)=>index!==editing.index));setEditing(null);
    }
  };
  const newId=()=>{
    if(typeof globalThis.crypto.randomUUID==='function')return globalThis.crypto.randomUUID();
    const bytes=globalThis.crypto.getRandomValues(new Uint8Array(16));
    bytes[6]=(bytes[6]&0x0f)|0x40;
    bytes[8]=(bytes[8]&0x3f)|0x80;
    const hex=Array.from(bytes,byte=>byte.toString(16).padStart(2,'0')).join('');
    return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
  };
  const openSql=index=>{
    setConnectionError('');
    setSqlEditing({index,draft:index===null?{id:newId(),name:'',server:'',database:'',authentication:sqlAuthentications[0],username:'',timeout:30,password:'',hasSecret:false}:{...structuredClone(sqlConnections[index]),password:''}});
  };
  const openSftp=index=>{
    setConnectionError('');
    setSftpEditing({index,draft:index===null?{id:newId(),name:'',host:'',port:22,username:'',authentication:sftpAuthentications[0],privateKeyFile:'',password:'',hasSecret:false}:{...structuredClone(sftpServers[index]),password:''}});
  };
  const saveSql=()=>{
    const item=sqlEditing.draft;
    if(!item.name.trim()||!item.server.trim()||!item.database.trim()){setConnectionError('Name, server, and database are required.');return}
    if(!Number.isInteger(Number(item.timeout))||Number(item.timeout)<1||Number(item.timeout)>120){setConnectionError('Timeout must be between 1 and 120 seconds.');return}
    if(item.authentication==='SQL account'&&(!item.username.trim()||(!item.password&&!item.hasSecret))){setConnectionError('SQL account authentication requires a user and password.');return}
    if(sqlConnections.some((connection,index)=>index!==sqlEditing.index&&connection.name.trim().toLowerCase()===item.name.trim().toLowerCase())){setConnectionError('SQL connection names must be unique.');return}
    const next={...item,name:item.name.trim(),server:item.server.trim(),database:item.database.trim(),username:item.username.trim(),timeout:Number(item.timeout)};
    onConnectionsChange({sqlConnections:sqlEditing.index===null?[...sqlConnections,next]:sqlConnections.map((connection,index)=>index===sqlEditing.index?next:connection),sftpServers});
    setSqlEditing(null);setConnectionError('');
  };
  const saveSftp=()=>{
    const item=sftpEditing.draft;
    if(!item.name.trim()||!item.host.trim()||!item.username.trim()){setConnectionError('Name, host, and user are required.');return}
    if(!Number.isInteger(Number(item.port))||Number(item.port)<1||Number(item.port)>65535){setConnectionError('Port must be between 1 and 65535.');return}
    if(item.authentication==='Password'&&!item.password&&!item.hasSecret){setConnectionError('Password authentication requires a password.');return}
    if(item.authentication==='Private key file'&&!item.privateKeyFile.trim()){setConnectionError('Private key authentication requires a key file path.');return}
    if(sftpServers.some((server,index)=>index!==sftpEditing.index&&server.name.trim().toLowerCase()===item.name.trim().toLowerCase())){setConnectionError('SFTP server names must be unique.');return}
    const next={...item,name:item.name.trim(),host:item.host.trim(),username:item.username.trim(),port:Number(item.port),privateKeyFile:item.privateKeyFile.trim()};
    onConnectionsChange({sqlConnections,sftpServers:sftpEditing.index===null?[...sftpServers,next]:sftpServers.map((server,index)=>index===sftpEditing.index?next:server)});
    setSftpEditing(null);setConnectionError('');
  };
  const removeConnection=(type,index)=>{
    const name=type==='sql'?sqlConnections[index].name:sftpServers[index].name;
    if(type==='sql'&&sqlSignals.some(signal=>signal.connectionId===sqlConnections[index].id)){
      setConnectionError(`Cannot delete "${name}": it is used by a SQL Server signal.`);return false;
    }
    if(!window.confirm(`Delete ${type==='sql'?'SQL connection':'SFTP server'} "${name}"?`))return false;
    setConnectionError('');
    onConnectionsChange(type==='sql'?{sqlConnections:sqlConnections.filter((_,i)=>i!==index),sftpServers}:{sqlConnections,sftpServers:sftpServers.filter((_,i)=>i!==index)});
    return true;
  };
  const testConnection=async(type,draft)=>{
    setConnectionTests(current=>({...current,[draft.id]:{state:'testing',message:'Testing...'}}));
    try{
      const response=await fetch(type==='sql'?'/api/admin/test-sql-connection':'/api/admin/test-sftp-server',{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(type==='sql'?{...draft}: {host:draft.host,port:Number(draft.port)})
      });
      const result=await response.json();
      if(!response.ok||result.success!==true)throw new Error(result.message||'Connection test failed.');
      setConnectionTests(current=>({...current,[draft.id]:{state:'success',message:result.message}}));
    }catch(testError){
      setConnectionTests(current=>({...current,[draft.id]:{state:'error',message:testError.message}}));
    }
  };
  const tabs=['File-based signals','SQL Server signals','SFTP signals','Connections','Display'];
  return <div className="monitoring-settings">
    <div className="monitoring-tabs" role="tablist" aria-label="Monitoring settings">
      {tabs.map(name=><button type="button" role="tab" aria-selected={tab===name} key={name} onClick={()=>setTab(name)}>{name}</button>)}
    </div>
    {tab==='File-based signals'?<div className="monitoring-list">
      <div className="monitoring-list-heading"><strong>Template: File-based signal</strong><button className="add-button" disabled={busy} onClick={()=>open(null)}>+ Add file Signal</button></div>
      <div className="monitoring-table"><table><thead><tr>{['','Signal','Description','Group','Dir','Format','File pattern','WIP / Active path','Paths','Frequency','Enabled',''].map((name,index)=><th key={index}>{name}</th>)}</tr></thead>
      <tbody>{signals.map((signal,index)=><tr key={index}><td><span className="monitoring-swatch" style={{background:signal.colour}}/></td><td>{signal.code}</td><td>{signal.description}</td><td>{signal.group}</td><td>{signal.direction}</td><td>{signal.format}</td><td>{signal.pattern}</td><td>{signal.paths.find(path=>path.role==='WIP / Active')?.path||'—'}</td><td>{signal.paths.map((path,i)=><span className="monitoring-role" key={i}>{path.role}</span>)}</td><td>{signal.frequency} min</td><td><input type="checkbox" aria-label={`Enable ${signal.code}`} checked={signal.enabled} disabled={busy} onChange={event=>onChange(signals.map((item,i)=>i===index?{...item,enabled:event.target.checked}:item))}/></td><td><button className="refresh-button" disabled={busy} onClick={()=>open(index)}>Edit</button></td></tr>)}</tbody></table>
      {signals.length===0&&<p>No file-based signals configured.</p>}</div>
    </div>:tab==='SQL Server signals'?<SqlSignalSettings signals={sqlSignals} connections={sqlConnections} onChange={onSqlSignalsChange} busy={busy}/>:tab==='Connections'?<div className="connection-settings">
      {connectionError&&<p className="connection-result error" role="alert">{connectionError}</p>}
      <section className="connection-settings-card">
        <h2>SQL Server connections</h2>
        <div className="connection-settings-table"><table><thead><tr><th>Name</th><th>Type</th><th>Server / DB</th><th>Auth</th><th>Timeout</th><th>Status</th><th></th></tr></thead>
          <tbody>{sqlConnections.map((item,index)=><tr key={item.id}><td>{item.name}</td><td>SQL Server</td><td className="connection-mono">{item.server} / {item.database}</td><td>{item.authentication}</td><td>{item.timeout} s</td><td><span className={`connection-status ${connectionTests[item.id]?.state||'unknown'}`}>{connectionTests[item.id]?.state==='success'?'Connected':connectionTests[item.id]?.state==='error'?'Failed':'Not tested'}</span></td><td><button className="refresh-button" disabled={busy} onClick={()=>openSql(index)}>Edit</button><button className="refresh-button" disabled={busy} onClick={()=>testConnection('sql',item)}>Test</button></td></tr>)}</tbody>
        </table>{sqlConnections.length===0&&<p>No SQL Server connections configured.</p>}</div>
        <button className="refresh-button" disabled={busy} onClick={()=>openSql(null)}>+ Add connection</button>
      </section>
      <section className="connection-settings-card">
        <h2>SFTP servers</h2>
        <div className="connection-settings-table"><table><thead><tr><th>Name</th><th>Host</th><th>Port</th><th>User</th><th>Auth</th><th>Status</th><th></th></tr></thead>
          <tbody>{sftpServers.map((item,index)=><tr key={item.id}><td>{item.name}</td><td className="connection-mono">{item.host}</td><td>{item.port}</td><td className="connection-mono">{item.username}</td><td>{item.authentication}</td><td><span className={`connection-status ${connectionTests[item.id]?.state||'unknown'}`}>{connectionTests[item.id]?.state==='success'?'Reachable':connectionTests[item.id]?.state==='error'?'Failed':'Not tested'}</span></td><td><button className="refresh-button" disabled={busy} onClick={()=>openSftp(index)}>Edit</button><button className="refresh-button" disabled={busy} onClick={()=>testConnection('sftp',item)}>Test</button></td></tr>)}</tbody>
        </table>{sftpServers.length===0&&<p>No SFTP servers configured.</p>}</div>
        <button className="refresh-button" disabled={busy} onClick={()=>openSftp(null)}>+ Add SFTP server</button>
        <p className="monitoring-hint">Credentials are protected with Windows DPAPI under the API service account and are never returned to the page. SFTP tests verify host reachability only; SSH authentication is not verified.</p>
      </section>
    </div>:<p className="monitoring-placeholder">{tab} settings are not available yet.</p>}
    {sqlEditing&&<dialog className="content-dialog monitoring-dialog connection-dialog" ref={element=>{if(element&&!element.open)element.showModal()}} onCancel={()=>setSqlEditing(null)} onClose={()=>setSqlEditing(null)} aria-labelledby="sql-connection-heading">
      <div className="content-dialog-heading"><h2 id="sql-connection-heading">{sqlEditing.index===null?'Add':'Edit'} SQL Server connection</h2><div className="monitoring-actions"><button type="button" className="test-button" onClick={()=>testConnection('sql',sqlEditing.draft)}>Test</button>{sqlEditing.index!==null&&<button type="button" className="delete-button" onClick={()=>{if(removeConnection('sql',sqlEditing.index))setSqlEditing(null)}}>Delete</button>}<button type="button" className="cancel-button" onClick={()=>setSqlEditing(null)}>Cancel</button><button type="button" className="save-button" onClick={saveSql}>Save</button></div></div>
      {connectionError&&<p className="connection-result error" role="alert">{connectionError}</p>}
      <div className="monitoring-grid connection-form">
        <label>Name<input maxLength="200" value={sqlEditing.draft.name} onChange={event=>setSqlEditing(current=>({...current,draft:{...current.draft,name:event.target.value}}))}/></label>
        <label>Server<input maxLength="200" value={sqlEditing.draft.server} onChange={event=>setSqlEditing(current=>({...current,draft:{...current.draft,server:event.target.value}}))}/></label>
        <label>Database<input maxLength="200" value={sqlEditing.draft.database} onChange={event=>setSqlEditing(current=>({...current,draft:{...current.draft,database:event.target.value}}))}/></label>
        <label>Authentication<select value={sqlEditing.draft.authentication} onChange={event=>setSqlEditing(current=>({...current,draft:{...current.draft,authentication:event.target.value}}))}>{sqlAuthentications.map(option=><option key={option}>{option}</option>)}</select></label>
        {sqlEditing.draft.authentication==='SQL account'&&<><label>SQL login user<input maxLength="200" value={sqlEditing.draft.username} onChange={event=>setSqlEditing(current=>({...current,draft:{...current.draft,username:event.target.value}}))}/></label><label>Password<input type="password" maxLength="1000" placeholder={sqlEditing.draft.hasSecret?'Saved in server secret store':''} value={sqlEditing.draft.password} onChange={event=>setSqlEditing(current=>({...current,draft:{...current.draft,password:event.target.value}}))}/></label></>}
        <label>Timeout (s)<input type="number" min="1" max="120" value={sqlEditing.draft.timeout} onChange={event=>setSqlEditing(current=>({...current,draft:{...current.draft,timeout:event.target.value===''?'':Number(event.target.value)}}))}/></label>
      </div>
      <p className="monitoring-hint">Credentials are protected with Windows DPAPI under the API service account and are never returned to the page.</p>
      {connectionTests[sqlEditing.draft.id]&&<p className={`connection-result ${connectionTests[sqlEditing.draft.id].state}`} role="status">{connectionTests[sqlEditing.draft.id].message}</p>}
    </dialog>}
    {sftpEditing&&<dialog className="content-dialog monitoring-dialog connection-dialog" ref={element=>{if(element&&!element.open)element.showModal()}} onCancel={()=>setSftpEditing(null)} onClose={()=>setSftpEditing(null)} aria-labelledby="sftp-connection-heading">
      <div className="content-dialog-heading"><h2 id="sftp-connection-heading">{sftpEditing.index===null?'Add':'Edit'} SFTP server</h2><div className="monitoring-actions"><button type="button" className="test-button" onClick={()=>testConnection('sftp',sftpEditing.draft)}>Test</button>{sftpEditing.index!==null&&<button type="button" className="delete-button" onClick={()=>{setSftpEditing(null);removeConnection('sftp',sftpEditing.index)}}>Delete</button>}<button type="button" className="cancel-button" onClick={()=>setSftpEditing(null)}>Cancel</button><button type="button" className="save-button" onClick={saveSftp}>Save</button></div></div>
      {connectionError&&<p className="connection-result error" role="alert">{connectionError}</p>}
      <div className="monitoring-grid connection-form">
        <label>Name<input maxLength="200" value={sftpEditing.draft.name} onChange={event=>setSftpEditing(current=>({...current,draft:{...current.draft,name:event.target.value}}))}/></label>
        <label>Host<input maxLength="253" value={sftpEditing.draft.host} onChange={event=>setSftpEditing(current=>({...current,draft:{...current.draft,host:event.target.value}}))}/></label>
        <label>Port<input type="number" min="1" max="65535" value={sftpEditing.draft.port} onChange={event=>setSftpEditing(current=>({...current,draft:{...current.draft,port:event.target.value===''?'':Number(event.target.value)}}))}/></label>
        <label>User<input maxLength="200" value={sftpEditing.draft.username} onChange={event=>setSftpEditing(current=>({...current,draft:{...current.draft,username:event.target.value}}))}/></label>
        <label>Authentication<select value={sftpEditing.draft.authentication} onChange={event=>setSftpEditing(current=>({...current,draft:{...current.draft,authentication:event.target.value}}))}>{sftpAuthentications.map(option=><option key={option}>{option}</option>)}</select></label>
        <label>Password / key passphrase<input type="password" maxLength="1000" placeholder={sftpEditing.draft.hasSecret?'Saved in server secret store':''} value={sftpEditing.draft.password} onChange={event=>setSftpEditing(current=>({...current,draft:{...current.draft,password:event.target.value}}))}/></label>
        {sftpEditing.draft.authentication==='Private key file'&&<label>Private key file<input maxLength="500" value={sftpEditing.draft.privateKeyFile} onChange={event=>setSftpEditing(current=>({...current,draft:{...current.draft,privateKeyFile:event.target.value}}))}/></label>}
      </div>
      <p className="monitoring-hint">The private key path must be accessible to the API service account. SFTP tests currently verify host reachability, not authentication or host-key pinning.</p>
      {connectionTests[sftpEditing.draft.id]&&<p className={`connection-result ${connectionTests[sftpEditing.draft.id].state}`} role="status">{connectionTests[sftpEditing.draft.id].message}</p>}
    </dialog>}
    {editing&&<dialog className="content-dialog monitoring-dialog" ref={element=>{if(element&&!element.open)element.showModal()}} onCancel={()=>setEditing(null)} onClose={()=>setEditing(null)} aria-labelledby="file-signal-heading">
      <div className="content-dialog-heading"><h2 id="file-signal-heading">{editing.index===null?'Add':'Edit'} File-based Signal</h2><div className="monitoring-actions">{editing.index!==null&&<button type="button" className="cancel-button" onClick={remove}>Delete</button>}<button type="button" className="cancel-button" onClick={()=>setEditing(null)}>Cancel</button><button type="button" className="save-button" onClick={save}>Save</button></div></div>
      <p className="monitoring-hint">Changes are applied to this configuration. Use Save configuration on the Administration page to persist them.</p>
      {error&&<p className="connection-result error" role="alert">{error}</p>}
      <div className="monitoring-form">
        <h3>General</h3><div className="monitoring-grid">
          {[['code','Signal code'],['description','Description (shown on tile)']].map(([key,label])=><label key={key}>{label}<input maxLength={500} value={editing.draft[key]} onChange={event=>set(key,event.target.value)}/></label>)}
          {[['group','Tile group',monitoringGroups],['direction','Direction',monitoringDirections]].map(([key,label,options])=><label key={key}>{label}<select value={editing.draft[key]} onChange={event=>set(key,event.target.value)}>{options.map(option=><option key={option}>{option}</option>)}</select></label>)}
          <label>Tile order<input type="number" min="0" step="1" value={editing.draft.tileOrder} onChange={event=>set('tileOrder',event.target.value===''?'':Number(event.target.value))}/></label>
        </div><fieldset className="monitoring-colours"><legend>Tile colour</legend>{monitoringColours.map(colour=><label key={colour} title={colour}><input type="radio" name="monitoring-colour" value={colour} checked={editing.draft.colour===colour} onChange={()=>set('colour',colour)}/><span style={{background:colour}}/></label>)}</fieldset>
        <h3>File definition</h3><div className="monitoring-grid">
          <label>File name pattern<input maxLength={500} value={editing.draft.pattern} onChange={event=>set('pattern',event.target.value)}/></label>
          <label>Format<select value={editing.draft.format} onChange={event=>set('format',event.target.value)}>{monitoringFormats.map(option=><option key={option}>{option}</option>)}</select></label>
        </div>
        <h3>Paths — a file moves between these as it is processed</h3>
        {editing.draft.paths.map((path,index)=><div className="monitoring-path" key={index}>
          <label>Role<select aria-label={`Role ${index+1}`} value={path.role} onChange={event=>set('paths',editing.draft.paths.map((item,i)=>i===index?{...item,role:event.target.value}:item))}>{monitoringRoles.map(role=><option key={role}>{role}</option>)}</select></label>
          <label>Path<input aria-label={`Signal path ${index+1}`} maxLength={500} value={path.path} onChange={event=>set('paths',editing.draft.paths.map((item,i)=>i===index?{...item,path:event.target.value}:item))}/></label>
          <label>Sub-folders<select aria-label={`Sub-folders ${index+1}`} value={path.subfolders?'Yes':'No'} onChange={event=>set('paths',editing.draft.paths.map((item,i)=>i===index?{...item,subfolders:event.target.value==='Yes'}:item))}><option>No</option><option>Yes</option></select></label>
          <button type="button" className="refresh-button" aria-label={`Remove signal path ${index+1}`} onClick={()=>set('paths',editing.draft.paths.filter((_,i)=>i!==index))}>×</button>
        </div>)}
        <button type="button" className="refresh-button" onClick={()=>set('paths',[...editing.draft.paths,{role:'WIP / Active',path:'',subfolders:false}])}>+ Add path</button>
        <h3>Monitoring rules</h3><p className="monitoring-hint">Zero disables a timing rule or automatic refresh. Failed status follows the selected failure rule; maximum WIP time applies only when WIP is selected. Expected frequency does not cause a failure; the separate overdue setting controls overdue status. Arrival time is the newest matching file creation time across all configured paths.</p><div className="monitoring-grid">
          {[['autoRefresh','Tile auto-refresh',60],['frequency','Expected frequency',60],['maxWip','Max time in WIP',1440],['overdue','Overdue when nothing within',1440]].map(([key,label,max])=><label key={key}>{label} (minutes)<input type="number" min="0" max={max} step="1" value={editing.draft[key]} onChange={event=>set(key,event.target.value===''?'':Number(event.target.value))}/></label>)}
          <label>Failed when<select value={editing.draft.failedWhen} onChange={event=>set('failedWhen',event.target.value)}>{monitoringFailures.map(option=><option key={option}>{option}</option>)}</select></label>
        </div>
      </div>
    </dialog>}
  </div>;
}
