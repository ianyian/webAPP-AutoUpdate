import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { PageBar } from './pager.jsx';
import { bestFit, groups, headline, isProblem, metrics, plural, silence, typeLabel, verdict } from './signal-view.js';

const iconPaths = {
  Failed: 'M18 6 6 18M6 6l12 12',
  Overdue: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  Unknown: 'M8.5 9a3.5 3.5 0 1 1 5 3.2c-1 .5-1.500 1.200-1.500 2.300M12 18.500h.01',
  OK: 'M20 6 9 17l-5-5',
  'Not loaded': 'M5 12h.01M12 12h.01M19 12h.01',
  'All signals': 'M4 4h16v16H4z',
  refresh: 'M20 5v5h-5M4 19v-5h5M18.500 10A7 7 0 0 0 6 7M5.500 14A7 7 0 0 0 18 17',
  previous: 'M15 6l-6 6 6 6', next: 'M9 6l6 6-6 6', pause: 'M9 6v12M15 6v12', play: 'M8 5l11 7-11 7z',
  tv: 'M3 5h18v12H3zM8 21h8'
};
export const BoardIcon = ({ name }) => <svg className="board-icon" viewBox="0 0 24 24" aria-hidden="true"><path d={iconPaths[name]}/></svg>;
export const statusClass = status => `status-${status.toLowerCase().replace(' ', '-')}`;
export const StatusDot = ({ status }) => <span className={`status-lamp ${statusClass(status)}`} aria-hidden="true"><BoardIcon name={status}/></span>;

const openLabel = signal => `Open ${signal.code} ${signal.type === 'sql' ? 'SQL query results' : 'files'}`;
const checkedText = (signal, result) => result?.checkedAt
  ? `Checked ${new Date(result.checkedAt).toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' })}${signal.autoRefresh > 0 ? `, every ${signal.autoRefresh} min` : ''}`
  : 'Not checked yet';
const source = signal => signal.type === 'sql' ? [signal.server, signal.database].filter(Boolean).join(' / ')
  : ['sftp', 'ftp'].includes(signal.type) ? `${signal.type.toUpperCase()}: ${signal.server}` : '';
// One tooltip for the whole tile: titles on inner elements would hide the description.
const tooltip = (signal, result, ...details) => [
  signal.description ? `${signal.code}: ${signal.description}` : signal.code, ...details,
  result?.checkedAt && `Checked ${new Date(result.checkedAt).toLocaleString()}`
].filter(Boolean).join('\n');

function RefreshButton({ signal, view }) {
  const refreshing = view.refreshing(signal);
  const kind = ['sql', 'sftp', 'ftp'].includes(signal.type) ? signal.type.toUpperCase() : 'file';
  return <>
    <span className="visually-hidden" role="status">{refreshing ? `Refreshing ${signal.code} ${kind} signal` : ''}</span>
    <button className="tile-refresh" title="Refresh now" aria-label={`Refresh ${signal.code}${signal.type === 'sql' ? ' SQL signal' : ''}`} disabled={refreshing} onClick={() => view.refresh(signal)}><BoardIcon name="refresh"/></button>
  </>;
}

// One signal. Healthy tiles stay quiet (white with a green bar); a problem colours the whole tile.
function Tile({ signal, view, showSource, showGroup }) {
  const result = view.result(signal), status = view.status(signal), problem = isProblem(status);
  const reasons = view.reasons(signal);
  const age = problem ? silence(signal, result, reasons[0], view.now) : null;
  const { rows, note } = problem || !result ? { rows:[], note:"" } : metrics(signal, result, view.hours, view.now);
  const context = [showGroup && signal.group, showSource && source(signal)].filter(Boolean).join('. ');
  return <article className={`monitoring-tile ${statusClass(status)}${problem ? ' solid' : ''}${view.isNew(signal) ? ' is-new' : ''}${view.refreshing(signal) ? ' refreshing' : ''}`}>
    <button className="signal-tile-main" title={tooltip(signal, result, problem && reasons.join(' '), note)} onClick={() => view.open(signal)} aria-label={`${openLabel(signal)}, ${view.isNew(signal) ? 'new, ' : ''}${status}`}>
      <span className={`tile-lamp ${statusClass(status)}`}><span className="tile-type">{typeLabel(signal)}</span></span>
      <span className="tile-body">
        <span className="tile-heading"><strong>{signal.code}</strong>{view.isNew(signal) && <span><em className="new-badge">New</em></span>}</span>
        {context && <span className="tile-connection">{context}</span>}
        <span className="tile-values">
          {problem && reasons.length > 0 && <span className="tile-reason">{headline(reasons[0])}</span>}
          {age && <span className="tile-value"><span>{age.label.replace(/^s/, 'S')}</span><b>{age.count} {age.unit}</b></span>}
          {rows.map(([name, value], index) => <span className="tile-value" key={index}><span>{name}</span><b>{value}</b></span>)}
          {note && <span className="tile-note">{note}</span>}
        </span>
        <span className="tile-footer">{checkedText(signal, result)}</span>
        {view.refreshing(signal) && <span className="tile-refreshing visually-hidden">Refreshing...</span>}
      </span>
    </button>
    <RefreshButton signal={signal} view={view}/>
  </article>;
}

