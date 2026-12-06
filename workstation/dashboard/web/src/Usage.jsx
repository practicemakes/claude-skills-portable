// The two bars /usage shows: the 5-hour session window and the 7-day week.
// A plan with no 5-hour limit (Ultra) reports no session window, and a 5h plan
// between windows reports none either; neither leaves anything to show, so the
// bar only draws for a reading. The week then stands alone.
// Saved from the statusline input by hooks/statusline-tap.sh, so they are as
// fresh as the last session that rendered; older than STALE_MS says so.
const STALE_MS = 15 * 60 * 1000;
// How close to its reset a window starts asking for what is left of it.
const PRESSING_MS = { session: 30 * 60 * 1000, week: 24 * 3600 * 1000 };
const SPAN_MS = { session: 5 * 3600 * 1000, week: 7 * 24 * 3600 * 1000 };

function until(sec, now) {
  const m = Math.max(0, Math.round((sec * 1000 - now) / 60000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  return new Date(sec * 1000).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
}

function Bar({ label, w, now, solo = false }) {
  // A window past its reset is empty until a session reports the new one.
  const live = w && w.resets_at * 1000 > now;
  const pct = live ? Math.round(w.used_percentage) : 0;
  // How far through the window the clock is, so use reads against pace:
  // 50%/75% is behind it, 44%/10% is spending ahead and runs out early.
  const elapsed = live ? Math.round(Math.min(100, Math.max(0, 100 - ((w.resets_at * 1000 - now) / SPAN_MS[label]) * 100))) : 0;
  const ahead = pct - elapsed;
  const band = pct >= 90 || ahead > 15 ? 'red' : ahead > 0 ? 'yellow' : 'green';
  // A phone shows a bar only when it asks something of you: near the cap, or
  // a window about to close on whatever is left of it.
  const pressing = live && (pct >= 70 || band === 'red' || w.resets_at * 1000 - now < PRESSING_MS[label]);
  return (
    <span className={`usage${pressing ? ' pressing' : ''}${solo ? ' solo' : ''}`} title={live ? `${pct}% used, ${elapsed}% of the window gone · resets ${new Date(w.resets_at * 1000).toLocaleString()}`
      : w ? 'reset; no session has reported since' : 'Claude Code omits a window it has no live reading for'}>
      <span className="usage-label">{label}</span>
      <span className="usage-track"><span className={`usage-fill ${band}`} style={{ width: `${Math.min(100, pct)}%` }} />
        {live && <span className="usage-now" style={{ left: `${elapsed}%` }} />}</span>
      <span className="usage-pct">{!w ? '—' : live ? `${pct}%/${elapsed}%` : `${pct}%`}</span>
      <span className="usage-reset">{live ? `resets ${until(w.resets_at, now)}` : w ? 'reset' : 'not reported'}</span>
    </span>
  );
}

export default function Usage({ usage, now }) {
  if (!usage) return <span className="usage hint" title="hooks/statusline-tap.sh saves it on the next statusline render">usage: waiting for a session</span>;
  const stale = now - usage.at * 1000 > STALE_MS;
  return (
    <span className={`usage-bars${stale ? ' stale' : ''}`} title={stale ? 'no session has rendered recently; numbers may be behind' : undefined}>
      {usage.five_hour && <Bar label="session" w={usage.five_hour} now={now} />}
      <Bar label="week" w={usage.seven_day} now={now} solo={!usage.five_hour} />
      {stale && <span className="usage-reset">as of {Math.round((now - usage.at * 1000) / 60000)}m ago</span>}
    </span>
  );
}
