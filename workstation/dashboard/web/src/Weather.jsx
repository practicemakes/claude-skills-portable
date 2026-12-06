import { useEffect, useMemo, useState } from 'react';
import { weatherFor } from './weather.mjs';

const FLAKES = 18;
// The cold is news when it arrives, not all afternoon: it snows for one
// flurry, then settles until the board warms and goes cold again.
const FLURRY_MS = 20000;
const FLURRIES = new Set(['cold']);

// A few emoji drifting down over the board, never in the way: they take no
// clicks and sit faint. The header's toggle hushes the current theme until it
// changes, or replays a settled flurry; reduced motion gets none.
// ?weather=<key> previews any theme.
export function useWeather(rows, now) {
  const force = new URLSearchParams(window.location.search).get('weather');
  const theme = weatherFor(new Date(now), rows, force);
  const [hushed, setHushed] = useState(() => localStorage.getItem('walter.weather.hush'));
  const [settled, setSettled] = useState(null);
  const [run, setRun] = useState(0);
  const key = theme?.key;
  useEffect(() => {
    setSettled(null);
    if (!FLURRIES.has(key)) return undefined;
    const t = setTimeout(() => setSettled(key), FLURRY_MS);
    return () => clearTimeout(t);
  }, [key, run]);
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const on = !!theme && !still && hushed !== theme.key && settled !== theme.key;
  const toggle = () => {
    const next = on ? theme.key : '';
    localStorage.setItem('walter.weather.hush', next);
    setHushed(next);
    if (!on) setRun((r) => r + 1);
  };
  return { theme, on, toggle };
}

export function WeatherToggle({ theme, on, toggle }) {
  if (!theme) return null;
  return (
    <button className={`icon weather-toggle${on ? '' : ' off'}`} onClick={toggle}
      title={`${theme.label} — click to ${on ? 'hush' : 'let it fall'}`}>{theme.emoji[0]}</button>
  );
}

export default function Weather({ theme }) {
  // Placed once per theme, so the 1s clock doesn't reshuffle the sky.
  const flakes = useMemo(() => Array.from({ length: FLAKES }, (_, i) => {
    const dur = 9 + Math.random() * 9;
    return {
      ch: theme.emoji[i % theme.emoji.length],
      style: {
        left: `${Math.random() * 100}%`,
        fontSize: `${14 + Math.random() * 10}px`,
        animationDuration: `${dur}s, ${3 + Math.random() * 3}s`,
        animationDelay: `${-Math.random() * dur}s, ${-Math.random() * 3}s`,
      },
    };
  }), [theme.key]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className={`weather w-${theme.key}${FLURRIES.has(theme.key) ? ' flurry' : ''}`} aria-hidden="true"
      style={FLURRIES.has(theme.key) ? { animationDuration: `${FLURRY_MS}ms` } : undefined}>
      {flakes.map((f, i) => <span key={i} style={f.style}>{f.ch}</span>)}
    </div>
  );
}