// A failed, overdue or unknown signal, large enough to read across the room.
function ProblemCard({ signal, view, showSource }) {
  const result = view.result(signal), status = view.status(signal), reasons = view.reasons(signal);
  const age = silence(signal, result, reasons[0], view.now);
  return <article className={`monitoring-tile problem-card solid ${statusClass(status)}${view.isNew(signal) ? ' is-new' : ''}${view.refreshing(signal) ? ' refreshing' : ''}`}>
    <button className="signal-tile-main" title={tooltip(signal, result, reasons.join(' '))} onClick={() => view.open(signal)} aria-label={`${openLabel(signal)}, ${view.isNew(signal) ? 'new, ' : ''}${status}`}>
      <span className={`tile-lamp ${statusClass(status)}`}><span className="tile-type">{typeLabel(signal)}</span></span>
      <span className="tile-body">
        <span className="tile-heading"><strong>{signal.code}</strong><span>{view.isNew(signal) && <em className="new-badge">New</em>}{status}</span></span>
        {showSource && source(signal) && <span className="tile-connection">{source(signal)}</span>}
        <span className="problem-facts">
          <span className="tile-reason">{headline(reasons[0]) || status}</span>
          {age && <span className="problem-age">{age.count} {age.unit}<small>{age.label}</small></span>}
        </span>
        <span className="tile-footer">{checkedText(signal, result)}</span>
        {view.refreshing(signal) && <span className="tile-refreshing visually-hidden">Refreshing...</span>}
      </span>
    </button>
    <RefreshButton signal={signal} view={view}/>
  </article>;
}

// New problems first. Then worst status, longest-lasting first; signals without a known age come last.
export function sortProblems(signals, view) {
  const severity = signal => ({ Failed:0, Overdue:1, Unknown:2 })[view.status(signal)];
  const age = signal => silence(signal, view.result(signal), view.reasons(signal)[0], view.now)?.ms ?? -1;
  return signals.filter(signal => isProblem(view.status(signal)))
    .sort((a, b) => view.isNew(b) - view.isNew(a) || severity(a) - severity(b) || age(b) - age(a) || a.code.localeCompare(b.code));
}
const keyOf = signal => `${signal.type || 'file'}:${signal.code}`;
const countProblems = (signals, view) => signals.filter(signal => isProblem(view.status(signal))).length;
const sharedSource = signals => {
  const sources = [...new Set(signals.filter(signal => signal.type === 'sql').map(source))];
  return sources.length === 1 ? sources[0] : '';
};

function GroupHeading({ group, signals, view }) {
  const problems = countProblems(signals, view), shared = sharedSource(signals);
  return <h2 className="signal-group-heading">{group} <span>{plural(signals.length, 'signal')}{shared && `. SQL source: ${shared}`}</span>
    {problems > 0 && <b>{problems} need{problems === 1 ? 's' : ''} attention</b>}</h2>;
}
// SQL tiles name their server only when the group heading cannot do it for all of them.
const needsSource = (signal, all) => ['sftp', 'ftp'].includes(signal.type) || (signal.type === 'sql' && !sharedSource(all.filter(item => item.group === signal.group)));

// Text sizes are estimates; shrink a little when long names or wrapped lines still overflow.
function shrinkToFit(elements, overflows, steps) {
  elements.forEach(element => { element.style.fontSize = `${element.dataset.size}px`; });
  for (let step = 0; step < steps; step++) {
    const large = elements.filter(overflows);
    if (!large.length) return;
    large.forEach(element => { element.style.fontSize = `${parseFloat(element.style.fontSize) * .96}px`; });
  }
}

