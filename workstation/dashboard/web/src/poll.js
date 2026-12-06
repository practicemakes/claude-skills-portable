import { useEffect } from 'react';

// Runs `fn` now and every `ms` while the page is visible and `on`. A hidden tab
// stops polling and catches up the moment it is shown again; a tick that finds
// the last call still out is skipped, so a slow server isn't sent a queue of
// requests per tab. Each open tab used to poll /api/state every 2s, hidden or not.
export function usePoll(fn, ms, on = true) {
  useEffect(() => {
    if (!on) return undefined;
    let id = null;
    let out = false;
    const tick = () => {
      if (out) return;
      out = true;
      Promise.resolve().then(fn).catch(() => {}).finally(() => { out = false; });
    };
    const start = () => { if (id == null) { tick(); id = setInterval(tick, ms); } };
    const stop = () => { if (id != null) { clearInterval(id); id = null; } };
    const flip = () => (document.hidden ? stop() : start());
    flip();
    document.addEventListener('visibilitychange', flip);
    return () => { stop(); document.removeEventListener('visibilitychange', flip); };
  }, [fn, ms, on]);
}
