import { Fragment, useCallback, useState } from 'react';
import AsyncButton from './AsyncButton.jsx';
import { getJira } from './api.js';
import { usePoll } from './poll.js';

const POLL_MS = 60000;
const toggled = (set, key) => { const next = new Set(set); next.has(key) ? next.delete(key) : next.add(key); return next; };

// To Do tickets for every project with a `jira` key, grouped by priority. Start
// spawns a session named after the ticket with the project's claim prompt
// (/next KEY, /acme-next KEY); the name doubles as the guard against starting
// the same ticket twice.
// The spaces a ticket can start in: one per space on its Jira project. A
// cached response from before that list existed has only the one.
const startsOf = (t) => t.starts || [{ space: t.space, prompt: t.prompt }];

export default function Jira({ spaces, rows, selected, post, setMsg }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState(false);
  const [closedGroups, setClosedGroups] = useState(() => new Set());
  const [starting, setStarting] = useState(() => new Set());

  const load = useCallback(async (/** @type {boolean} */ refresh = false) => {
    try { setData(await getJira(refresh)); setErr(''); } catch (e) { setErr(e.message); }
  }, []);
  usePoll(load, POLL_MS);

  if (!(spaces || []).some((s) => s.jira)) return null;
  const running = new Map();
  for (const r of rows || []) {
    if (r.ticket) running.set(r.ticket.toUpperCase(), r);
    running.set(r.name.toUpperCase(), r);
  }
  const groups = (data?.groups || [])
    .map((g) => ({ ...g, tickets: g.tickets.filter((t) => !selected.size || startsOf(t).some((s) => selected.has(s.space))) }))
    .filter((g) => g.tickets.length);
  const total = groups.reduce((n, g) => n + g.tickets.length, 0);

  const start = async (t, { space, prompt }) => {
    const sp = spaces.find((s) => s.label === space);
    if (!sp) return setMsg(`no space ${space} on the board`);
    setStarting((s) => toggled(s, t.key));
    setMsg(`starting ${t.key} in ${space} with ${prompt}… (boot takes ~10–30s)`);
    try {
      const out = await post('spawn', { space, cwd: sp.cwds[0], name: t.key.toLowerCase(), prompt });
      setMsg(`started ${out.name} in ${out.pane} with ${prompt}`);
    } catch (e) { setMsg(`${t.key} failed: ${e.message}`); }
    setStarting((s) => toggled(s, t.key));
  };

  return (
    <>
      <h2 className={`toggle${open ? ' open' : ''}`} onClick={() => setOpen((o) => !o)}>
        Jira to do · {data ? total : '…'}
        {open && <AsyncButton className="inline" onClick={(e) => { e.stopPropagation(); return load(true); }} pendingLabel="refreshing…">refresh</AsyncButton>}
        {data?.truncated?.length > 0 && <span className="hint"> (first 100 of {data.truncated.join(', ')})</span>}
      </h2>
      {open && err && <div className="empty" style={{ color: 'var(--red)' }}>{err}</div>}
      {open && data && !data.configured && (
        <div className="empty">Jira not configured: put JIRA_SITE, JIRA_EMAIL and JIRA_API_TOKEN in {data.envFile} (chmod 600)</div>
      )}
      {open && data?.configured && !total && <div className="empty">nothing to do</div>}
      {open && groups.map((g) => {
        const gOpen = !closedGroups.has(g.priority);
        return (
          <Fragment key={g.priority}>
            <h3 className={`toggle${gOpen ? ' open' : ''}`} onClick={() => setClosedGroups((s) => toggled(s, g.priority))}>
              {g.priority} · {g.tickets.length}
            </h3>
            {gOpen && g.tickets.map((t) => {
              const r = running.get(t.key);
              return (
                <div key={t.key} className="ticket-row">
                  <a className="ticket" data-track="ticket link" href={t.url} target="_blank" rel="noreferrer">{t.key}</a>
                  <span className="space">{startsOf(t).map((st) => st.space).join(' · ')}</span>
                  <span className="what" title={t.summary}>{t.summary}</span>
                  <span className="meta">{t.type}</span>
                  {r
                    ? <AsyncButton data-track="go to session" onClick={() => post('focus', { pane: r.pane }).catch((e) => setMsg(`focus failed: ${e.message}`))} title={`${r.name} is on it`}>Go to {r.name}</AsyncButton>
                    : <span className="starts">{startsOf(t).map((st, _, all) => (
                      <button key={st.space} className="primary" disabled={starting.has(t.key) || !st.prompt} onClick={() => start(t, st)}
                        title={st.prompt ? `spawn ${t.key.toLowerCase()} in ${st.space} and send ${st.prompt}` : 'no prompt configured'}>
                        {all.length > 1 ? `Start in ${st.space}` : 'Start'}
                      </button>))}</span>}
                </div>
              );
            })}
          </Fragment>
        );
      })}
    </>
  );
}