/* ---------- Monitoring page ---------- */

const GAP = 12, BAR = 52, HEADING = 46, CARD = 200;

export function MonitorBoard({ signals, all, view, layout, showAllOk, display, pager, held, onHold }) {
  const board = useRef(null);
  const [room, setRoom] = useState({ width:0, height:0, wide:false });
  useLayoutEffect(() => {
    const measure = () => {
      if (!board.current) return;
      const width = board.current.clientWidth;
      const height = Math.floor(window.innerHeight - board.current.getBoundingClientRect().top - window.scrollY - 26);
      setRoom(current => current.width === width && current.height === height ? current : { width, height, wide:window.innerWidth >= 1100 && height >= 360 });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(board.current);
    observer.observe(document.body);
    window.addEventListener('resize', measure);
    return () => { observer.disconnect(); window.removeEventListener('resize', measure); };
  }, []);
  useLayoutEffect(() => {
    if (!room.wide || !board.current) return;
    shrinkToFit([...board.current.querySelectorAll('.problem-grid')], grid => [...grid.querySelectorAll('.tile-body')].some(tile => tile.scrollHeight > tile.closest('.monitoring-tile').clientHeight + 1), 10);
    const grids = [...board.current.querySelectorAll('.signal-tile-grid[data-size]')];
    shrinkToFit(grids, () => board.current.offsetHeight > room.height + 4, 10);
  });
  const compact = layout === 'compact';
  const [across, down] = compact ? [14.5, 3.8] : [17.5, 9.5];
  // A page always fits a wide window: up to the page limit, fewer when the text would become too small.
  const plan = (items, height, grouped) => {
    if (!room.wide) return { size:display.perPage };
    for (let size = Math.min(display.perPage, items.length); size > 3; size--) {
      let text = 17;
      for (let start = 0; start < items.length; start += size) {
        const page = items.slice(start, start + size);
        const sections = grouped ? groups.map(group => page.filter(signal => signal.group === group).length).filter(Boolean) : [page.length];
        text = Math.min(text, bestFit(sections, room.width, height - (size < items.length ? BAR : 0), GAP, across, down, grouped ? HEADING : 0).size);
      }
      if (text >= 12.2) return { size, text, columns:Math.max(1, Math.floor((room.width + GAP) / (across * text + GAP))) };
    }
    return { size:Math.min(display.perPage, 12) };
  };
  const grid = (items, fit) => <div className="signal-tile-grid" data-size={fit.text} style={fit.text ? { fontSize:fit.text, gridTemplateColumns:`repeat(${fit.columns},minmax(0,1fr))` } : undefined}>
    {items.map(signal => <Tile key={keyOf(signal)} signal={signal} view={view} showSource={needsSource(signal, all)}/>)}</div>;
  const bar = (page, name, problem) => <PageBar page={page} name={name} problem={problem} stopped={pager.stopped}>
    <div className="page-bar-buttons">
      <button onClick={() => pager.turn(-1, page.key)} title="Previous page" aria-label={`Previous page: ${name}`}><BoardIcon name="previous"/></button>
      <button onClick={onHold} title={held ? 'Resume pages' : 'Pause pages'} aria-label={`${held ? 'Resume' : 'Pause'} pages: ${name}`}><BoardIcon name={held ? 'play' : 'pause'}/></button>
      <button onClick={() => pager.turn(1, page.key)} title="Next page" aria-label={`Next page: ${name}`}><BoardIcon name="next"/></button>
    </div>
  </PageBar>;
  let content;
  if (!signals.length) content = null;
  else if (layout === 'problems') {
    const problems = sortProblems(signals, view), healthy = signals.filter(signal => !isProblem(view.status(signal)));
    let used = 0, problemPart = null, healthyPart = null;
    if (problems.length) {
      const size = room.wide && room.height < 680 && healthy.length ? 3 : 6;
      const page = pager.page('page-problems', problems, size, display.problemSeconds);
      // Every problem page keeps the same height, so the number of OK pages does not change when it turns.
      const rows = Math.ceil(Math.min(size, problems.length) / 3);
      used = rows * (CARD + 14) + (page.pages > 1 ? BAR : 0);
      problemPart = <>{bar(page, 'Problems', true)}
        <div className="problem-grid page-turn" data-size={17} key={`problems-${page.turn}`} style={room.wide ? { gridTemplateColumns:`repeat(${Math.min(3, problems.length)},minmax(0,1fr))`, gridTemplateRows:`repeat(${rows},${CARD}px)` } : undefined}>
          {page.items.map(signal => <ProblemCard key={keyOf(signal)} signal={signal} view={view} showSource={signal.type !== 'file'}/>)}</div></>;
    } else if (showAllOk) {
      const text = verdict(all.map(view.status));
      const every = all.every(signal => view.status(signal) === 'OK');
      used = 92;
      problemPart = <p className={`all-ok${every ? '' : ' loading'}`}><BoardIcon name={every ? 'OK' : 'Not loaded'}/>{text}</p>;
    }
    if (healthy.length) {
      const fit = plan(healthy, room.height - used - 4, false);
      const page = pager.page('page-ok', healthy, fit.size, display.okSeconds);
      healthyPart = <>{bar(page, 'OK signals')}<div className="page-turn" key={`ok-${page.turn}`}>{grid(page.items, fit)}</div></>;
    }
    content = <>{problemPart}{healthyPart}</>;
  } else {
    const fit = plan(signals, room.height, true);
    const page = pager.page('page-all', signals, fit.size, items => countProblems(items, view) ? display.problemSeconds : display.okSeconds);
    content = <>{bar(page, 'All signals', countProblems(page.items, view) > 0)}
      <div className="page-turn" key={`all-${page.turn}`}>{groups.map(group => {
        const items = page.items.filter(signal => signal.group === group);
        return items.length > 0 && <section className="signal-group" key={group}><GroupHeading group={group} signals={signals.filter(signal => signal.group === group)} view={view}/>{grid(items, fit)}</section>;
      })}</div></>;
  }
  return <div className={`monitor-board layout-${layout}`} ref={board}>{content}</div>;
}

/* ---------- TV mode ---------- */

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => { const timer = setInterval(() => setNow(new Date()), 5000); return () => clearInterval(timer); }, []);
  return <div className="tv-clock">{now.toLocaleTimeString([], { hour:'2-digit', minute:'2-digit' })}<small>{now.toLocaleDateString([], { weekday:'long', day:'numeric', month:'long' })}</small></div>;
}

