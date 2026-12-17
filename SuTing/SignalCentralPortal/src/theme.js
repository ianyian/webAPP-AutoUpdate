// Site-wide colour theme. Stored per browser, so each wall screen or PC keeps its own choice.
export const THEME_KEY = 'signal-central-theme';
export const themes = [
  ['light', 'Light', 'Dark navigation, light workspace.'],
  ['dark', 'Dark', 'Easier on the eyes in dim rooms and on wall screens.'],
  ['system', 'Follow Windows', 'Switches with the light or dark setting of this computer.']
];

export function readTheme() {
  try {
    const value = localStorage.getItem(THEME_KEY);
    return themes.some(([id]) => id === value) ? value : 'light';
  } catch { return 'light'; }
}

const systemDark = () => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;

export function applyTheme(choice = readTheme()) {
  document.documentElement.dataset.theme = choice === 'dark' || (choice === 'system' && systemDark()) ? 'dark' : 'light';
}

export function saveTheme(choice) {
  try { localStorage.setItem(THEME_KEY, choice); } catch { /* storage unavailable: theme still applies to this visit */ }
  applyTheme(choice);
}

// Follow changes from Windows (for "system") and from other tabs.
export function watchTheme() {
  const media = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : null;
  const update = () => applyTheme();
  const onStorage = event => { if (event.key === THEME_KEY) update(); };
  media?.addEventListener?.('change', update);
  window.addEventListener('storage', onStorage);
  update();
  return () => { media?.removeEventListener?.('change', update); window.removeEventListener('storage', onStorage); };
}
