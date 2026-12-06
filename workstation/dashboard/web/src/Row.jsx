import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import AsyncButton from './AsyncButton.jsx';
import Conversation from './Conversation.jsx';
import Shell from './Shell.jsx';
import { uploadFile, attachType } from './api.js';
import { sendHint, sends, useNarrow } from './narrow.js';
import { trackEvent } from './track.js';
import { noFill } from './nofill.js';
import Icon from './icons.jsx';
import { selecting } from './copy.js';
import { longPress } from './ContextMenu.jsx';
import { FleetMark } from './Fleets.jsx';
import { finished, groupOf, topicOf } from './format.js';
import { DocBase, ShellRun } from './Markdown.jsx';
import { Pending, Menu, Commands, quickKeys } from './Menu.jsx';
import { scriptsIn } from './commands.js';
import { Mcp } from './Mcp.jsx';
import { peerTag, closed, Meta } from './Meta.jsx';

const KEYS = ['1', '2', '3', '4', 'up', 'down', 'space', 'enter', 'esc'];
const KEY_LABEL = { up: '↑', down: '↓', left: '←', right: '→' };

// The session's name, edited where it shows: the pencil opens it in place and
// the check sends it. The server sends /rename (Claude Code's title, which it
// runs at once, even mid-turn) and gives the Herdr pane the slug. The new name
// stays on screen until the state poll brings it back. Not while blocked: the
// text would land on the question's menu.
export function Name({ r, post, setErr }) {
  const [editing, setEditing] = useState(null);
  const [saved, setSaved] = useState(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false); // Enter and the blur it can cause would both send; Esc's unmount can blur too
  useEffect(() => { if (saved && r.assignment === saved) setSaved(null); }, [saved, r.assignment]);
  const shown = saved || topicOf(r);
  const confirm = async () => {
    if (sending.current) return;
    const name = (editing || '').replace(/\s+/g, ' ').trim();
    if (!name || name === shown) return setEditing(null);
    sending.current = true; setBusy(true);
    try { await post('rename', { pane: r.pane, name }); setSaved(name); setEditing(null); setErr(''); } catch (e) { setErr(`rename failed: ${e.message}`); }
    sending.current = false; setBusy(false);
  };
  // Enter or a click away sends it, as Finder's rename does; Esc drops it.
  if (editing != null) {
    return (
      <span className="name editing">
        <input {...noFill} autoFocus value={editing} maxLength={80} disabled={busy} onChange={(e) => setEditing(e.target.value)} onBlur={confirm}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); confirm(); } else if (e.key === 'Escape') { sending.current = true; setEditing(null); } }} />
        {/* mousedown would blur the input first; keep focus so the click is the one send. */}
        <button className="icon" onMouseDown={(e) => e.preventDefault()} onClick={confirm} disabled={busy} title="rename: Claude Code's title and the Herdr pane's slug; enter or click away sends, esc cancels">✓</button>
      </span>
    );
  }
  return (
    <span className="name">{shown}
      {r.status !== 'blocked' && <button className="icon" onClick={() => { sending.current = false; setEditing(shown); }} title="rename this session">✎</button>}
    </span>
  );
}

// Each drops the conversation and logs a resume id. Clear is the quick one:
// same process, so a dropped MCP connection stays dropped; Restart pays a boot
// for fresh connections, skills and hooks. Stop ends the session and closes
// its pane. Each goes after an Undo wait.
// The server looks at a green PR every minute; past that, an OPEN one wasn't merged.
const MERGE_WAIT_MS = 90 * 1000;

const ENDINGS = [
  { act: 'clear', label: 'Clear', busy: 'Clearing…', title: 'send /clear: fresh context in the same process' },
  { act: 'restart', label: 'Restart', busy: 'Restarting…', title: 'exit and start Claude again in this pane: fresh context, reconnected MCP servers, new skills and hooks' },
  { act: 'stop', label: 'Stop', busy: 'Stopping…', title: 'exit Claude, then close the pane; the resume id goes to retired.jsonl' },
];

// Stop and Merge go on one click, after UNDO_MS: the button counts down as
// Undo, and a click on it takes the act back before anything reaches herdr.
// Their confirm was never used to back out (10-17/18: 45 of 45 stops and 12 of
// 12 merges confirmed), nor was Clear's or Restart's (10-17/23: 12 of 13 and
// 23 of 24), so they wait too. The wait is kept here by pane, not in Detail, which
// remounts per session, so it runs on if you open another one and its Undo is
// back when you return. Each that goes logs "<act> sent" to clicks.jsonl,
// beside the click and any "undo <act>".
export const UNDO_MS = 5000;
// The panes whose reply box took a paste since their last send. The send says
// so, and the server logs none of its text (sends.js): a paste is where a
// secret comes from. By pane, as the draft is, across Detail's remounts.
const pastedInto = new Set();
const deferred = new Map(); // `${pane} ${act}` -> { until, timer }
const listeners = new Set();
const changed = () => listeners.forEach((f) => f());
/** @param {string} pane */
export function useDeferred(pane) {
  const [, tick] = useState(0);
  useEffect(() => { const f = () => tick((t) => t + 1); listeners.add(f); return () => { listeners.delete(f); }; }, []);
  const mine = [...deferred.keys()].some((key) => key.startsWith(`${pane} `));
  useEffect(() => {
    if (!mine) return undefined;
    const id = setInterval(() => tick((t) => t + 1), 250);
    return () => clearInterval(id);
  }, [mine]);
  const key = (act) => `${pane} ${act}`;
  return {
    /** Seconds left on act's wait, or 0 when none is running. @param {string} act */
    left: (act) => { const d = deferred.get(key(act)); return d ? Math.max(1, Math.ceil((d.until - Date.now()) / 1000)) : 0; },
    /** @param {string} act @param {() => any} fn */
    defer: (act, fn) => {
      const timer = setTimeout(() => { deferred.delete(key(act)); changed(); trackEvent(`${act} sent`, 'actions'); fn(); }, UNDO_MS);
      deferred.set(key(act), { until: Date.now() + UNDO_MS, timer }); changed();
    },
    /** @param {string} act */
    undo: (act) => { clearTimeout(deferred.get(key(act))?.timer); deferred.delete(key(act)); changed(); },
  };
}

