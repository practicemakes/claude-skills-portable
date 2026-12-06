import { useEffect, useState } from 'react';
import { getMcp } from './api.js';

// The MCP servers the session loaded, read off its transcript. Fetched once per
// session and again on each open: the set only moves when a server connects.
// Open or shut stays as you left it, from one session to the next.
export function Mcp({ r }) {
  // Shut per session: left open it stuck open on every session, under the shell.
  const [open, setOpen] = useState(false);
  const [mcp, setMcp] = useState(null);
  const [err, setErr] = useState('');
  const load = () => getMcp(r.pane).then((m) => { setMcp(m); setErr(''); }, (e) => setErr(e.message));
  useEffect(() => { setMcp(null); load(); }, [r.sessionId]);
  const toggle = () => {
    if (!open) load();
    setOpen(!open);
  };
  // What needs you: a failed server, or one waiting on a login. Connecting is
  // only news while it lasts.
  const broken = mcp ? [...mcp.failed.map((f) => ({ name: f.name, what: 'failed', detail: f.error, fix: 'fix its config or credentials, then Restart to reconnect' })),
    ...(mcp.needsAuth || []).map((n) => ({ name: n, what: 'needs login', fix: 'run /mcp in the session to authenticate' }))] : [];
  const trouble = mcp ? [...broken.map((b) => `${b.name} ${b.what}`), ...mcp.pending.map((n) => `${n} connecting`)] : [];
  return (
    <div className="mcp">
      <h3 className={`toggle${open ? ' open' : ''}`} onClick={toggle}>
        MCP servers{mcp ? ` (${mcp.servers.length})` : ''}{trouble.length > 0 && <span className={broken.length ? 'mcp-trouble' : ''}>{` — ${trouble.join(', ')}`}</span>}
      </h3>
      {open && (err ? <span className="hint">{err}</span>
        : !mcp ? <span className="hint">reading…</span>
        : <>
          {broken.length > 0 && <ul className="mcp-broken">{broken.map((b) => <li key={b.name}><b>{b.name}</b> {b.what}{b.detail ? `: ${b.detail}` : ''} <span className="n">— {b.fix}</span></li>)}</ul>}
          {mcp.servers.length
            ? <ul>{mcp.servers.map((s) => <li key={s.name}>{s.name} <span className="n">{s.source ? `${s.source} · ` : ''}{s.tools} tools</span></li>)}</ul>
            : <span className="hint">none loaded</span>}
          {/* Configured for this directory but not in the session: switched off,
              never approved, or a server scoped to the other repo. */}
          {mcp.missing?.length > 0 && <div className="hint">not loaded here: {mcp.missing.map((s) => `${s.name} (${s.source})`).join(', ')}</div>}
        </>)}
    </div>
  );
}
