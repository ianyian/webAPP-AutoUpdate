import React, { useState } from 'react';
import { readTheme, saveTheme, themes } from './theme.js';

export default function Settings() {
  const [theme, setTheme] = useState(readTheme);
  const choose = value => { setTheme(value); saveTheme(value); };
  return <div className="settings-page">
    <div className="page-heading"><div><p className="eyebrow">WORKSPACE / SETTINGS</p><h1>Settings</h1></div></div>
    <section className="panel" aria-labelledby="appearance-heading">
      <div className="panel-heading"><div><h2 id="appearance-heading">Appearance</h2><p>Theme for every page of Signal Central</p></div></div>
      <fieldset className="theme-options">
        <legend className="visually-hidden">Theme</legend>
        {themes.map(([id, label, hint]) => <label className="theme-option" key={id}>
          <input type="radio" name="theme" value={id} checked={theme === id} onChange={() => choose(id)}/>
          <span className={`theme-swatch theme-swatch-${id}`} aria-hidden="true"/>
          <strong>{label}</strong><small>{hint}</small>
        </label>)}
      </fieldset>
      <p className="settings-note">Saved in this browser only, so each wall screen or PC can use its own theme.</p>
    </section>
  </div>;
}
