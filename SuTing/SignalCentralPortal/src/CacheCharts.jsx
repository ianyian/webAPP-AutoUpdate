import React, { useEffect, useState } from 'react';

const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function points(values, width, height) {
  const max = Math.max(1, ...values);
  const series = values.length === 1 ? [values[0], values[0]] : values;
  return series.map((value, index) => `${(index / (series.length - 1) * width).toFixed(1)},${(height - 2 - value / max * (height - 4)).toFixed(1)}`).join(' ');
}

export function Sparkline({ values }) {
  return <svg className="cache-sparkline" viewBox="0 0 90 26" preserveAspectRatio="none" aria-hidden="true"><polyline points={points(values, 90, 26)}/></svg>;
}

function Bars({ title, labels, values }) {
  const max = Math.max(1, ...values);
  return <figure className="cache-chart"><figcaption>{title}<small>API requests grouped across the selected period</small></figcaption>
    <ol className="cache-bars">{values.map((value, index) => <li key={labels[index]} title={`${labels[index]}: ${value} requests`}>
      <span className="cache-bar-value">{value || ''}</span>
      <span className="cache-bar-track"><span className="cache-bar" style={{ height:`${value / max * 100}%` }}/></span>
      <span className="cache-bar-label">{labels[index]}</span>
    </li>)}</ol>
  </figure>;
}

function Timeline({ timeline, days }) {
  const max = Math.max(1, ...timeline.map(point => point.requests));
  const width = 720, height = 180;
  const plotted = timeline.length === 1 ? [timeline[0], timeline[0]] : timeline;
  const line = plotted.map((point, index) => `${index / Math.max(1, plotted.length - 1) * width},${height - point.requests / max * height}`).join(' ');
  const ticks = [...new Set([0, Math.floor((timeline.length - 1) / 2), timeline.length - 1])].filter(index => index >= 0);
  return <figure className="cache-chart cache-timeline"><figcaption>Requests over time<small>{days === 30 ? 'Daily' : 'Hourly'} totals in server local time. Hover over a point for its request count.</small></figcaption>
    <div className="cache-plot">
      <div className="cache-y-axis"><span>{max.toLocaleString()}</span><span>{(max / 2).toLocaleString(undefined, { maximumFractionDigits:1 })}</span><span>0</span></div>
      <svg className="cache-line" viewBox={`-4 -4 ${width + 8} ${height + 8}`} preserveAspectRatio="none" role="img" aria-label="Requests over time">
        {[0, height / 2, height].map(y => <line className="cache-gridline" key={y} x1="0" x2={width} y1={y} y2={y}/>)}
        {timeline.length>0&&<>
          <polygon className="cache-area" points={`0,${height} ${line} ${width},${height}`}/>
          <polyline points={line}/>
          {timeline.map((point, index) => <circle key={point.label} cx={index / Math.max(1, timeline.length - 1) * width} cy={height - point.requests / max * height} r="3">
            <title>{point.label}: {point.requests.toLocaleString()} API requests</title>
          </circle>)}
        </>}
      </svg>
    </div>
    <div className="cache-axis">{ticks.map(index => <span key={index}>{timeline[index].label}</span>)}</div>
  </figure>;
}

export default function CacheRequestDialog({ row, title, days, periodName, refresh, onClose }) {
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ type:row.type, code:row.code, hours:row.hours, days });
    fetch(`/api/admin/cache-usage/detail?${query}`, { cache:'no-store', signal:controller.signal })
      .then(async response => {
        const result = await response.json();
        if (!response.ok || !Array.isArray(result.timeline)) throw new Error(result.message || 'Unable to load the request chart.');
        if (!controller.signal.aborted) { setDetail(result); setError(''); }
      })
      .catch(loadError => { if (!controller.signal.aborted) setError(loadError.message); });
    return () => controller.abort();
  }, [row.type, row.code, row.hours, days, refresh]);
  const values = detail?.timeline.map(point => point.requests) || [];
  const status = row.currentRequests === null ? 'Caching disabled' : !row.cached ? 'No cached result' : row.cached.expired ? 'Expired' : 'Active';
  return <dialog className="content-dialog flow-results-dialog cache-dialog" ref={element => { if (element && !element.open) element.showModal(); }} onCancel={onClose} onClose={onClose} aria-labelledby="cache-chart-heading">
    <div className="content-dialog-heading"><div><span className="cache-eyebrow">Cache analytics</span><h2 id="cache-chart-heading">{row.code}</h2><p>{title} <span aria-hidden="true">|</span> {periodName}</p></div><button type="button" className="refresh-button" onClick={onClose}>Close</button></div>
    <div className="cache-dialog-body">
      <dl className="cache-metrics">
        <div><dt>Current cache API requests</dt><dd>{row.currentRequests === null ? 'Disabled' : row.currentRequests.toLocaleString()}</dd><small>Resets with each cache entry</small></div>
        <div><dt>Total API requests</dt><dd>{detail ? detail.requests.toLocaleString() : '...'}</dd><small>{periodName}</small></div>
        <div><dt>Peak requests / {days === 30 ? 'day' : 'hour'}</dt><dd>{detail ? Math.max(0, ...values).toLocaleString() : '...'}</dd><small>Within the selected period</small></div>
      </dl>
      <section className="cache-session" aria-label="Cache entry details">
        <span className={`cache-status${status === 'Active' ? ' active' : ''}`}>{status}</span>
        <dl><div><dt>Created</dt><dd>{row.cached ? new Date(row.cached.created).toLocaleString() : 'No cache entry'}</dd></div>
          <div><dt>{row.cached?.expired ? 'Expired' : 'Expires'}</dt><dd>{row.cached ? new Date(row.cached.expires).toLocaleString() : 'No cache entry'}</dd></div></dl>
      </section>
      {error && <p className="connection-result error" role="alert">{error}</p>}
      {!detail && !error && <p role="status">Loading chart...</p>}
      {detail && <>
      <Timeline timeline={detail.timeline} days={days}/>
      <div className="cache-bar-charts">
        <Bars title="Usage by hour (server time)" labels={detail.byHour.map((_, hour) => String(hour).padStart(2, '0'))} values={detail.byHour}/>
        <Bars title="Usage by weekday" labels={weekdays} values={detail.byWeekday}/>
      </div>
      {detail.hourlyRequests < detail.requests && <p className="flow-note">{detail.requests - detail.hourlyRequests} requests were counted before hourly history was recorded, so they are missing from hourly figures.</p>}
      </>}
      <p className="cache-dialog-note">Charts show total request history, not just the current cache entry. Updates every 30 seconds while this page is open.</p>
    </div>
  </dialog>;
}
