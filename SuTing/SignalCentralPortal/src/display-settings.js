// How this browser shows signals. Stored per browser, so each TV or PC keeps its own choice.
export const layouts = [['problems', 'Problems first'], ['category', 'By category'], ['compact', 'Compact tiles']];
export const tvDesigns = [
  ['flip', 'Auto-flip pages', 'Problems on the left, OK signals on the right. Each side turns by itself.'],
  ['problems', 'Problems first', 'Large problem cards on top, OK signals below. Both turn page by page.'],
  ['ticker', 'Ticker', 'Problems turn page by page. OK signals run past below, stock-market style.'],
  ['category', 'By category', 'One category at a time when they do not all fit.']
];
export const choices = {
  okSeconds: [5, 10, 15, 30],
  problemSeconds: [10, 20, 30, 60],
  perPage: [15, 20, 30, 50],
  tickerSpeed: ['slow', 'normal', 'fast']
};
const KEY = 'signal-central-display';
export const LAYOUT_KEY = 'signal-central-signals-layout';
export const DISPLAY_MODE_KEY = 'signal-central-display-mode';
const defaults = { tvDesign: 'flip', okSeconds: 10, problemSeconds: 20, perPage: 30, tickerSpeed: 'normal' };

export function readDisplay() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { /* storage unavailable or damaged: use the defaults */ }
  const valid = { ...defaults };
  if (tvDesigns.some(([id]) => id === saved.tvDesign)) valid.tvDesign = saved.tvDesign;
  for (const [name, allowed] of Object.entries(choices)) if (allowed.includes(saved[name])) valid[name] = saved[name];
  return valid;
}
export function saveDisplay(changes) {
  const next = { ...readDisplay(), ...changes };
  try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* storage unavailable: keep the choice for this visit */ }
  return next;
}
export function readLayout() {
  try {
    const value = localStorage.getItem(LAYOUT_KEY);
    return layouts.some(([id]) => id === value) ? value : 'problems';
  } catch { return 'problems'; }
}