/** @param {{ on: number, labels: any[] }} props */
const Labels = ({ on, labels }) => (
  <span className="labels">{labels.map((l, i) => <span key={i} className={i === on ? '' : 'off'} aria-hidden={i !== on}>{l}</span>)}</span>
);

// `left`: seconds to go on a Stop's Undo wait.
/** @param {{ e: typeof ENDINGS[number], armed: string | null, busy: string | null, end: (act: string) => () => any, narrow: boolean, warn?: string, left?: number }} props */
const EndButton = ({ e, armed, busy, end, narrow, warn, left = 0 }) => (
  <button className={`danger${armed === e.act || left ? ' armed' : ''}`} onClick={end(e.act)} disabled={busy != null}
    data-track={`${left ? 'undo ' : armed === e.act ? 'confirm ' : ''}${e.act}`} title={`${e.title}; the session stays resumable${warn ? `. ${warn}` : ''}`}>
    {left ? `Undo${e.act === 'stop' ? '' : ` ${e.act}`} · ${left}s`
      : <Labels on={busy === e.act ? 1 : armed === e.act ? 2 : 0} labels={narrow ? [<Icon name={e.act} />, '…', '✓'] : [e.label, e.busy, warn ? 'Confirm: bg running' : 'Confirm']} />}
  </button>
);

// The rarely used actions, in a menu that names each one and says what it
// does, instead of more buttons dropped into the row. Esc or a click outside
// closes it; so does an action, except a first click that only arms. It opens
// upward and is capped to the room above the button, scrolling inside past
// that: taller than the room, the pane it sits in cut its first items off.
/** @param {{ open: boolean, setOpen: (o: boolean | ((o: boolean) => boolean)) => void, narrow: boolean, children: any }} props */
function More({ open, setOpen, narrow, children }) {
  const ref = useRef(null);
  const [room, setRoom] = useState(/** @type {number | undefined} */ (undefined));
  const [left, setLeft] = useState(false);
  const [sheet, setSheet] = useState(/** @type {{ bottom: number, maxHeight: number } | null} */ (null));
  useLayoutEffect(() => {
    if (!open || !ref.current) return;
    // A phone: a fixed sheet over the conversation, from the button bar up, so
    // no scrolling ancestor can clip it.
    if (document.body.classList.contains('phone-view')) {
      const { top: t } = ref.current.getBoundingClientRect();
      setSheet({ bottom: window.innerHeight - t + 6, maxHeight: t - 12 });
      return;
    }
    setSheet(null);
    let top = document.querySelector('header')?.getBoundingClientRect().bottom || 0;
    let edge = 0;
    for (let el = ref.current.parentElement; el; el = el.parentElement) {
      if (/(auto|scroll|hidden)/.test(getComputedStyle(el).overflowY)) {
        top = Math.max(top, el.getBoundingClientRect().top); edge = el.getBoundingClientRect().left; break;
      }
    }
    const box = ref.current.getBoundingClientRect();
    setRoom(Math.max(120, box.top - top - 12));
    // Hung from the button's right edge it runs left; with More wrapped to the
    // start of its line (a tablet's narrower pane) that ran past the pane, which
    // scrolled sideways and cut it off. There it hangs from the left instead.
    const menu = ref.current.querySelector('.more-menu');
    setLeft(box.right - (menu?.offsetWidth || 340) < edge);
  }, [open]);
  useEffect(() => {
    if (!open) return undefined;
    const away = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    const esc = (e) => { if (e.key === 'Escape') { e.preventDefault(); setOpen(false); } };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc); };
  }, [open, setOpen]);
  return (
    <span className="more" ref={ref}>
      <button className={open ? 'on' : ''} onClick={() => setOpen((o) => !o)} data-track={open ? 'less' : 'more'}
        aria-haspopup="menu" aria-expanded={open} aria-label="more actions" title="more actions">{narrow ? '⋯' : 'More ▾'}</button>
      {open && <div className={`more-menu${sheet ? ' sheet' : ''}`} role="menu"
        style={sheet || { maxHeight: room, ...(left && { left: 0, right: 'auto' }) }}>{children}</div>}
    </span>
  );
}

/** @param {{ label: any, note: string, onClick: () => any, track: string, danger?: boolean, armed?: boolean, disabled?: boolean }} props */
const MoreItem = ({ label, note, onClick, track, danger, armed, disabled }) => (
  <button role="menuitem" className={`more-item${danger ? ' danger' : ''}${armed ? ' armed' : ''}`} onClick={onClick} disabled={disabled} data-track={track}>
    <b>{label}</b><span className="hint">{note}</span>
  </button>
);

