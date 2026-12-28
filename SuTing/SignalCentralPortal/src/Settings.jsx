import React, { useState } from 'react';
import { readTheme, saveTheme, themes } from './theme.js';
import { choices, DISPLAY_MODE_KEY, readDisplay, saveDisplay, tvDesigns } from './display-settings.js';

// Small sketch of each TV design: red = problems, green = OK, navy = ticker.
const sketches = {
  flip: ['3/2fr 1fr 1fr 1fr', ['r tall', ...Array(9).fill('')]],
  problems: ['2/repeat(4,1fr)', ['r wide', 'r wide', '', '', '', '']],
  ticker: ['3/1fr 1fr', ['r', 'r', 'n wide', 'n wide']],
  category: ['3/repeat(5,1fr)', ['', 'r', ...Array(13).fill('')]]
};
const Sketch = ({ id }) => {
  const [template, cells] = sketches[id], [rows, columns] = template.split('/');
  return <span className={`tv-sketch sketch-${id}`} aria-hidden="true" style={{ gridTemplateRows: id === 'ticker' ? '4fr 1fr 1fr' : id === 'problems' ? '3fr 2fr' : `repeat(${rows},1fr)`, gridTemplateColumns: columns }}>
    {cells.map((name, index) => <i key={index} className={name}/>)}</span>;
};

export default function Settings() {
  const [theme, setTheme] = useState(readTheme);
  const [display, setDisplay] = useState(readDisplay);
  const choose = value => { setTheme(value); saveTheme(value); };
  const change = changes => setDisplay(saveDisplay(changes));
  const openTv = () => {
    try { localStorage.setItem(DISPLAY_MODE_KEY, 'on'); } catch { /* storage unavailable: Monitoring opens normally */ }
    document.documentElement.requestFullscreen?.()?.catch?.(() => {});
    window.location.hash = '#/monitoring';
  };
  const seconds = (name, label) => <label>{label}<select value={display[name]} onChange={event => change({ [name]: Number(event.target.value) })}>{choices[name].map(value => <option key={value} value={value}>{value} seconds</option>)}</select></label>;
  return <div className="settings-page">
    <div className="page-heading"><div><h1>Settings</h1><p>Saved in this browser only, so each TV or PC can use its own design and theme.</p></div></div>
    <h2 id="tv-heading">TV design</h2>
    <fieldset className="option-cards" aria-labelledby="tv-heading">
      {tvDesigns.map(([id, label, hint]) => <label key={id}>
        <input type="radio" name="tv-design" value={id} checked={display.tvDesign === id} onChange={() => change({ tvDesign: id })}/>
        <span><Sketch id={id}/><strong>{label}</strong><small>{hint}</small></span>
      </label>)}
    </fieldset>
    <div className="setting-row">
      {seconds('problemSeconds', 'Show each problem page for')}
      {seconds('okSeconds', 'Show each OK page for')}
      <label>Most signals on one page<select value={display.perPage} onChange={event => change({ perPage: Number(event.target.value) })}>{choices.perPage.map(value => <option key={value}>{value}</option>)}</select></label>
      <label>Ticker speed<select value={display.tickerSpeed} onChange={event => change({ tickerSpeed: event.target.value })}>{choices.tickerSpeed.map(value => <option key={value} value={value}>{value[0].toUpperCase() + value.slice(1)}</option>)}</select></label>
      <button className="save-button" onClick={openTv}>Open TV mode</button>
    </div>
    <h2 id="theme-heading">Theme</h2>
    <fieldset className="option-cards" aria-labelledby="theme-heading">
      {themes.map(([id, label, hint]) => <label key={id}>
        <input type="radio" name="theme" value={id} checked={theme === id} onChange={() => choose(id)}/>
        <span><strong>{label}</strong><small>{hint}</small></span>
      </label>)}
    </fieldset>
  </div>;
}
