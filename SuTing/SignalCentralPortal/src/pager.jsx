import React, { useEffect, useRef, useState } from 'react';

// The new deadline is set when the page is drawn, so a busy browser cannot turn the same page twice.
const move = (list, step) => { list.page += step; list.start = true; list.until = Infinity; };

// Pages that turn by themselves, for screens nobody can click. Every list has its own page, timer and bar.
// `isPaused` is asked four times a second; while it is true every deadline moves along with the clock,
// so a bar carries on from where it stopped.
// `identify` names an item, so jump() can bring it on screen.
export function usePager(isPaused, identify) {
  const lists = useRef({});
  const shown = useRef({});
  const paused = useRef(isPaused);
  const wanted = useRef(new Set());
  const [stopped, setStopped] = useState(false);
  const [, render] = useState(0);
  paused.current = isPaused;
  // The lists drawn in this render. They replace the previous ones only when something is really drawn: React may
  // run this hook without drawing the lists again, and forgetting them then would stop the pages for good.
  const drawn = {};
  useEffect(() => {
    let last = Date.now();
    const timer = setInterval(() => {
      const now = Date.now(), elapsed = now - last;
      last = now;
      const turning = Object.keys(shown.current).filter(key => shown.current[key] > 1).map(key => lists.current[key]).filter(Boolean);
      const stop = !!paused.current();
      setStopped(stop);
      if (stop) { turning.forEach(list => { list.until += elapsed; }); return; }
      if (wanted.current.size) {
        turning.forEach(list => {
          const index = list.items.findIndex(item => item && wanted.current.has(identify(item)));
          if (index >= 0) move(list, Math.floor(index / list.size) - list.page);
        });
        wanted.current.clear();
        render(value => value + 1);
        return;
      }
      const due = turning.filter(list => now >= list.until);
      if (!due.length) return;
      due.forEach(list => move(list, 1));
      render(value => value + 1);
    }, 250);
    return () => clearInterval(timer);
  }, []);
  // seconds: a number, or a function of the items on the page.
  const page = (key, items, size, seconds) => {
    const list = lists.current[key] ??= { page: 0, turn: 0, until: Infinity, start: true, pages: 1, seconds: 0 };
    const pages = Math.max(1, Math.ceil(items.length / size));
    list.page = (list.page % pages + pages) % pages;
    const visible = items.slice(list.page * size, (list.page + 1) * size);
    if (list.start || (pages > 1 && list.pages <= 1)) {
      list.start = false;
      list.seconds = typeof seconds === 'function' ? seconds(visible) : seconds;
      list.until = Date.now() + list.seconds * 1000;
      list.turn++;
    }
    Object.assign(list, { pages, items, size });
    drawn[key] = pages;
    shown.current = drawn;
    return { key, items: visible, number: list.page + 1, pages, turn: list.turn, seconds: list.seconds };
  };
  const turn = (step, only) => {
    for (const key of Object.keys(shown.current)) if ((!only || key === only) && shown.current[key] > 1 && lists.current[key]) {
      move(lists.current[key], step);
    }
    render(value => value + 1);
  };
  // Waits while the pages are paused, so nothing moves under someone's hand.
  const jump = names => names.forEach(name => wanted.current.add(name));
  const restart = () => { lists.current = {}; render(value => value + 1); };
  return { page, turn, jump, restart, stopped, several: () => Object.values(drawn).some(pages => pages > 1) };
}

export function PageBar({ page, name, stopped, problem, children }) {
  if (page.pages < 2) return null;
  return <div className={`page-bar${problem ? ' problem' : ''}${stopped ? ' stopped' : ''}`}>
    <span className="page-bar-name">{name}, page {page.number} of {page.pages}</span>
    <i key={page.turn} aria-hidden="true" style={{ '--seconds': `${page.seconds}s` }}/>
    {stopped && <em>Paused</em>}
    {children}
  </div>;
}
