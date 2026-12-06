import { useEffect, useState } from 'react';

// Clicks cycle light → dark → system; system follows the OS live. index.html applies the
// saved mode before first paint, so a light page never flashes dark on load.
const MODES = ['light', 'dark', 'system'];
const ICON = { light: '☀', dark: '☾', system: '◐' };

export function ThemeToggle() {
  const [mode, setMode] = useState(() => (MODES.includes(localStorage.getItem('walter.theme')) ? localStorage.getItem('walter.theme') : 'system'));
  useEffect(() => {
    const light = window.matchMedia('(prefers-color-scheme: light)');
    const apply = () => { document.documentElement.dataset.theme = mode === 'system' ? (light.matches ? 'light' : 'dark') : mode; };
    apply();
    if (mode !== 'system') return undefined;
    light.addEventListener('change', apply);
    return () => light.removeEventListener('change', apply);
  }, [mode]);
  const next = MODES[(MODES.indexOf(mode) + 1) % MODES.length];
  return (
    <button className="icon theme-toggle" onClick={() => { localStorage.setItem('walter.theme', next); setMode(next); }}
      title={`theme: ${mode} — click for ${next}`}>{ICON[mode]}</button>
  );
}