/** @param {{ r: import('../../types').Row, draft: string, setDraft: (text: string) => void, post: (action: string, payload: object) => Promise<any>, setErr: (e: string) => void, onEnded: (act: string, out: any, panes?: string[]) => void, shellRunning?: boolean, sent: import('./Conversation.jsx').Sent[], addSent: (s: import('./Conversation.jsx').Sent) => void, dropSent: (ids: string[]) => void, commands: { name: string, note: string }[] }} props */
export function Detail({ r, draft, setDraft, post, setErr, onEnded, shellRunning, sent, addSent, dropSent, commands }) {
  // Two clicks, no dialog: the first arms the button for three seconds.
  const [armed, setArmed] = useState(null);
  const [busy, setBusy] = useState(null);
  const [shellOpen, setShellOpen] = useState(false);
  // A command a ▶ put in the shell, there until the shell takes it; n tells two of the same apart.
  const [shellLoad, setShellLoad] = useState(/** @type {{ text: string, n: number } | null} */ (null));
  // On trial: the shell as a tab beside history and screen, instead of under
  // the buttons. Kept per browser, so a phone and a desktop each choose.
  const [shellTab, setShellTab] = useState(() => localStorage.getItem('walter.shell') === 'tab');
  const [foldMine, setFoldMine] = useState(() => localStorage.getItem('walter.foldMine') === 'fold');
  const [cmdSend, setCmdSend] = useState(() => localStorage.getItem('walter.send') === 'cmd');
  // What clicks.jsonl shows going unused sits behind More…: of ~600 clicks over
  // 2026-10-10/11, Clear took ~95 and Restart, Mode and a parsed menu's keys none.
  const [more, setMore] = useState(false);
  useEffect(() => { setShellOpen(false); setMore(false); setShellLoad(null); }, [r.pane]);
  useEffect(() => {
    if (!armed) return undefined;
    const id = setTimeout(() => setArmed(null), 3000);
    return () => clearTimeout(id);
  }, [armed]);

  const run = (act, fn) => async () => {
    try { await fn(); setErr(''); } catch (e) { setErr(`${act} failed: ${e.message}`); }
  };
  const focus = (zoom) => run('focus', () => post('focus', { pane: r.pane, zoom }));
  const keys = (...ks) => run('keys', () => post('keys', { pane: r.pane, keys: ks }));
  const answer = async (n, text, how) => {
    try { await post('answer', { pane: r.pane, n, text, ...how }); setErr(''); return true; } catch (e) { setErr(`answer failed: ${e.message}`); return false; }
  };
  // Claude Code's suggested next reply: the placeholder, and Tab takes it.
  const suggestion = r.status === 'idle' || r.status === 'done' ? r.suggestion : null;
  const { left, defer, undo } = useDeferred(r.pane);
  const end = (act) => async () => {
    if (left(act)) return undo(act);
    setMore(false);
    return defer(act, async () => {
      setBusy(act);
      // A Restart sends what's in the box once the new session is up (the box
      // as it was at the click); an empty box restarts and sends nothing.
      const prompt = act === 'restart' ? draft.trim() : '';
      await run(act, async () => {
        const out = await post(act, { pane: r.pane, ...(prompt && { prompt }) });
        if (prompt) setDraft('');
        onEnded(act, out);
      })();
      setBusy(null);
    });
  };
  // A Clear or Restart from More… counts down in Stop's place, where its Undo can be seen.
  const ending = ENDINGS.find((e) => left(e.act)) || ENDINGS[2];
  // Clear every session this reply names as done, one /clear each.
  const clearNamed = async () => {
    if (armed !== 'named') return setArmed('named');
    setArmed(null); setBusy('named');
    const failed = [];
    const done = [];
    for (const p of r.named.clear) {
      await post('clear', { pane: p.pane }).then(() => done.push(p.pane), (e) => failed.push(`${p.name}: ${e.message}`));
    }
    setErr(failed.length ? `clear failed for ${failed.join('; ')}` : '');
    // The peers were cleared, not this orchestrator: it stays where it is.
    onEnded('clear', { name: `${done.length} of ${r.named.clear.length} named sessions` }, done);
    setBusy(null);
  };
  // An orchestrator with its peers, all at once: stopped, or each handed off
  // and stopped once its handoff lands (server.js). Not while any is busy.
  const fleetBusy = r.fleet?.busy || [];
  const fleetEnd = (act) => async () => {
    if (armed !== act) return setArmed(act);
    setArmed(null); setBusy(act);
    await run(act, async () => {
      if (act === 'hand off fleet') {
        const out = await post('hand-off', { fleet: r.pane });
        if (out.failed.length) throw new Error(out.failed.map((f) => `${f.name} (${f.error})`).join(', '));
        return;
      }
      const out = await post('stop-fleet', { pane: r.pane });
      const kept = [...out.failed.map((f) => `${f.name} (${f.error})`), ...out.skipped.map((n) => `${n} (busy)`)];
      onEnded('stop', { name: `${out.stopped.length} of the fleet${kept.length ? `; kept ${kept.join(', ')}` : ''}` });
    })();
    setBusy(null);
  };
  // A lander swapped for a fresh one, which takes its queue; this one stops
  // once it has (server.js closeSucceeded).
  const swapLander = async () => {
    if (armed !== 'swap lander') return setArmed('swap lander');
    setArmed(null); setBusy('swap lander');
    await run('swap lander', () => post('swap-lander', { pane: r.pane }))();
    setBusy(null);
  };
  const [sending, setSending] = useState(false);
  // A preset (Hand off) goes as it is and leaves the box alone.
  const send = async (preset) => {
    const text = (preset ?? draft).trim();
    if (!text || sending) return;
    // It shows in the conversation at once, and the box clears; a send that
    // fails takes it back out and puts it in the box again.
    const item = { id: `${Date.now()}:${Math.random()}`, text, at: Date.now(), queued: r.status === 'working' };
    setSending(true); addSent(item); if (preset == null) setDraft('');
    if (preset == null) lastSent.current = item.queued ? null : { pane: r.pane, ...item };
    const pasted = preset == null && pastedInto.has(r.pane);
    try { await post('prompt', { pane: r.pane, text, pasted: pasted || undefined }); if (pasted) pastedInto.delete(r.pane); setErr(''); } catch (e) {
      dropSent([item.id]); if (preset == null) setDraft(text); setErr(`prompt failed: ${e.message}`);
    }
    setSending(false);
  };
  // Landing a session: the handoff is written first, then Clear or Stop.
  // Past ~150k (the statusline's red) it sits beside Clear, not in More.
  const handOff = () => { setMore(false); send('/handoffs create'); };
  // Cancel (or Esc in the box) puts back the prompt that started the turn it
  // interrupts, as Put back does, so a ↩ sent too soon is Esc and carry on. Only
  // that turn's: a settle forgets it, and a follow-up queued since does too.
  const lastSent = useRef(/** @type {(import('./Conversation.jsx').Sent & { pane: string }) | null} */ (null));
  const cancel = async () => {
    const s = lastSent.current;
    if (s?.pane === r.pane) { lastSent.current = null; dropSent([s.id]); setDraft(draft ? `${s.text}\n${draft}` : s.text); }
    await keys('esc')();
  };
  const settled = r.status === 'idle' || r.status === 'done';
  useEffect(() => { if (settled) lastSent.current = null; }, [settled, r.pane]);
  // A settled session whose PR is open and green is at the merge gate: the
  // merge waits on you, and saying so to the session is the go-ahead. Not a
  // draft or a PR with conflicts: GitHub would refuse it. It goes after an Undo
  // wait, as it can't be taken back once sent. Once sent it waits out the session's turn and a PR
  // poll (MERGE_WAIT_MS) after it, so a merge that failed brings it back.
  const [merged, setMerged] = useState(/** @type {{ nums: number[], at: number } | null} */ (null));
  const [moved, setMoved] = useState(/** @type {string[]} */ ([]));
  const sentMerge = (n) => !!merged && merged.nums.includes(n) && (r.since <= merged.at || !settled || Date.now() - r.since < MERGE_WAIT_MS);
  // Out of turn in the merge order: said on the button, never blocked.
  const early = r.mergeOrder?.after.length ? `#${r.mergeOrder.after[r.mergeOrder.after.length - 1].number}` : '';
  // Its lead is to brief its review, and GitHub still blocks it: said, not blocked.
  const unreviewed = !!r.awaitsLead && r.pr?.mergeState === 'BLOCKED';
  // A PR in a lander's queue merges from the lander's row (landers.js), not its own.
  const mergeable = settled && !r.landing && r.pr?.prState === 'OPEN' && r.ci === 'pass' && !r.pr.draft && r.pr.mergeState !== 'DIRTY' && !sentMerge(r.pr.number);
  const merge = () => {
    if (left('merge')) return undo('merge');
    const n = r.pr.number;
    defer('merge', () => { setMerged({ nums: [n], at: Date.now() }); send(`Merge #${n}.`); });
  };
  // An orchestrator holds its peers' merge gates: their ready PRs go to it in
  // one line, as you'd type them, and it merges and moves the epic on.
  const peerReady = settled ? (r.peerMerges || []).filter((p) => !sentMerge(p.number)) : [];
  const peerList = peerReady.map((p) => `#${p.number}`).join(', ');
  const mergePeers = () => {
    if (left('merge peers')) return undo('merge peers');
    const nums = peerReady.map((p) => p.number);
    const list = peerList;
    defer('merge peers', () => { setMerged({ nums, at: Date.now() }); send(`Merge ${list}.`); });
  };
  const heavy = settled && r.ctxBand === 'red';
  // A dropped or pasted image or text file (.md, .txt, .json, .log) is saved
  // by the server and its path typed into the reply; Claude Code reads an
  // image path in a prompt as the image, and reads a text file's.
  const [attaching, setAttaching] = useState(false);
  const attach = (files) => {
    const attachable = [...files].filter(attachType);
    if (!attachable.length) return false;
    setAttaching(true);
    run('attach', async () => {
      const paths = [];
      for (const f of attachable) paths.push((await uploadFile(f)).path);
      setDraft(`${draft}${draft && !/\s$/.test(draft) ? ' ' : ''}${paths.join(' ')} `);
    })().finally(() => setAttaching(false));
    return true;
  };

  // Stays open through the turn it starts, for an immediate follow-up: Claude
  // Code queues a prompt sent mid-turn. Not while blocked — text there would
  // land on the question's menu.
  const canReply = r.status !== 'blocked';
  // A drop anywhere in the window attaches, not just on the reply box, which
  // is small to hit with an image in hand — a miss opened it in a new tab. A
  // drop that isn't an image is swallowed for the same reason. Counting enters
  // and leaves, since each child crossed fires both.
  const [dragging, setDragging] = useState(false);
  const attachLatest = useRef(attach);
  attachLatest.current = attach;
  useEffect(() => {
    if (!canReply) return;
    let depth = 0;
    const files = (e) => e.dataTransfer?.types.includes('Files');
    const enter = (e) => { if (files(e)) { depth++; setDragging(true); } };
    const leave = (e) => { if (files(e) && --depth <= 0) { depth = 0; setDragging(false); } };
    const over = (e) => { if (files(e)) e.preventDefault(); };
    const drop = (e) => {
      if (!files(e)) return;
      e.preventDefault(); depth = 0; setDragging(false);
      attachLatest.current(e.dataTransfer.files);
    };
    const on = { dragenter: enter, dragleave: leave, dragover: over, drop };
    for (const [t, f] of Object.entries(on)) window.addEventListener(t, f);
    return () => { for (const [t, f] of Object.entries(on)) window.removeEventListener(t, f); setDragging(false); };
  }, [canReply]);
  // Picking a session puts the cursor in its reply box; once, on open, so a
  // poll that brings the box back never takes focus from wherever you are.
  // Not on a phone or tablet, where focus means the keyboard covering the conversation.
  const narrow = useNarrow();
  const composer = useRef(null);
  const picker = useRef(null);
  useEffect(() => { if (!narrow) composer.current?.focus({ preventScroll: true }); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // The box grows with what you write, to 10 lines (or 40% of a short
  // screen); past that it scrolls. A phone has no corner to drag, so there it also shrinks with the
  // text. A desk only grows while you type, so a height you dragged stays
  // until the box is emptied, by a send or by hand.
  useLayoutEffect(() => {
    const el = composer.current;
    if (!el) return;
    const cs = getComputedStyle(el);
    const line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2;
    const frame = parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) + parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth);
    const cap = Math.min(line * 10 + frame, window.innerHeight * 0.4);
    if (narrow) {
      el.style.height = 'auto';
      el.style.height = `${Math.min(el.scrollHeight + 2, cap)}px`;
    } else if (!draft) {
      el.style.height = '';
    } else if (el.scrollHeight > el.clientHeight && el.clientHeight < cap) {
      el.style.height = `${Math.min(el.scrollHeight + 2, cap)}px`;
    }
  }, [draft, narrow]);
  // The press keeps the reply box's focus, as rename's ✓ does: on a phone it
  // blurred the box first, the keyboard closed and the page moved, so Send or
  // Image slid out from under the finger and took a second tap (10-26).
  const keepFocus = (e) => e.preventDefault();
  // Image and Send end the action row on every width, Send at the far right
  // where a reply box's send sits elsewhere; a phone shows them as icons.
  const imageButton = <button onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={() => picker.current?.click()} disabled={attaching} data-track="attach an image" title="attach an image">{narrow ? <Icon name="image" /> : 'Image'}</button>;
  const sendButton = <button className="primary" onPointerDown={keepFocus} onMouseDown={keepFocus} onClick={() => send()} disabled={sending || !draft.trim()} data-track="send" title="send">
    {narrow ? (sending ? '…' : <Icon name="send" />) : sending ? 'Sending…' : 'Send'}</button>;
  // ▶ beside a command: into this row's shell, wherever it opens (below or as a tab), not run.
  const runInShell = r.cwd ? (text) => { setShellLoad((l) => ({ text, n: (l?.n || 0) + 1 })); if (!shellTab) setShellOpen(true); } : null;
  const loaded = () => setShellLoad(null);
  return (
    <ShellRun.Provider value={runInShell}>
    <div className="detail" data-status={r.status}>
      {/* The screen's menu is the live one; the transcript's question would only repeat it. */}
      {!(r.menu && r.pending?.kind === 'question') && <DocBase.Provider value={r.cwd}><Pending p={r.pending} /></DocBase.Provider>}
      <DocBase.Provider value={r.cwd}>
        <Conversation r={r} foldMine={foldMine} shellTab={shellTab && !!r.cwd} shellRunning={shellRunning} shellLoad={shellTab ? shellLoad : null} onLoaded={loaded} post={post} setErr={setErr} sent={sent} dropSent={dropSent} putBack={(s) => { dropSent([s.id]); setDraft(draft ? `${s.text}\n${draft}` : s.text); }} />
      </DocBase.Provider>
      {/* Below the screen, as in the terminal: what is asked, then the buttons beside the keys. */}
      {r.menu && <Menu m={r.menu} pending={r.pending} tail={r.tail} screen={r.screen} keys={keys} answer={answer} />}
      {/* A finished reply that hands you a script gets the strip a question would have. */}
      {!r.menu && (r.status === 'done' || r.status === 'idle') && <Commands cmds={scriptsIn(r.lastText)} />}
      {canReply && <>
        {/* A phone or tablet has no Tab: a tap takes it, here rather than on the box, which a tap only focuses. */}
        {narrow && suggestion && !draft && <button className="suggest" data-track="use suggestion"
          onClick={() => { setDraft(suggestion); composer.current?.focus(); }}>↳ {suggestion}</button>}
        <div className="composer">
          {/* Safari names an unlabelled field from the text before it: the
              transcript. A reply ending "the lander's state file names…" (11-19)
              read as a contact form and drew AutoFill Contact. */}
          <label className="sr-only" htmlFor={`reply-${r.pane}`}>Message</label>
          <textarea {...noFill} id={`reply-${r.pane}`} ref={composer} value={draft} placeholder={suggestion && !narrow ? `${suggestion}  ⇥ Tab to use` : narrow ? (r.status === 'working' ? 'Queue a follow-up…' : 'Reply…')
            : `${r.status === 'working' ? 'Queue a follow-up for' : 'Reply to'} ${topicOf(r)} — ${sendHint(narrow)}${r.status === 'working' ? '; Esc cancels the turn' : ''}; ! runs a shell command; drop or paste images or text files`}
            onChange={(e) => setDraft(e.target.value)}
            onPaste={(e) => { if (attach(e.clipboardData.files)) e.preventDefault(); else pastedInto.add(r.pane); }}
            onKeyDown={(e) => {
              if (sends(e, narrow)) { e.preventDefault(); send(); }
              // Cancel's key, as in the terminal: right after a send the cursor is still here.
              else if (e.key === 'Escape' && r.status === 'working') { e.preventDefault(); cancel(); }
              else if (e.key === 'Tab' && !e.shiftKey && !draft && suggestion) { e.preventDefault(); setDraft(suggestion); }
            }} />
          {/* A phone can't drop, and pasting a photo means a trip through Photos: pick it here. */}
          <input ref={picker} className="attach" type="file" accept="image/*,.md,.txt,.json,.log,.pdf" multiple
            onChange={(e) => { attach(e.target.files); e.target.value = ''; }} />
        </div>
        {attaching && <span className="hint">attaching…</span>}
        {dragging && <div className="dropzone"><span>Drop to attach to <b>{topicOf(r)}</b></span></div>}
      </>}
      {r.named && <div className="named-list">
        <span>This reply says clear <b>{[...r.named.clear, ...r.named.held].map((p) => `${p.name} (${peerTag(p.peer) || p.peer})`).join(', ')}</b>
          {r.named.held.length > 0 && <span className="dim">, but not {r.named.held.map((p) => `${p.name}: #${p.pr} is still open`).join('; ')}</span>}
          {r.named.waiting.length > 0 && <span className="dim">; still waiting on {r.named.waiting.map((p) => `${p.name} (${peerTag(p.peer) || p.peer})`).join(', ')}</span>}</span>
        {r.named.clear.length > 0 && <button className={`danger${armed === 'named' ? ' armed' : ''}`} onClick={clearNamed} disabled={busy != null}
          data-track={armed === 'named' ? 'confirm clear named' : 'clear named'}
          title="send /clear to each session named above; each stays resumable">
          <Labels on={busy === 'named' ? 1 : armed === 'named' ? 2 : 0} labels={[`Clear ${r.named.clear.length} named here`, 'Clearing…', 'Confirm']} />
        </button>}
      </div>}
      {/* One row, three groups: get to the session, end or change it, reply to it. */}
      <div className="actions">
        <AsyncButton className="primary wide-only" onClick={focus(true)}>Go to pane</AsyncButton>
        {r.cwd && !shellTab && <button className={shellOpen ? 'on' : ''} onClick={() => setShellOpen((o) => !o)} data-track={shellOpen ? 'hide shell' : 'shell'}
          title={`a shell in ${r.cwd}, for commands the session needs you to run (logins, prompts); ! in the reply box runs the rest. Hiding it leaves it running`}>
          {narrow ? <><Icon name="shell" />{shellRunning && !shellOpen && ' ●'}</> : shellOpen ? 'Hide shell' : shellRunning ? 'Shell ●' : 'Shell'}</button>}
        {/* An unparsed question has no buttons of its own: its keys are the answer, so they stay out here. */}
        {r.trust && <AsyncButton className="primary" onClick={keys(...r.trust.keys)}
          title={`first Claude launch in ${r.trust.folder || 'this folder'}: answer its trust prompt Yes. Esc declines`}>Trust folder</AsyncButton>}
        {r.status === 'blocked' && !r.menu && <>
          {KEYS.map((key) => <AsyncButton key={key} onClick={keys(key)}>{KEY_LABEL[key] || key}</AsyncButton>)}
          <span className="hint wide-only">keys go straight to the prompt on screen</span>
        </>}
        <span className="grow" />
        {/* Esc is Claude Code's interrupt: the turn stops, the conversation stays.
            It takes Clear's place, so ending a session is one spot whatever its state. */}
        {r.status === 'working' && <AsyncButton className="danger" onClick={cancel} title="interrupt the running turn (sends Esc); the prompt that started it goes back in the reply box">{narrow ? <Icon name="cancel" /> : 'Cancel'}</AsyncButton>}
        {heavy && <button onClick={handOff} disabled={sending} data-track="hand off heavy"
          title="context is heavy: send /handoffs create to save this session's state, then Clear it; the next session runs /handoffs continue">Hand off</button>}
        {mergeable && <button className={`primary${left('merge') ? ' armed' : ''}`} onClick={merge} disabled={sending}
          data-track={left('merge') ? 'undo merge' : early ? 'merge early' : 'merge'} title={`${unreviewed ? 'GitHub blocks it (a required review) and its lead has its review to brief. ' : ''}${early ? `out of turn: ${(r.mergeOrder?.after || []).map((b) => `#${b.number}`).join(', ')} merge first. ` : ''}send "Merge #${r.pr.number}." in ${UNDO_MS / 1000}s — CI is green; the session merges it and moves its ticket on`}>
          {left('merge') ? `Undo merge · ${left('merge')}s` : `Merge #${r.pr.number}${early ? ` · after ${early}` : ''}${unreviewed ? ' · review pending' : ''}`}</button>}
        {peerReady.length > 0 && <button className={`primary${left('merge peers') ? ' armed' : ''}`} onClick={mergePeers} disabled={sending}
          data-track={left('merge peers') ? 'undo merge peers' : 'merge peers'}
          title={`send "Merge ${peerList}." — ${r.lander ? `the front of ${r.lander.repo}'s landing queue, caught up and green` : "your peers' PRs, green and without conflicts"}:\n${peerReady.map((p) => `#${p.number} ${p.name}`).join('\n')}`}>
          {left('merge peers') ? `Undo merge · ${left('merge peers')}s` : `Merge ${peerList}`}</button>}
        {/* A move after the merge is the merge's to make. */}
        {settled && !mergeable && (r.moves || []).filter((m) => !moved.includes(m.key)).map((m) => <button key={m.key} onClick={() => { setMoved((l) => [...l, m.key]); send(`Move ${m.key} to ${m.status}.`); }}
          disabled={sending} data-track="jira move" title={`send "Move ${m.key} to ${m.status}." — the move this reply leaves to you`}>
          {narrow ? `${m.key} →` : `Move ${m.key} → ${m.status}`}</button>)}
        {settled && <EndButton e={ending} {...{ armed, busy, end, narrow }} left={left(ending.act)}
          warn={r.background?.length ? `still running in the background: ${r.background.map((b) => b.what).join('; ')} — stopping cuts it off` : ''} />}
        {(r.status !== 'blocked' || r.menu) && <More open={more} setOpen={setMore} narrow={narrow}>
          {r.status !== 'blocked' && <MoreItem label="Mode ⇧⇥" note="cycle the permission mode: default, accept edits, plan, auto. The Screen tab shows which"
            onClick={keys('shift+tab')} track="mode" />}
          {settled && !heavy && <MoreItem label="Hand off" note="send /handoffs create: save state so a fresh session resumes with /handoffs continue; Clear after it lands"
            onClick={handOff} track="hand off" disabled={sending} />}
          <div className="more-pair">
            <MoreItem label={r.pinned ? 'Unpin' : 'Pin'} track={r.pinned ? 'unpin' : 'pin'}
              note={r.pinned ? `take it out of Pinned and back into its group${r.orchestrator ? '; it was pinned as an orchestrator' : ''}` : 'keep it in Pinned, above the groups, whatever its status'}
              onClick={() => { setMore(false); post('pin', { pane: r.pane, pinned: !r.pinned }).catch((e) => setErr(e.message)); }} />
            <MoreItem label={r.parked ? 'Unpark' : 'Park'} track={r.parked ? 'unpark' : 'park'}
              note={r.parked ? 'back into its group, and the counts' : 'not next: out of its group and the counts, into Parked under them, until you unpark it'}
              onClick={() => { setMore(false); post('park', { pane: r.pane, parked: !r.parked }).catch((e) => setErr(e.message)); }} />
          </div>
          {/* Per-browser settings, rarely touched (clicks.jsonl 10-10 → 12-03: ~12 in all), so one row of toggles. */}
          <div className="more-prefs"><span className="hint">this browser</span><span>
            {r.cwd && <button className={shellTab ? 'on' : ''} data-track={shellTab ? 'shell below' : 'shell as a tab'}
              title={shellTab ? 'on: the shell is a tab beside history and screen. Off puts it back under the Shell button' : 'the shell as a tab beside history and screen, in place of the Shell button'}
              onClick={() => { localStorage.setItem('walter.shell', shellTab ? 'below' : 'tab'); setShellTab(!shellTab); setShellOpen(false); setMore(false); }}>Shell tab</button>}
            <button className={foldMine ? 'on' : ''} data-track={foldMine ? 'open long messages' : 'fold long messages'}
              title={foldMine ? 'on: your long messages show folded to their first lines until you open one' : 'show your long messages folded to their first lines until you open one'}
              onClick={() => { localStorage.setItem('walter.foldMine', foldMine ? 'open' : 'fold'); setFoldMine(!foldMine); setMore(false); }}>Fold mine</button>
            {!narrow && <button className={cmdSend ? 'on' : ''} data-track={cmdSend ? 'enter sends' : 'cmd enter sends'}
              title={cmdSend ? 'on: only ⌘↩ sends and plain ↩ is a new line. Off: ↩ sends, ⇧↩ is a new line' : 'only ⌘↩ sends, and plain ↩ is a new line'}
              onClick={() => { localStorage.setItem('walter.send', cmdSend ? 'enter' : 'cmd'); setCmdSend(!cmdSend); setMore(false); }}>⌘↩ sends</button>}
          </span></div>
          {canReply && commands.length > 0 && <label className="more-command">
            <span className="hint">put a command in the reply box</span>
            <select value="" data-track="command" onChange={(e) => {
              setDraft(`${e.target.value} ${draft}`.trimEnd() + ' '); setMore(false); composer.current?.focus();
            }}>
              <option value="" disabled>/command…</option>
              {commands.map((c) => <option key={c.name} value={c.name} title={c.note}>{c.name}{c.note && ` — ${c.note.slice(0, 60)}`}</option>)}
            </select>
          </label>}
          {r.status === 'blocked' && r.menu && <div className="more-keys">
            <span className="hint">keys, straight to the question on screen</span>
            <span>{['up', 'down', ...(r.menu.tabs.length || r.menu.options.some((o) => o.checked != null) ? ['left', 'right'] : []), 'space', 'enter', 'esc']
              .map((key) => <AsyncButton key={key} onClick={keys(key)}>{KEY_LABEL[key] || key}</AsyncButton>)}</span>
          </div>}
          {(r.status === 'idle' || r.status === 'done') && ENDINGS.slice(0, 2).map((e) => (
            <MoreItem key={e.act} danger label={busy === e.act ? e.busy : e.act === 'restart' && draft.trim() ? 'Restart, then send the box' : e.label}
              note={`${e.title}${e.act === 'restart' ? `; ${draft.trim() ? 'then sends what is in the box, once it is up' : 'type a command in the box first and it is sent once it is up'}` : ''}, in ${UNDO_MS / 1000}s, with an Undo in Stop's place; the session stays resumable`} onClick={end(e.act)} disabled={busy != null}
              track={e.act} />
          ))}
          {r.fleet && [
            { act: 'hand off fleet', label: 'Hand off fleet', busy: 'Handing off…', note: 'send /handoffs create to it and each peer, and stop each once its handoff is written' },
            { act: 'stop fleet', label: 'Stop fleet', busy: 'Stopping…', note: 'stop it, then each peer, closing their panes; each stays resumable' },
          ].map((e) => (
            <MoreItem key={e.act} danger track={`${armed === e.act ? 'confirm ' : ''}${e.act}`}
              label={busy === e.act ? e.busy : armed === e.act ? `${e.label}: click again to confirm` : `${e.label} (${r.fleet.peers + 1})`}
              note={fleetBusy.length ? `waits on ${fleetBusy.join(', ')}: ${fleetBusy.length > 1 ? 'they are' : 'it is'} busy` : e.note}
              onClick={fleetEnd(e.act)} disabled={busy != null || fleetBusy.length > 0} armed={armed === e.act} />
          ))}
          {r.lander?.repo && <MoreItem danger track={`${armed === 'swap lander' ? 'confirm ' : ''}swap lander`}
            label={busy === 'swap lander' ? 'Swapping…' : armed === 'swap lander' ? 'Swap lander: click again to confirm' : 'Swap lander'}
            note={`start a fresh lander for ${r.lander.repo} that takes this one's queue; this one stops once it has`}
            onClick={swapLander} disabled={busy != null} armed={armed === 'swap lander'} />}
        </More>}
        {canReply && <span className="reply">{imageButton}{sendButton}</span>}
      </div>
      {shellOpen && r.cwd && !shellTab && <Shell pane={r.pane} load={shellLoad} onLoaded={loaded} />}
      <div className="wide-only"><Mcp r={r} /></div>
    </div>
    </ShellRun.Provider>
  );
}

/** @param {{ r: import('../../types').Row, answer: (keys: string[]) => Promise<any> }} props */
function QuickAnswer({ r, answer }) {
  const [sentOn, setSentOn] = useState(/** @type {string | null} */ (null));
  useEffect(() => {
    if (sentOn == null) return undefined;
    const id = setTimeout(() => setSentOn(null), 4000);
    return () => clearTimeout(id);
  }, [sentOn]);
  const ks = r.status === 'blocked' ? quickKeys(r.menu) : null;
  if (!ks) return null;
  const label = r.menu.options[0].label;
  return (
    <button className="quick" data-track="quick option 1" disabled={sentOn != null && sentOn === r.screen}
      title={`${r.menu.question ? `${r.menu.question}\n` : ''}→ 1. ${label}`}
      onClick={(e) => { e.stopPropagation(); setSentOn(r.screen); answer(ks).catch(() => setSentOn(null)); }}>
      1 · {label.length > 18 ? `${label.slice(0, 17)}…` : label}</button>
  );
}

// The detail shows in its own pane beside the list, not under the row.
// `nested`: a quiet peer folded under its orchestrator's row.
// `fleet`: its fleet's color and name, and its lead's space, which a peer
// in the same one doesn't repeat: acme-be read on all four rows of
// arch-board-orch-3's fleet (10-26), wrapping each row's numbers to a second line.
/** @param {{ r: import('../../types').Row, now: number, open: boolean, onToggle: () => void, mark?: string, onMenu?: (e: any) => void, answer?: (keys: string[]) => Promise<any>, nested?: boolean, fleet?: { color?: string, name?: string, space?: string } }} props */
export default function Row({ r, now, open, onToggle, mark, onMenu, answer, nested = false, fleet = {} }) {
  const group = groupOf(r);
  return (
    <div className={`row ${group}${open ? ' open' : ''}${mark ? ` named-${mark}` : ''}${nested ? ' nested' : ''}`} data-flip={r.pane} data-status={r.status} onContextMenu={onMenu} {...longPress(onMenu)}
      data-session={r.sessionId || undefined} data-since={r.since} data-space={r.space} data-cold={r.cache.cold || undefined}
      data-unseen={r.unseen || undefined} data-agents={(r.agents || []).filter((a) => a.running).length || undefined}
      data-bg={(r.background || []).length || undefined} data-ctx={r.ctx ?? undefined}
      data-orchestrator={r.orchestrator || undefined} data-lead={r.lead?.session || undefined}>
      <div className="line" data-track="open session" onClick={() => { if (!selecting()) onToggle(); }}>
        <span className="space" title={r.space}>{fleet.space === r.space ? '' : r.space}</span>
        {/* The why only where it is a call to act; the last reply is in the detail. */}
        <span className="what" title={[r.assignment, `pane ${r.name}`, r.peer && `peer ${r.peer}`].filter(Boolean).join(' · ')}>
          <FleetMark color={fleet.color} name={fleet.name} />
          {r.unseen && !open && <span className="unseen" title="finished since you last opened it" />}
          {r.assignment ? <span className={r.ticket ? 'ticket' : ''}>{r.assignment}</span>
            : <span className="dim">{r.blank ? 'no prompt yet' : r.name}</span>}
          {r.status === 'blocked' && r.summary && <span className="dim"> — {r.summary}</span>}
          {/* A settled row's gist, so it's picked by what it said instead of
              opened to find out: 358 of 537 list opens on 10-17/18 were
              followed by another inside a minute. Only from a reply: with
              none, summary is your own last prompt. */}
          {(r.status === 'done' || r.status === 'idle') && !r.blank && r.lastText && r.summary && !open && <span className="gist">{r.summary}</span>}
          {answer && !open && <QuickAnswer r={r} answer={answer} />}
        </span>
        <Meta r={r} now={now} mark={mark} nested={nested} />
      </div>
    </div>
  );
}
