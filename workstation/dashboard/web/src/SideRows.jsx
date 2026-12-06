import { useEffect, useState } from 'react';
import Shell from './Shell.jsx';
import { selecting } from './copy.js';
import { ago } from './format.js';
import { closed } from './Meta.jsx';

// A pane an earlier Stop left at a bare shell. Stop closes the pane now, so
// these only drain: a spawn in the same directory fills one, or Close does.
export function SlotRow({ slot, post, setErr }) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!armed) return undefined;
    const id = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(id);
  }, [armed]);
  const close = async () => {
    if (!armed) return setArmed(true);
    setArmed(false); setBusy(true);
    try { await post('retire', { pane: slot.pane }); setErr(''); } catch (e) { setErr(`close failed: ${e.message}`); }
    setBusy(false);
  };
  return (
    <div className="row slot">
      <div className="line">
        <span className="space">{slot.space}</span>
        <span className="what dim" title={`pane ${slot.pane}`}>{(slot.cwd || '').replace(/^.*\/IdeaProjects\//, '')}</span>
        <span className="meta">
          <button className={`danger${armed ? ' armed' : ''}`} onClick={close} disabled={busy} title="close the pane">
            {busy ? 'Closing…' : armed ? 'Confirm close' : 'Close'}
          </button>
        </span>
      </div>
    </div>
  );
}

// A conversation a Stop walked away from. Resume boots `claude --resume` in its
// space, under its old name when that is free, and opens it.
// A parked session handed off and stopped (server.js parkedOff): its handoff
// opens in the doc pane; Continue starts a session on it (/handoffs continue,
// fresh and small), Resume its own transcript whole (exact, but the context
// re-bills cold); × drops it. Either start takes it out of Parked.
/** @param {{ e: NonNullable<import('../../types').State['parkedOff']>[number], now: number, open: boolean, post: (a: string, p: any) => Promise<any>, setErr: (s: string) => void, setMsg: (s: string) => void, onDoc: () => void, onStarted: (pane: string) => void }} props */
export function ParkedOffRow({ e, now, open, post, setErr, setMsg, onDoc, onStarted }) {
  const [busy, setBusy] = useState(/** @type {string | null} */ (null));
  const act = (a) => async (ev) => {
    ev.stopPropagation();
    setBusy(a);
    try {
      const out = await post('parked-off', { session: e.session, act: a });
      if (a !== 'drop') { setMsg(`${a === 'resume' ? 'resumed' : 'continued'} ${out.name} in ${out.space}`); onStarted(out.pane); }
      setErr('');
    } catch (err) { setErr(`${a} failed: ${err.message}`); }
    setBusy(null);
  };
  return (
    <div className={`row parked-off${open ? ' open' : ''}`}>
      <div className="line" data-track="open parked handoff" onClick={() => { if (e.doc) onDoc(); }}>
        <span className="space">{e.space}</span>
        <span className="what" title={`${e.cwd} · ${e.session}${e.doc ? '' : ' · its handoff file is gone; Resume still works'}`}>
          {e.title}<span className="dim"> · handed off{e.doc ? '' : ' (file gone)'}</span></span>
        <span className="meta">
          <span className="dim">{ago(e.at, now)}</span>
          {e.doc && <button onClick={act('continue')} disabled={!!busy} data-track="continue parked"
            title="a new session in its directory, sent /handoffs continue: fresh context, read from the handoff">{busy === 'continue' ? 'Starting…' : 'Continue'}</button>}
          <button onClick={act('resume')} disabled={!!busy} data-track="resume parked"
            title={`claude --resume ${e.session}: the whole conversation back, exact, but its context re-bills cold`}>{busy === 'resume' ? 'Resuming…' : 'Resume'}</button>
          <button className="icon" onClick={act('drop')} disabled={!!busy} data-track="drop parked" title="take it out of Parked; the handoff stays in Plans & handoffs">×</button>
        </span>
      </div>
    </div>
  );
}

export function StoppedRow({ s, now, post, setErr, setMsg, onResumed }) {
  const [busy, setBusy] = useState(false);
  const resume = async () => {
    setBusy(true);
    try {
      const out = await post('resume', { session: s.session });
      setMsg(`resumed ${out.name} in ${out.space}`); setErr('');
      onResumed(out.pane);
    } catch (e) { setErr(`resume failed: ${e.message}`); }
    setBusy(false);
  };
  return (
    <div className="row slot">
      <div className="line">
        <span className="space">{s.space}</span>
        <span className="what" title={`${s.cwd} · ${s.session}`}>{s.title}</span>
        <span className="meta">
          <span className="dim">{ago(s.at, now)}</span>
          <button onClick={resume} disabled={busy} title={`claude --resume ${s.session}, in a new pane in ${s.space}`}>
            {busy ? 'Resuming…' : 'Resume'}
          </button>
        </span>
      </div>
    </div>
  );
}

// A shell whose session has gone. One at a bare prompt closes itself within a
// few minutes (shell.reap); one still running something stays until it exits
// or is closed here. A live session's shell is its row's Shell button.
export function ShellRow({ sh, open, now, onOpen, post, setErr }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return undefined;
    const id = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(id);
  }, [armed]);
  const close = async (e) => {
    e.stopPropagation();
    if (!armed) return setArmed(true);
    setArmed(false);
    try { await post('shell-close', { key: sh.key }); setErr(''); } catch (err) { setErr(`close failed: ${err.message}`); }
  };
  return (
    <div className={`row shell-row${open ? ' open' : ''}`}>
      <div className="line" data-track="open shell" onClick={() => { if (!selecting()) onOpen(); }}>
        <span className="space">{sh.space}</span>
        <span className="what" title={`${sh.cwd} · pane ${sh.pane}`}>
          {sh.name}<span className="dim"> — {sh.running ? `running ${sh.running}` : 'at a prompt, closing soon'}</span>
          <span className="dim"> · {(sh.cwd || '').replace(/^.*\/IdeaProjects\//, '')}</span>
        </span>
        <span className="meta">
          <span title="running for">{ago(sh.started, now)}</span>
          <button className={`danger${armed ? ' armed' : ''}`} onClick={close} title="end the shell and whatever runs in it">
            {armed ? 'Confirm close' : 'Close'}
          </button>
        </span>
      </div>
    </div>
  );
}