const tapeSpeed = { slow:.03, normal:.05, fast:.085 };

// One endless line of healthy signals. The start offset comes from the clock, so new data does not restart it.
function Tape({ signals, view, width, speed }) {
  const track = useRef(null);
  const values = signal => {
    const { rows, note } = metrics(signal, view.result(signal), view.hours, view.now);
    return { rows:signal.type === 'sql' ? rows : rows.slice(1), note };
  };
  const items = signals.map(signal => ({ key:keyOf(signal), code:signal.code, status:view.status(signal), ...values(signal) }));
  const content = JSON.stringify(items);
  const [copies, setCopies] = useState(1);
  useLayoutEffect(() => {
    const one = track.current.scrollWidth / (copies * 2);
    const needed = Math.max(1, Math.ceil(width * 1.05 / Math.max(1, one)));
    if (needed !== copies) { setCopies(needed); return; }
    const seconds = one * copies / (width * tapeSpeed[speed]);
    track.current.style.animation = 'none';
    void track.current.offsetWidth;
    track.current.style.animation = `tape-run ${seconds}s linear -${Date.now() / 1000 % seconds}s infinite`;
  }, [content, width, speed, copies]);
  return <div className="tape" ref={track}>{Array.from({ length:copies * 2 }, (_, copy) => items.map(item =>
    <span key={`${copy}-${item.key}`} aria-hidden={copy > 0 || undefined}><StatusDot status={item.status}/><b>{item.code}</b>{item.rows.map(([name, value]) => <React.Fragment key={name}>{name} <em>{value}</em></React.Fragment>)}{item.note && <em>{item.note}</em>}</span>))}</div>;
}

export function TvBoard({ signals, view, display, designs, pager, held, error, loading, onDesign, onHold, onExit }) {
  const body = useRef(null), screen = useRef(null);
  const [room, setRoom] = useState({ width:0, height:0 });
  const [controls, setControls] = useState(true);
  useLayoutEffect(() => {
    const measure = () => {
      const style = getComputedStyle(body.current);
      setRoom({ width:body.current.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight), height:body.current.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(body.current);
    return () => observer.disconnect();
  }, []);
  // The control bar hides when nobody touches the mouse or keyboard.
  useEffect(() => {
    let timer;
    const wake = () => { setControls(true); clearTimeout(timer); timer = setTimeout(() => { if (!screen.current?.querySelector('.tv-controls')?.contains(document.activeElement)) setControls(false); }, 3500); };
    wake();
    const events = ['pointermove', 'pointerdown', 'keydown'];
    events.forEach(name => window.addEventListener(name, wake));
    return () => { clearTimeout(timer); events.forEach(name => window.removeEventListener(name, wake)); };
  }, []);
  useLayoutEffect(() => {
    shrinkToFit([...body.current.querySelectorAll('.tv-grid[data-size]')], grid => [...grid.querySelectorAll('.tile-body')].some(tile =>
      tile.scrollHeight > tile.closest('.monitoring-tile').clientHeight + 1 || tile.scrollWidth > tile.clientWidth + 1), 14);
  });
  const { width:W, height:H } = room;
  const gap = Math.max(6, W * .007), bar = W * .02 + gap, readable = W / 118;
  const statuses = signals.map(view.status);
  const fine = signals.length > 0 && !error && statuses.every(status => status === 'OK');
  const problems = sortProblems(signals, view), healthy = signals.filter(signal => !isProblem(view.status(signal)));
  const manyGroups = new Set(signals.map(signal => signal.group)).size > 1;

  const cells = (items, fit, slots, page, card) => <div key={`${page?.key}-${page?.turn}`} className={`tv-grid page-turn${fit.mini ? ' mini' : ''}`} data-size={Math.min(fit.size, W / 34)}
    style={{ fontSize:Math.min(fit.size, W / 34), gap, gridTemplateColumns:`repeat(${fit.columns},minmax(0,1fr))`, gridTemplateRows:`repeat(${Math.ceil(slots / fit.columns)},minmax(0,1fr))` }}>
    {items.map(signal => card ? <ProblemCard key={keyOf(signal)} signal={signal} view={view} showSource={needsSource(signal, signals)}/> : <Tile key={keyOf(signal)} signal={signal} view={view} showGroup={manyGroups && display.tvDesign !== 'category'}/>)}</div>;
  const problemBlock = (width, height, size) => {
    const page = pager.page('tv-problems', problems, size, display.problemSeconds), slots = Math.min(size, problems.length);
    return <><PageBar page={page} name="Problems" problem stopped={pager.stopped}/>{cells(page.items, bestFit([slots], width, height - (page.pages > 1 ? bar : 0), gap, 25, 10.8), slots, page, true)}</>;
  };
  // All on one page when that is readable, otherwise as many as fit, up to the page limit.
  const okBlock = (width, height, small) => {
    let fit = bestFit([healthy.length], width, height, gap, 19.5, 9.8), size = healthy.length;
    if (fit.size < readable || size > display.perPage) {
      const text = small ? W / 105 : readable, [across, down] = small ? [14.5, 3.7] : [19.5, 9.8];
      size = Math.max(1, Math.min(display.perPage, healthy.length, Math.max(1, Math.floor((width + gap) / (across * text + gap))) * Math.max(1, Math.floor((height - bar + gap) / (down * text + gap)))));
      fit = { ...bestFit([size], width, height - bar, gap, across, down), mini:small };
    }
    const page = pager.page('tv-ok', healthy, size, display.okSeconds);
    return <><PageBar page={page} name="OK signals" stopped={pager.stopped}/>{cells(page.items, fit, size, page)}</>;
  };
  const block = (share, children) => <div className="tv-block" style={{ flex:`${share} 1 0`, gap }}>{children}</div>;

  let content = null;
  if (W > 0 && signals.length) {
    if (display.tvDesign === 'flip') {
      const left = (W - gap) * .34, both = problems.length > 0 && healthy.length > 0;
      content = <div className={`tv-split${both ? '' : ' single'}`} style={{ gap }}>
        {problems.length > 0 && <div className="tv-block" style={{ gap }}>{problemBlock(both ? left : W, H, both ? 5 : 9)}</div>}
        {healthy.length > 0 && <div className="tv-block" style={{ gap }}>{okBlock(both ? W - gap - left : W, H)}</div>}</div>;
    } else if (display.tvDesign === 'ticker') {
      const count = Math.min(4, Math.ceil(healthy.length / 22));
      const line = Math.min(60, Math.max(18, Math.min(W * .0165, window.innerHeight * .036))) * 2.2 + 1;
      content = <>{block(1, problems.length ? problemBlock(W, H - count * line, 6) : <div className={`tv-calm${fine ? '' : ' loading'}`}><BoardIcon name={fine ? 'OK' : 'Not loaded'}/>{verdict(statuses)}</div>)}
        {count > 0 && <div className="tapes" aria-label="Signals running normally">{Array.from({ length:count }, (_, row) => <Tape key={row} signals={healthy.filter((_, index) => index % count === row)} view={view} width={W} speed={display.tickerSpeed}/>)}</div>}</>;
    } else if (display.tvDesign === 'category') {
      const sections = groups.map(group => signals.filter(signal => signal.group === group)).filter(items => items.length);
      const heading = Math.max(24, W * .02), fit = bestFit(sections.map(items => items.length), W, H, gap, 19.5, 9.8, heading + gap);
      if (fit.size >= readable && signals.length <= display.perPage) {
        content = sections.map(items => <React.Fragment key={items[0].group}><GroupHeading group={items[0].group} signals={items} view={view}/>
          <div className="tv-block" style={{ flex:`${Math.ceil(items.length / fit.columns)} 1 0`, gap }}>{cells(items, fit, items.length, { key:items[0].group, turn:0 })}</div></React.Fragment>);
      } else {
        const columns = Math.max(1, Math.floor((W + gap) / (19.5 * readable + gap))), rows = Math.max(1, Math.floor((H - bar + gap) / (9.8 * readable + gap)));
        const size = Math.max(1, Math.min(display.perPage, columns * rows));
        // Every category starts on a page of its own: pad the list with empty places.
        const places = sections.flatMap(items => [...items, ...Array(Math.ceil(items.length / size) * size - items.length).fill(null)]);
        const page = pager.page('tv-all', places, size, items => countProblems(items.filter(Boolean), view) ? display.problemSeconds : display.okSeconds);
        const items = page.items.filter(Boolean), section = signals.filter(signal => signal.group === items[0].group), bad = countProblems(section, view);
        content = <><PageBar page={page} name={`${items[0].group}, ${plural(section.length, 'signal')}${bad ? `, ${bad} need${bad === 1 ? 's' : ''} attention` : ''}`} problem={countProblems(items, view) > 0} stopped={pager.stopped}/>
          {cells(items, bestFit([size], W, H - bar, gap, 19.5, 9.8), size, page)}</>;
      }
    } else {
      const rows = Math.ceil(Math.min(6, problems.length) / 3);
      const share = !problems.length ? 0 : !healthy.length ? 1 : rows > 1 ? .58 : healthy.length > 14 ? .42 : .47;
      content = <>{problems.length > 0 && block(share, problemBlock(W, H * share - gap / 2, 6))}{healthy.length > 0 && block(1 - share, okBlock(W, H * (1 - share) - gap / 2, problems.length > 0))}</>;
    }
  }
  const title = error ? 'Cannot load signals' : signals.length ? verdict(statuses) : loading ? 'Loading signals' : 'No signals configured';
  return <section className="tv" aria-label="TV mode" ref={screen}>
    <header className={fine ? 'fine' : ''}><h1>{title}</h1>
      <div className="tv-counts">{['Failed', 'Overdue', 'Unknown', 'OK'].filter(status => status === 'Failed' || statuses.includes(status)).map(status =>
        <span key={status}><StatusDot status={status}/>{status} <strong>{statuses.filter(item => item === status).length}</strong></span>)}</div>
      <Clock/></header>
    <div className="tv-body" ref={body} style={{ gap }}>{error && <p className="tv-error" role="alert">{error}</p>}{content}</div>
    <div className={`tv-controls${controls ? '' : ' hidden-controls'}`}>
      <select aria-label="TV design" value={display.tvDesign} onChange={event => onDesign(event.target.value)}>{designs.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
      {pager.several() && <><button onClick={() => pager.turn(-1)}>Previous</button><button onClick={onHold}>{held ? 'Resume' : 'Pause'}</button><button onClick={() => pager.turn(1)}>Next</button></>}
      <button onClick={onExit}>Exit TV mode</button>
    </div>
  </section>;
}
