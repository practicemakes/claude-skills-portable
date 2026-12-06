import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getDoc, getFile, getState, post as postApi } from './api.js';
import { usePoll } from './poll.js';
import { trackEvent } from './track.js';
import Usage from './Usage.jsx';
import { GROUPS, canHandOff, groupOf, order, staleOf, topicOf } from './format.js';
import Row, { Detail, Name, UNDO_MS, useDeferred } from './Row.jsx';
import { DocLink } from './Markdown.jsx';
import { Gauges, Links, Meta, verdictOf } from './Meta.jsx';
import { ParkedOffRow, ShellRow, SlotRow, StoppedRow } from './SideRows.jsx';
import Shell from './Shell.jsx';
import Spawn from './Spawn.jsx';
import Projects from './Projects.jsx';
import Fleets, { LOOSE, fleetColors, fleetOfRow, stepFleet } from './Fleets.jsx';
import Jira from './Jira.jsx';
import Docs, { DocPane, DocRow, FilePane } from './Docs.jsx';
import { useContextMenu } from './ContextMenu.jsx';
import Reboot from './Reboot.jsx';
import Update from './Update.jsx';
import Load from './Load.jsx';
import Help, { HELP } from './Help.jsx';
import Weather, { WeatherToggle, useWeather } from './Weather.jsx';
import { ThemeToggle } from './Theme.jsx';
import { selecting, useCopyOnSelect } from './copy.js';
import { useNarrow } from './narrow.js';
import { noFill } from './nofill.js';

const POLL_MS = 2000;
// A pane name that only slugs the title (stage-prod-deploy for Stage/prod deploy,
// acme-550 for ACME-550) says it again: the header names it once.
const same = (a, b) => (a || '').toLowerCase().replace(/[^a-z0-9]+/g, '') === (b || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

// Rows glide to a new place instead of jumping (FLIP): remember where each
// keyed child sat, and animate any that moved from there to where it is now.
function useFlip(ref) {
  const tops = useRef(new Map());
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const next = new Map();
    for (const child of el.children) {
      const key = child.dataset.flip;
      if (!key) continue;
      next.set(key, child.offsetTop);
      const was = tops.current.get(key);
      if (still || was == null || was === child.offsetTop) continue;
      child.style.transition = 'none';
      child.style.transform = `translateY(${was - child.offsetTop}px)`;
      void child.offsetWidth; // commit the start position before animating away from it
      child.style.transition = 'transform 220ms ease';
      child.style.transform = '';
    }
    tops.current = next;
  });
}

// While you are in the list — pointer moving over it, or typing in a row —
// rows keep the places they had, though their status still updates; new rows
// join the end of their group. Leaving the list, or resting the pointer for
// SETTLE_MS, lets everything settle. The hold dates from 2026-10-02, when rows
// reordered inside a group; since the queues (10-17) a row only moves when one
// above it changes group, a misclick risk only while you're aiming, and a hold
// for all your time in the list had you leave it to see the shift. Settles
// that moved rows log as "list settled", to read clicks just after one against.
const SETTLE_MS = 2000;
// A row you just cleared is let go, so it moves to where it now belongs at once.
function placeRows(live, held, released = new Set()) {
  if (!held) return live;
  const present = new Set([...live.values()].flat());
  const keep = (p) => present.has(p) && !released.has(p);
  const placed = new Set([...held.values()].flat().filter(keep));
  const out = new Map(GROUPS.map((g) => [g.status, (held.get(g.status) || []).filter(keep)]));
  for (const [g, panes] of live) for (const p of panes) if (!placed.has(p)) out.get(g).push(p);
  return out;
}

const CLEARED_MS = 10 * 1000;

function useNow(ms) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(id); }, [ms]);
  return now;
}

// A two-click batch action on a group heading. `run` returns the message.
// With `undo`, one click instead, after the rows' Undo wait (Row.jsx), logged
// as "<label> sent"; it runs on what was there at the click.
function Batch({ count, label, busyLabel, title, run, setMsg, setErr, undo = false }) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const act = label.toLowerCase();
  const { left, defer, undo: takeBack } = useDeferred('batch');
  useEffect(() => {
    if (!armed) return undefined;
    const id = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(id);
  }, [armed]);
  const waiting = undo ? left(act) : 0;
  if (!count && !busy && !waiting) return null;
  const go = async () => {
    setBusy(true);
    try { setMsg(await run()); setErr(''); } catch (err) { setErr(`${act} failed: ${err.message}`); }
    setBusy(false);
  };
  const click = (e) => {
    e.stopPropagation(); // the heading toggles the group
    if (undo) return waiting ? takeBack(act) : defer(act, go);
    if (!armed) return setArmed(true);
    setArmed(false); go();
  };
  return (
    <button className={`danger inline${armed || waiting ? ' armed' : ''}`} onClick={click} disabled={busy}
      data-track={undo ? `${waiting ? 'undo ' : ''}${act}` : undefined} title={undo ? `${title}\n${UNDO_MS / 1000}s after the click; until then the button is Undo` : title}>
      {busy ? busyLabel : waiting ? `Undo ${act} · ${waiting}s` : armed ? `Confirm ${act} ${count}` : `${label} (${count})`}
    </button>
  );
}

const failures = (out) => out.failed.map((f) => `${f.name} (${f.error})`).join(', ');

function StopBlank({ rows, post, setMsg, setErr }) {
  const blank = rows.filter((r) => r.blank).length;
  return (
    <Batch count={blank} label="Stop blank" busyLabel="Stopping…" setMsg={setMsg} setErr={setErr}
      title="exit Claude in every parked session that was never sent a prompt, closing its pane. Sessions with work are stopped per row."
      run={async () => {
        setMsg(`stopping ${blank} blank sessions, one at a time (~2s each)…`);
        const out = await post('stop-blank', {});
        const fails = failures(out);
        return `stopped ${out.stopped.length}${fails ? `; failed: ${fails}` : ''}. Resume ids are in retired.jsonl.`;
      }} />
  );
}

// The stale sessions under a heading, or every settled one under Parked:
// /handoffs create in each, and each is stopped once its handoff file lands
// (server.js handOffRoute). Its row's "handing off" badge shows the wait; the
// outcome comes back as a message. A parked one stays in Parked, handed off.
function HandOffStale({ rows, post, setMsg, setErr, parked = false }) {
  return (
    <Batch count={rows.length} label={parked ? 'Hand off parked' : 'Hand off stale'} busyLabel="Handing off…" setMsg={setMsg} setErr={setErr}
      title={`${parked ? 'send /handoffs create to each settled parked session, and stop it once its handoff is written; it stays in Parked, to Continue fresh from the handoff or Resume whole'
        : 'send /handoffs create to each session idle 8h+, and stop it once its handoff is written — /handoffs continue picks it up fresh'}:\n${rows.map((r) => r.name).join('\n')}`}
      run={async () => {
        const out = await post('hand-off', { panes: rows.map((r) => r.pane), parked });
        const fails = failures(out);
        return `handing off ${out.started.length}; each stops once its handoff is written (a few minutes)${fails ? `; failed: ${fails}` : ''}`;
      }} />
  );
}

// The sessions in a group whose PR merged with nothing left open: one Stop
// each, as you stop them by hand (Stop overtook Clear on 10-16). One click and
// an Undo, as Stop is: its confirm backed out once in 26 (10-18/19).
function StopMerged({ rows, post, setMsg, setErr, onStopped }) {
  return (
    <Batch undo count={rows.length} label="Stop merged" busyLabel="Stopping…" setMsg={setMsg} setErr={setErr}
      title={`stop each session whose PR merged with nothing else open, closing its pane:\n${rows.map((r) => `${r.name} · #${r.pr.number}`).join('\n')}`}
      run={async () => {
        const done = [];
        const failed = [];
        for (const r of rows) await post('stop', { pane: r.pane }).then(() => done.push(r.pane), (e) => failed.push(`${r.name} (${e.message})`));
        onStopped(done);
        return `stopped ${done.length}${failed.length ? `; failed: ${failed.join(', ')}` : ''}. Resume ids are in retired.jsonl.`;
      }} />
  );
}

// Only the slots on screen: the project filter scopes the batch.
function CloseSlots({ slots, post, setMsg, setErr }) {
  return (
    <Batch count={slots.length} label="Close all" busyLabel="Closing…" setMsg={setMsg} setErr={setErr}
      title="close every leftover slot shown; a space left with no panes closes, and + reopens it"
      run={async () => {
        const out = await post('close-slots', { panes: slots.map((s) => s.pane) });
        const fails = failures(out);
        return `closed ${out.closed.length} slots${fails ? `; kept: ${fails}` : ''}`;
      }} />
  );
}

// The project filter survives a reload: it is a standing view, not a search.
/** @returns {[Set<string>, (next: Set<string>) => void]} */
function useSelected() {
  const [selected, setSel] = useState(() => {
    try { return new Set(JSON.parse(localStorage.getItem('triage.projects') || '[]')); } catch { return new Set(); }
  });
  const setSelected = (next) => { setSel(next); localStorage.setItem('triage.projects', JSON.stringify([...next])); };
  return [selected, setSelected];
}

/** @returns {[Set<string>, (fn: (s: Set<string>) => Set<string>) => void]} */
function useOpenGroups() {
  const [open, setOpen] = useState(() => {
    try { return new Set(JSON.parse(localStorage.getItem('walter.groups') || '["working"]')); } catch { return new Set(['working']); }
  });
  const set = (fn) => setOpen((s) => { const next = fn(s); localStorage.setItem('walter.groups', JSON.stringify([...next])); return next; });
  return [open, set];
}

// The detail pane's share of the window, in percent, set by dragging the
// divider and kept across reloads. A double-click puts it back to half.
const PANE_DEFAULT = 50;
/** @returns {[number, { onPointerDown: (e: any) => void, onDoubleClick: () => void }]} */
function usePaneWidth() {
  const [pct, setPct] = useState(() => Number(localStorage.getItem('triage.pane')) || PANE_DEFAULT);
  const save = (v) => { setPct(v); localStorage.setItem('triage.pane', String(v)); };
  const onPointerDown = (e) => {
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    let last = pct;
    const move = (ev) => {
      last = Math.round(Math.min(80, Math.max(20, ((window.innerWidth - ev.clientX) / window.innerWidth) * 100)) * 10) / 10;
      setPct(last);
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      save(last);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
  };
  return [pct, { onPointerDown, onDoubleClick: () => save(PANE_DEFAULT) }];
}

// What a build's reload would otherwise drop: the session you had open and the
// replies you hadn't sent. Per tab (sessionStorage), so a phone and a desktop
// each come back where they were; a session gone since simply isn't reopened.
function useKept(key, read, write) {
  const [v, setV] = useState(() => { try { return read(JSON.parse(sessionStorage.getItem(key))); } catch { return read(null); } });
  useEffect(() => { sessionStorage.setItem(key, JSON.stringify(write(v))); }, [key, v]); // eslint-disable-line react-hooks/exhaustive-deps
  return [v, setV];
}

const toggled = (set, key) => { const next = new Set(set); next.has(key) ? next.delete(key) : next.add(key); return next; };

// Reload when the server says a new build is out, but not over a half-written
// reply: wait until the box being typed in is empty or loses focus.
function useReloadOnBuild() {
  useEffect(() => {
    let first = null;
    let timer = null;
    const busy = () => { const el = /** @type {HTMLInputElement | null} */ (document.activeElement); return el && /^(TEXTAREA|INPUT)$/.test(el.tagName) && el.value.trim() !== ''; };
    const reload = () => { if (busy()) timer = setTimeout(reload, 2000); else location.reload(); };
    const es = new EventSource('/api/events');
    es.onmessage = (e) => {
      if (!e.data) return;
      if (first === null) first = e.data;
      else if (e.data !== first && !timer) reload();
    };
    return () => { es.close(); clearTimeout(timer); };
  }, []);
}

export default function App() {
  const [state, setState] = useState(/** @type {import('../../types').State | null} */ (null));
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  // A result fades; a step still running (…) or a failure stays until the next.
  // A stopped session's way back is its Resume under Stopped, not this line.
  useEffect(() => {
    if (!msg || /…|failed/.test(msg)) return undefined;
    const id = setTimeout(() => setMsg(''), 15000);
    return () => clearTimeout(id);
  }, [msg]);
  // Hand off stale's outcomes, said once each as they come back from the server.
  const newsSeen = useRef(Date.now());
  useEffect(() => {
    const news = (state?.handOffNews || []).filter((n) => n.at > newsSeen.current);
    if (!news.length) return;
    newsSeen.current = Math.max(...news.map((n) => n.at));
    const said = news.map((n) => `${n.name}: ${n.note}`).join(' · ');
    // "failed" keeps it up until the next message; a poll would wipe an error.
    setMsg(news.some((n) => !n.ok) ? `hand off failed for some: ${said}` : said);
  }, [state]);
  const [spawnOpen, setSpawnOpen] = useState(false);
  // Working starts open: it's the group you watch. It still folds on a click.
  // What you open or fold is kept in this browser: a reload used to fold them all back.
  const [openGroups, setOpenGroups] = useOpenGroups();
  const [drafts, setDrafts] = useKept('walter.drafts', (o) => new Map(Object.entries(o || {})), (m) => Object.fromEntries(m));
  const [selected, setSelected] = useSelected();
  // The fleet the list is narrowed to (Fleets.jsx), per tab: a phone and a desk can each be on their own.
  const [fleetPick, setFleetPick] = useKept('walter.fleet', (v) => (typeof v === 'string' ? v : null), (v) => v);
  // An older build picked a starting spawn as `spawn:<id>`; a reload drops it.
  const [picked, setPicked] = useKept('walter.picked', (p) => (typeof p === 'string' && !p.startsWith('spawn:') ? p : null), (p) => p); // the one session the detail pane shows
  const [spawned, setSpawned] = useState([]); // [{ pane, name }]: what + session's last overlapping starts brought up
  const [query, setQuery] = useState('');
  const searchRef = useRef(null);
  const [doc, setDoc] = useState(null); // a plan or handoff shown in the session's place
  const [shellAt, setShellAt] = useState(null); // a running shell's key, shown in the session's place
  const [panePct, divider] = usePaneWidth();
  const [pointerIn, setPointerIn] = useState(false);
  const [still, setStill] = useState(false);
  const stillTimer = useRef(/** @type {ReturnType<typeof setTimeout> | undefined} */ (undefined));
  const pendingRef = useRef(0);
  const moved = () => {
    setStill(false);
    clearTimeout(stillTimer.current);
    stillTimer.current = setTimeout(() => { if (pendingRef.current > 0) trackEvent('list settled', 'list'); setStill(true); }, SETTLE_MS);
  };
  useEffect(() => () => clearTimeout(stillTimer.current), []);
  const [typing, setTyping] = useState(false);
  const listRef = useRef(null);
  const topRef = useRef(null);
  useEffect(() => {
    const el = topRef.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(() => document.documentElement.style.setProperty('--top', `${el.offsetHeight}px`));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const heldRef = useRef(null);
  const now = useNow(1000);
  const [cleared, setCleared] = useState(() => new Map()); // pane -> when you cleared it
  const copied = useCopyOnSelect();
  const [ctxMenu, openMenu] = useContextMenu();
  const weather = useWeather(state?.rows, now);
  useFlip(listRef);
  const refresh = useCallback(async () => {
    try { setState(await getState()); setErr(''); } catch (e) { setErr(`refresh failed: ${e.message}`); }
  }, []);
  usePoll(refresh, POLL_MS);
  useReloadOnBuild();

  const post = useCallback(async (action, payload) => {
    const out = await postApi(action, payload);
    setTimeout(refresh, 300);
    return out;
  }, [refresh]);
  // The open session is being looked at, including one that finishes while open.
  // Every pick of a settled one counts, not only the first: Ready queues a seen
  // row from its last look, so one re-opened and left goes back to the foot. On
  // 10-21..23 a row seen once kept its first look, held Ready's head two days
  // through a re-open, and was skipped past 10 times.
  const pickedRow = state?.rows?.find((r) => r.pane === picked);
  const pickedUnseen = !!pickedRow?.unseen;
  const pickedSettled = pickedRow?.status === 'done' || pickedRow?.status === 'idle';
  useEffect(() => { if (pickedUnseen || pickedSettled) postApi('seen', { pane: picked }).catch(() => {}); }, [picked, pickedUnseen, pickedSettled]);

  const setDraft = (pane, text) => setDrafts((m) => {
    const next = new Map(m); text ? next.set(pane, text) : next.delete(pane); return next;
  });
  // What you sent, shown in the conversation until the transcript has it.
  // Kept here, not in the detail, so it survives switching sessions.
  const [sent, setSent] = useState(() => new Map()); // pane -> [{ id, text, at, queued }]
  const editSent = (pane, fn) => setSent((m) => {
    const list = fn(m.get(pane) || []);
    const next = new Map(m); list.length ? next.set(pane, list) : next.delete(pane); return next;
  });

  const shown = (space) => !selected.size || selected.has(space);
  const by = {};
  // A cleared session is blank, though the server takes a poll or two to say
  // so; until it does, it shows there, not still in Ready.
  const released = new Set([...cleared].filter(([, at]) => now - at < CLEARED_MS).map(([p]) => p));
  const groupNow = (r) => (released.has(r.pane) && r.status === 'done' ? 'blank' : groupOf(r));
  const rowOf = new Map((state?.rows || []).map((r) => [r.pane, r]));
  // The fleets in the projects shown, each counting what waits on you in it.
  // A fleet picked that has since ended shows them all again.
  const fleetRows = new Map();
  for (const r of state?.rows || []) {
    if (!shown(r.space)) continue;
    const k = fleetOfRow(r, rowOf);
    const f = fleetRows.get(k) || { key: k, name: k === LOOSE ? 'loose' : '', asking: 0, ready: 0, at: Infinity };
    if (r.orchestrator) { f.name ||= (r.assignment || r.name).replace(/^orchestrate-(?=[a-z])/, ''); f.at = Math.min(f.at, r.started ?? 0); }
    if (!r.parked) { const g = groupNow(r); f.asking += +(g === 'blocked'); f.ready += +(g === 'done'); }
    fleetRows.set(k, f);
  }
  // Oldest fleet first, so a chip keeps its place; loose last.
  const fleets = [...fleetRows.values()].filter((f) => f.name).sort((a, b) => +(a.key === LOOSE) - +(b.key === LOOSE) || a.at - b.at);
  const colors = fleetColors(fleets);
  const focus = fleets.some((f) => f.key === fleetPick) ? fleetPick : null;
  const inFocus = (r) => !focus || fleetOfRow(r, rowOf) === focus;
  // What no session leads (slots, stopped, ended shells) belongs with loose.
  const aside = (space) => shown(space) && (!focus || focus === LOOSE);
  // Parked rows sit out of the groups, and out of the counts that call you.
  const parked = [];
  for (const r of state?.rows || []) if (shown(r.space) && inFocus(r)) (r.parked ? parked : (by[groupNow(r)] ||= [])).push(r);
  const n = (s) => (by[s] || []).length;
  const slots = (state?.slots || []).filter((s) => aside(s.space));
  // A parked session handed off shows in Parked, not here too.
  const offIds = new Set((state?.parkedOff || []).map((e) => e.session));
  const stopped = (state?.stopped || []).filter((s) => aside(s.space) && !offIds.has(s.session));
  // Only shells that outlived their session: a live one is its row's Shell button.
  const shells = (state?.shells || []).filter((s) => s.ended && aside(s.space));
  const shellKeyOf = (r) => r.sessionId || r.pane; // as server.js keys them
  const liveKeys = new Set((state?.rows || []).map(shellKeyOf));
  const openShell = shells.find((s) => s.key === shellAt);

  const holding = (pointerIn && !still) || typing;
  const live = new Map(GROUPS.map((g) => [g.status, order(by[g.status] || [], state?.spaces, g.status).map((r) => r.pane)]));
  const placed = holding ? placeRows(live, heldRef.current, released) : live;
  useLayoutEffect(() => { heldRef.current = placed; });
  const pending = [...placed].reduce((m, [g, panes]) => m + panes.filter((p, i) => live.get(g)[i] !== p).length, 0);
  pendingRef.current = pending;
  const fresh = (by.done || []).filter((r) => r.unseen && r.pane !== picked).length;
  // What orchestrators' replies say about each row: clear it, or it's still being waited on.
  const marks = new Map();
  for (const r of state?.rows || []) {
    if (!r.named) continue;
    for (const p of r.named.waiting) marks.set(p.pane, 'wait');
    for (const p of r.named.clear) marks.set(p.pane, 'clear');
  }
  const isOpen = (pane) => picked === pane;
  const close = (pane) => setPicked((p) => (p === pane ? null : p));
  const detailProps = (r) => ({
    draft: drafts.get(r.pane) || '', setDraft: (text) => setDraft(r.pane, text), post, setErr, commands: state?.commands || [],
    sent: sent.get(r.pane) || [],
    addSent: (item) => editSent(r.pane, (l) => [...l, item]),
    dropSent: (ids) => editSent(r.pane, (l) => l.filter((s) => !ids.includes(s.id))),
    shellRunning: liveKeys.has(shellKeyOf(r)) && (state?.shells || []).some((s) => s.key === shellKeyOf(r)),
    // `panes` is what the act ended: a Clear named here ends the peers, not this row.
    onEnded: (act, out, panes = [r.pane]) => {
      if (act === 'clear') setCleared((m) => { const next = new Map(m); for (const p of panes) next.set(p, Date.now()); return next; });
      // A Clear stays put: the cleared pane is where the next prompt goes. A
      // Stop's pane is gone, so the next session waiting on you opens in its
      // place. Not if you have opened another meanwhile.
      const next = act === 'stop' && ['blocked', 'done'].flatMap((g) => placed.get(g) || []).find((p) => p !== r.pane && rowOf.has(p));
      if (next) setPicked((p) => (p === r.pane ? next : p));
      else if (act === 'stop') close(r.pane);
      const done = { clear: 'cleared', restart: 'restarted', stop: 'stopped' }[act];
      setMsg(`${done} ${out.name}${next ? ` · now ${rowOf.get(next).name}` : ''}`);
    },
  });

  // `/` anywhere but a field opens the search, as on most sites with one. It
  // stays folded away otherwise (11-19: never used, and it held the top of the
  // list on the phone); a small link under the list opens it too.
  const [findOpen, setFindOpen] = useState(false);
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey) return;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || /** @type {HTMLElement | null} */ (document.activeElement)?.isContentEditable) return;
      e.preventDefault();
      setFindOpen(true);
      requestAnimationFrame(() => searchRef.current?.focus());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  // [ and ] step through the fleet chips, from anywhere but a field.
  const fleetStep = useRef(/** @type {(by: number) => void} */ (() => {}));
  fleetStep.current = (by) => setFleetPick(stepFleet(fleets, focus, by));
  useEffect(() => {
    const onKey = (e) => {
      if ((e.key !== '[' && e.key !== ']') || e.metaKey || e.ctrlKey || e.altKey) return;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || /** @type {HTMLElement | null} */ (document.activeElement)?.isContentEditable) return;
      e.preventDefault();
      trackEvent(e.key === ']' ? 'next fleet' : 'previous fleet', 'keys');
      fleetStep.current(e.key === ']' ? 1 : -1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // The tab says what is waiting on you, in words: "(2/3)" read as nothing at
  // a glance. Blocked leads, since it stalls until you act; a zero is left out.
  useEffect(() => {
    const waiting = [n('blocked') && `${n('blocked')} blocked`, n('done') && `${n('done')} done`].filter(Boolean);
    document.title = waiting.length ? `walter | ${waiting.join(' · ')}` : 'walter';
  });

  // One flat list of headings and rows, so a row changing group is moved, not
  // remounted: its textarea keeps focus and the animation can follow it.
  const items = [];
  // Pinned rows (any you pin) lead, out of their groups;
  // each keeps its status's color on its left edge. Pinned docs follow them.
  // A right-click on any row pins or unpins it.
  const isPinned = (p) => !!rowOf.get(p)?.pinned;
  // Past 10 sessions a box over the list finds one by any word it shows or
  // was given: name, peer, ticket, PR, space, title, first prompt, folder.
  // A search opens every group and drops the ones with no match.
  const searchable = (state?.rows || []).length > 10;
  const q = searchable ? query.trim().toLowerCase() : '';
  const hit = (...words) => !q || words.some((w) => w && String(w).toLowerCase().includes(q));
  const matches = (p) => { const r = rowOf.get(p); return hit(r.name, r.peer, r.ticket, r.pr && `#${r.pr.number}`, r.space, r.title, r.customTitle, r.firstPrompt, r.cwd); };
  const pinSession = (r) => post('pin', { pane: r.pane, pinned: !r.pinned }).catch((e) => setErr(`pin failed: ${e.message}`));
  const parkSession = (r) => post('park', { pane: r.pane, parked: !r.parked }).catch((e) => setErr(`park failed: ${e.message}`));
  const row = (p, nested = false) => {
    const r = rowOf.get(p);
    const k = fleetOfRow(r, rowOf);
    return <Row key={p} r={r} now={now} nested={nested} mark={marks.get(p)}
      fleet={{ color: colors.get(k), name: fleetRows.get(k)?.name, space: rowOf.get(r.lead?.pane)?.space }} open={isOpen(p)} answer={(ks) => post('keys', { pane: p, keys: ks })} onToggle={() => { listY.current = window.scrollY; setPicked((x) => (x === p && !doc && !shellAt ? null : p)); dropDocs(); setShellAt(null); }}
      onMenu={(e) => openMenu(e, [
        { label: r.pinned ? 'Unpin' : 'Pin', track: r.pinned ? 'unpin' : 'pin', onClick: () => pinSession(r) },
        { label: r.parked ? 'Unpark' : 'Park', track: r.parked ? 'unpark' : 'park', onClick: () => parkSession(r) },
      ])} />;
  };
  const pinnedDocs = state?.pinnedDocs || [];
  const docPinned = new Set(pinnedDocs.map((d) => d.id));
  const pinDoc = (id) => post('doc-pin', { id, pinned: !docPinned.has(id) }).catch((e) => setErr(`pin failed: ${e.message}`));
  const docMenu = (d) => (e) => openMenu(e, [{ label: docPinned.has(d.id) ? 'Unpin' : 'Pin', track: docPinned.has(d.id) ? 'unpin doc' : 'pin doc', onClick: () => pinDoc(d.id) }]);
  // A fleet: an orchestrator's peers. The quiet ones (working, or waiting on
  // their own agents) fold under its row, wherever it sits, behind a line that
  // counts the whole fleet; ones that need you stay in Needs you and Ready,
  // tagged with their lead, so the fold never hides an ask. Only under a lead
  // the list shows, and on the same side of Parked as it. A ready peer whose
  // merge its lead is asking for folds too: the ask is on the lead's row.
  // A PR in a lander's queue folds under the lander instead, while it holds
  // it: a long queue's sessions all sat in Ready with nothing to read (10-29).
  // Only the fold moves; its lead stays its lead, and a returned PR is back
  // with its fleet.
  const holderOf = (r) => (r.awaitsLander && rowOf.get(r.landing.pane)) || (r.lead && rowOf.get(r.lead.pane));
  const fleet = new Map(); // lead or lander pane -> the rows folded under it
  for (const r of state?.rows || []) {
    const l = holderOf(r);
    if (l && shown(l.space) && shown(r.space) && !!l.parked === !!r.parked && matches(l.pane)) fleet.set(l.pane, [...(fleet.get(l.pane) || []), r]);
  }
  const folded = (p) => { const r = rowOf.get(p); return !isPinned(p) && (groupNow(r) === 'working' || groupNow(r) === 'agents') && !!fleet.get(holderOf(r)?.pane)?.includes(r); };
  const pushRow = (p) => {
    items.push(row(p));
    // An orchestrator whose peers' PRs a lander holds says how many, so its fold doesn't read as lost peers.
    const landing = (state?.rows || []).filter((r) => r.lead?.pane === p && r.awaitsLander && fleet.get(r.landing.pane)?.includes(r)).length;
    const peers = fleet.get(p) || (landing ? [] : null);
    if (!peers) return;
    const quiet = order(peers.filter((r) => folded(r.pane)), state?.spaces, 'working').map((r) => r.pane);
    // One folded for its lead's merge ask is ready, not waiting.
    const count = (...gs) => peers.filter((r) => gs.includes(r.mergesViaLead && groupNow(r) === 'agents' ? 'done' : groupNow(r))).length;
    // Open unless you fold it: the key marks a folded fleet. Under fleet: it
    // marked an opened one, so the new name starts every fleet open.
    const key = `fleet-fold:${rowOf.get(p).sessionId || p}`;
    const open = !openGroups.has(key) || !!q;
    const parts = [[count('working'), 'working'], [count('agents'), 'waiting'], [count('done'), 'ready'], [count('blocked'), 'asking'], [count('unknown', 'blank'), 'idle']]
      .filter(([c]) => c > 0).map(([c, w]) => `${c} ${w}`);
    if (landing) parts.push(`${landing} with the lander`);
    // The fleet's PRs that merge in an order, one chain per set of PRs tied by files or a stack.
    const chains = new Map([rowOf.get(p), ...peers].filter((r) => r.mergeOrder?.of > 1)
      .map((r) => [`${r.pr.repo} ${r.mergeOrder.chain.join()}`, r.mergeOrder.chain]));
    for (const c of chains.values()) parts.push(`merge ${c.map((n) => `#${n}`).join(' → ')}`);
    // What to do next leads: the PRs that can go now, the ones whose review is
    // still to brief, the peers its lead says to clear. 10-20's line counted
    // groups and a chain, and named nothing to act on.
    const lead = rowOf.get(p);
    const goNow = peers.filter((r) => verdictOf(r)?.text === 'merge now').map((r) => `#${r.pr.number}`);
    const unreviewed = peers.filter((r) => verdictOf(r)?.text === 'review pending').length;
    const clear = lead.named?.clear.length || 0;
    parts.unshift(...[goNow.length && `merge now ${goNow.join(', ')}`, unreviewed && `${unreviewed} review pending`, clear && `${clear} to clear`].filter(Boolean));
    items.push(
      <div key={`f:${p}`} data-flip={`f:${p}`} className={`fleet${quiet.length ? ` toggle${open ? ' open' : ''}` : ''}`}
        title={rowOf.get(p).lander ? `its queue: the ${quiet.length} sessions whose PRs it holds fold here; a returned one goes back to its group`
          : quiet.length ? `its peers: the ${quiet.length} working, or ready for the merge it asks, fold here; other ready and asking ones stay in their groups, tagged ↳ ${rowOf.get(p).name}` : 'its peers, all in their groups'}
        onClick={quiet.length ? () => { if (!selecting()) setOpenGroups((s) => toggled(s, key)); } : undefined}>
        {rowOf.get(p).lander ? 'queue' : 'fleet'} · {parts.join(' · ')}
      </div>,
    );
    for (const x of (open ? quiet : quiet.filter(isOpen)).filter(matches)) items.push(row(x, true));
  };
  const pinnedPanes = GROUPS.flatMap((g) => placed.get(g.status).filter((p) => rowOf.has(p) && isPinned(p) && matches(p)));
  const shownDocs = pinnedDocs.filter((d) => hit(d.title, d.heading, d.kind, d.project));
  if (pinnedPanes.length || shownDocs.length) {
    items.push(<h2 key="h:pinned" data-flip="h:pinned" className="g-pinned">Pinned · {pinnedPanes.length + shownDocs.length}</h2>);
    for (const p of pinnedPanes) pushRow(p);
    for (const d of shownDocs) {
      items.push(<DocRow key={`doc:${d.id}`} d={d} now={now} open={doc?.id === d.id} onOpen={() => openDoc(d.id)} onMenu={docMenu(d)}
        space={d.project ? `${d.kind} · ${d.project}` : d.kind} />);
    }
  }
  for (const g of GROUPS) {
    const panes = placed.get(g.status).filter((p) => rowOf.has(p) && !isPinned(p) && !folded(p) && matches(p));
    if (!panes.length && (g.collapsed || g.hideEmpty || q)) continue;
    const open = !g.collapsed || openGroups.has(g.status) || !!q;
    // A row you opened stays visible when it moves into a collapsed group.
    const visible = open ? panes : panes.filter(isOpen);
    items.push(
      <h2 key={`h:${g.status}`} data-flip={`h:${g.status}`} className={`g-${g.status}${g.collapsed ? ` toggle${open ? ' open' : ''}` : ''}`}
        onClick={g.collapsed ? () => { if (!selecting()) setOpenGroups((s) => toggled(s, g.status)); } : undefined}>
        {g.label} · {panes.length}
        {g.status === 'done' && fresh > 0 && <span className="new"> · {fresh} new</span>}
        {g.status === 'blank' && <StopBlank rows={by.blank || []} post={post} setMsg={setMsg} setErr={setErr} />}
        {g.status === 'done' && <HandOffStale rows={panes.map((p) => rowOf.get(p)).filter((r) => staleOf(r, now))} post={post} setMsg={setMsg} setErr={setErr} />}
        {g.status === 'merged' && <StopMerged rows={panes.map((p) => rowOf.get(p))} post={post} setMsg={setMsg} setErr={setErr}
          onStopped={(done) => { if (done.includes(picked)) close(picked); }} />}
      </h2>,
    );
    if (open && !visible.length) items.push(<div key={`e:${g.status}`} data-flip={`e:${g.status}`} className="empty">nothing</div>);
    for (const p of visible) pushRow(p);
  }
  // Parked: the sessions you'll get to, but not next. Folded under the groups,
  // in the groups' order (one that needs you first), oldest parked first; its
  // heading says what among them is waiting, so a fold hides nothing urgent
  // from you without telling you. Right-click or More → Unpark brings one back.
  // Handed-off parked sessions follow the live ones, oldest first: each its
  // handoff, Continue (fresh from it) or Resume (the whole transcript).
  const parkedPanes = GROUPS.flatMap((g) => order(parked.filter((r) => groupNow(r) === g.status), state?.spaces, g.status))
    .map((r) => r.pane).filter((p) => !folded(p) && matches(p));
  const parkedOff = (state?.parkedOff || []).filter((e) => aside(e.space) && hit(e.name, e.title, e.space, e.handoff));
  if (parkedPanes.length || parkedOff.length) {
    const open = openGroups.has('parked') || !!q;
    const asks = parked.filter((r) => r.status === 'blocked').length;
    const ready = parked.filter((r) => groupNow(r) === 'done').length;
    items.push(
      <h2 key="h:parked" data-flip="h:parked" className={`g-parked toggle${open ? ' open' : ''}`}
        title="sessions you parked: right-click a row → Park to send one here, Unpark to bring it back"
        onClick={() => { if (!selecting()) setOpenGroups((s) => toggled(s, 'parked')); }}>
        Parked · {parkedPanes.length + parkedOff.length}
        {parkedOff.length > 0 && <span className="dim"> · {parkedOff.length} handed off</span>}
        {asks > 0 && <span className="dim"> · {asks} asking</span>}
        {ready > 0 && <span className="dim"> · {ready} ready</span>}
        <HandOffStale parked rows={parked.filter(canHandOff)} post={post} setMsg={setMsg} setErr={setErr} />
      </h2>,
    );
    for (const p of open ? parkedPanes : parkedPanes.filter(isOpen)) pushRow(p);
    if (open) {
      for (const e of parkedOff) {
        items.push(<ParkedOffRow key={`off:${e.session}`} e={e} now={now} post={post} setErr={setErr} setMsg={setMsg}
          open={doc?.id === e.handoff} onDoc={() => openDoc(e.handoff)} onStarted={(pane) => { setPicked(pane); dropDocs(); }} />);
      }
    }
  }
  const pick = picked && rowOf.get(picked);

  // On a phone, what's open takes the whole screen and the list waits behind
  // it. It's a history entry, so the back swipe returns to the list; leaving
  // any other way (Back, a stop) pops our entries, and the list is back where
  // you left it.
  //
  // Each doc opened, on any width, is a history entry of its own at
  // #doc=<id>: Back walks out a doc at a time (handoff → plan → session),
  // Forward reopens, close is Back, and a reload or a shared URL opens the doc.
  // Every entry of ours carries `depth` (ours, counting itself) and a doc's
  // `docs` (docs in a row), so leaving unwinds exactly what we pushed.
  const narrow = useNarrow();
  const narrowNow = useRef(narrow);
  narrowNow.current = narrow;
  const listY = useRef(0);
  const phoneView = narrow && !!(pick || openShell || doc);
  const here = () => window.location.pathname + window.location.search;
  const ours = () => window.history.state?.walter;
  const leave = () => { setPicked(null); setDoc(null); setShellAt(null); };
  // A doc by id, or an svg, png, pdf or html file by `file:` and its candidate
  // paths: the first that is one, as a doc with no body for the pane to show.
  const loadDoc = async (id) => {
    if (!id.startsWith('file:')) return getDoc(id);
    const f = await getFile(id.slice(5).split('\n'));
    return { id: `file:${f.path}`, path: f.path, file: f };
  };
  const showDoc = useCallback((d) => {
    const prev = window.history.state;
    window.history.pushState({ walter: 'doc', id: d.id, depth: (prev?.walter ? prev.depth : 0) + 1, docs: (prev?.walter === 'doc' ? prev.docs : 0) + 1 },
      '', `${here()}#doc=${encodeURIComponent(d.id)}`);
    setDoc(d); setShellAt(null);
  }, []);
  // Close is Back, so the two never disagree; a doc with no entry just closes.
  const closeDoc = () => { if (ours() === 'doc') window.history.back(); else setDoc(null); };
  // Picking a row or a shell drops every open doc, entries included.
  const dropDocs = () => { if (ours() === 'doc') window.history.go(-window.history.state.docs); setDoc(null); };
  useEffect(() => {
    window.history.scrollRestoration = 'manual'; // the list's place is ours to restore
    const onPop = async (e) => {
      const st = e.state;
      if (st?.walter === 'doc' && st.id === HELP) setDoc({ id: HELP });
      else if (st?.walter === 'doc') {
        try { setDoc(await loadDoc(st.id)); } catch (err) { setErr(`${st.id}: ${err.message}`); }
      } else if (st?.walter) setDoc(null);
      else if (narrowNow.current) leave();
      else setDoc(null);
    };
    window.addEventListener('popstate', onPop);
    // A reload or a shared link: the doc, over an entry with no hash, so Back
    // closes it instead of leaving Walter.
    const m = window.location.hash.match(/^#doc=(.+)$/);
    if (m) {
      const id = decodeURIComponent(m[1]);
      window.history.replaceState(null, '', here());
      if (id === HELP) showDoc({ id: HELP });
      else loadDoc(id).then(showDoc, (err) => setErr(`${id}: ${err.message}`));
    }
    return () => window.removeEventListener('popstate', onPop);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    document.body.classList.toggle('phone-view', phoneView);
    if (!phoneView) { if (narrow) window.scrollTo(0, listY.current); return undefined; }
    window.scrollTo(0, 0);
    // A doc opened from the list is its own entry already.
    if (!ours()) window.history.pushState({ walter: 'open', depth: 1 }, '', here());
    return () => { if (ours()) window.history.go(-window.history.state.depth); };
  }, [phoneView]); // eslint-disable-line react-hooks/exhaustive-deps
  const waiting = n('blocked') + n('done');
  // Esc is Back: one step, as the browser's Back — a doc closes, then the
  // session gives way to the list. In a field it leaves the field first (the
  // reply box's own Esc, cancelling a working turn, comes before both), so
  // Esc Esc from the reply box is Back. An open menu takes its Esc for itself.
  // A Magic Keyboard has no Esc: remap Caps Lock to it in iPadOS's settings.
  const back = useRef(/** @type {() => void} */ (() => {}));
  back.current = () => {
    if (phoneView) { if (ours()) window.history.back(); else leave(); }
    else if (doc) closeDoc();
  };
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = /** @type {HTMLElement | null} */ (document.activeElement);
      e.preventDefault();
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(el?.tagName) || el?.isContentEditable) { el.blur(); return; }
      trackEvent('back', 'keys');
      back.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // A plan or handoff path in a reply opens like a pick from the Docs list.
  // Given candidates, the first that reads; a miss reports the first. Files'
  // candidates go in one ask, the server trying them in order.
  const openDoc = useCallback(async (id) => {
    const ids = [].concat(id);
    if (ids[0].startsWith('file:')) {
      try { const d = await loadDoc(`file:${ids.map((i) => i.slice(5)).join('\n')}`); listY.current = window.scrollY; showDoc(d); }
      catch (e) { setErr(`${ids[0].slice(5)}: ${e.message}`); }
      return;
    }
    let first;
    for (const i of ids) {
      try { const d = await getDoc(i); listY.current = window.scrollY; showDoc(d); return; } catch (e) { first ??= e; }
    }
    setErr(`${ids[0]}: ${first.message}`);
  }, [showDoc]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <DocLink.Provider value={openDoc}>
      {weather.on && <Weather theme={weather.theme} />}
      {/* Header and project bar stick together, so + session and the filter
          chips never scroll away; the pane fills what's left (--top). */}
      <div className="top" ref={topRef}>
      <header>
        <h1>walter</h1>
        {state && <span className="count">
          <b style={{ color: 'var(--blocked)' }}>{n('blocked')}</b> blocked · <b style={{ color: 'var(--done)' }}>{n('done')}</b> done
        </span>}
        {holding && pending > 0 && <span className="hint" title="rows keep their places while you move in the list; resting the pointer 2s or leaving settles them">order held · {pending} pending</span>}
        {/* What a row's model tag is measured against: rows off it say so. */}
        {state?.defaultModel && <span className="hint wide-only" title="the model new sessions start on, from ~/.claude/settings.json; a row on another shows its model">default {state.defaultModel}</span>}
        {state && <Usage usage={state.usage} now={now} />}
        {state && <Load heavy={state.heavy} now={now} />}
        {state && <Update skills={state.skills} post={post} setMsg={setMsg} setErr={setErr} />}
        <span id="err">{err}</span>
        <WeatherToggle {...weather} />
        <ThemeToggle />
        {state && <span className="wide-only"><Reboot reboot={state.reboot} now={now} post={post} setMsg={setMsg} setErr={setErr} /></span>}
        <button onClick={() => setSpawnOpen(true)}>+ session</button>
        <button data-track="help" onClick={() => (doc?.id === HELP ? closeDoc() : showDoc({ id: HELP }))} title="what the marks on screen mean">?</button>
      </header>
      <Projects spaces={state?.spaces} selected={selected} setSelected={setSelected} />
      <Fleets fleets={fleets} focus={focus} setFocus={setFleetPick} colors={colors} />
      </div>
      <Spawn open={spawnOpen} onClose={() => setSpawnOpen(false)} spaces={state?.spaces?.filter((s) => shown(s.label))} commands={state?.commands} post={post} setMsg={setMsg}
        onStart={() => setSpawnOpen(false)} onUp={setSpawned} />
      {msg && <div id="msg" className="hint">{msg}{/(^| · )started /.test(msg) && spawned.filter((s) => s.pane !== picked).map((s) => <Fragment key={s.pane}>
        {' '}<button onClick={() => { setPicked(s.pane); dropDocs(); setShellAt(null); }}>Open {s.name}</button></Fragment>)}</div>}
      {copied > 0 && <div id="copied">copied {copied} chars</div>}
      {ctxMenu}
      <main className="split" style={{ gridTemplateColumns: `minmax(0, 1fr) 7px minmax(0, ${panePct}%)` }}>
        <div>
          {searchable && (findOpen || query) && <input {...noFill} ref={searchRef} className="search" type="search" value={query} placeholder="Find a session — ↩ opens the first, Esc closes"
            autoFocus onChange={(e) => setQuery(e.target.value)} onBlur={() => { if (!query) setFindOpen(false); }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') { setQuery(''); setFindOpen(false); e.currentTarget.blur(); }
              else if (e.key === 'Enter') {
                const first = [...pinnedPanes, ...GROUPS.flatMap((g) => placed.get(g.status).filter((p) => rowOf.has(p) && matches(p)))][0];
                if (first) { setPicked(first); dropDocs(); setShellAt(null); }
              }
            }} />}
          <div className="list" ref={listRef}
            onPointerEnter={() => { setPointerIn(true); moved(); }} onPointerMove={moved}
            onPointerLeave={() => { setPointerIn(false); clearTimeout(stillTimer.current); }}
            onFocus={(e) => setTyping(e.target.tagName === 'TEXTAREA')} onBlur={() => setTyping(false)}>
            {state && items}
          </div>
          {slots.length > 0 && <div>
            <h2 className={`toggle${openGroups.has('slots') ? ' open' : ''}`} onClick={() => setOpenGroups((s) => toggled(s, 'slots'))}>
              Leftover slots · {slots.length}
              <CloseSlots slots={slots} post={post} setMsg={setMsg} setErr={setErr} />
            </h2>
            {openGroups.has('slots') && slots.map((s) => <SlotRow key={s.pane} slot={s} post={post} setErr={setErr} />)}
          </div>}
          {stopped.length > 0 && <div>
            <h2 className={`toggle${openGroups.has('stopped') ? ' open' : ''}`} onClick={() => setOpenGroups((s) => toggled(s, 'stopped'))}
              title="sessions you stopped in the last 3 days, to pick back up — say after an MCP or login failure">
              Stopped · {stopped.length}
            </h2>
            {openGroups.has('stopped') && stopped.map((s) => <StoppedRow key={s.session} s={s} now={now} post={post} setErr={setErr} setMsg={setMsg}
              onResumed={(pane) => { setPicked(pane); dropDocs(); }} />)}
          </div>}
          {/* Under the sessions, not over them: ~30 clicks in a week against ~2,150 session picks (2026-10-10→17). */}
          {state && <Jira spaces={state.spaces} rows={state.rows} selected={selected} post={post} setMsg={setMsg} />}
          {state && <Docs spaces={state.spaces} rows={state.rows} selected={selected} now={now} openId={doc?.id || null} onView={(d) => { listY.current = window.scrollY; showDoc(d); }}
            pinned={docPinned} onMenu={docMenu} />}
          {shells.length > 0 && <>
            {/* Open unless folded: a shell still running after its session is what this list is here to show. */}
            <h2 className={`toggle${openGroups.has('shells-shut') ? '' : ' open'}`} onClick={() => setOpenGroups((s) => toggled(s, 'shells-shut'))}>
              Shells left running · {shells.length}
            </h2>
            {!openGroups.has('shells-shut') && shells.map((sh) => <ShellRow key={sh.key} sh={sh} open={shellAt === sh.key} now={now}
              onOpen={() => { setShellAt((k) => (k === sh.key ? null : sh.key)); dropDocs(); }} post={post} setErr={setErr} />)}
          </>}
          {searchable && !findOpen && !query && <button type="button" className="find-link" onClick={() => setFindOpen(true)}>find a session{phoneView ? '' : ' · /'}</button>}
        </div>
        <div className="divider" title="drag to resize; double-click for half" {...divider} />
        <aside className="pane">
          {phoneView && <button className="back" onClick={leave}>‹ Sessions{waiting > 0 && <span className="waiting"> · {waiting} need you</span>}</button>}
          {openShell ? <>
            <h2>shell · {openShell.name} · {openShell.space} · <span className="dim">{openShell.cwd}</span></h2>
            <Shell key={openShell.key} shellKey={openShell.key} />
          </> : doc?.id === HELP ? <Help onClose={closeDoc} />
            : doc?.file ? <FilePane key={doc.id} doc={doc} onClose={closeDoc} />
            : doc ? <DocPane key={doc.id} doc={doc} onClose={closeDoc} pinned={docPinned.has(doc.id)} onPin={() => pinDoc(doc.id)} spaces={state?.spaces || []} rows={state?.rows} post={post} setMsg={setMsg} />
            : pick ? <>
            <h2><Name key={pick.pane} r={pick} post={post} setErr={setErr} />{same(pick.name, topicOf(pick)) ? '' : ` · ${pick.name}`} · {pick.space} · {groupNow(pick)}{!phoneView && <><Links r={pick} /><span className="links"><Gauges r={pick} detail /></span></>}</h2>
            {/* A phone's list is out of sight behind this screen: what its row said comes along. */}
            {phoneView && <div className="pane-row">
              <Meta r={pick} now={now} mark={marks.get(pick.pane)} detail />
            </div>}
            {/* Keyed by session too: a restart keeps the pane but not the conversation. */}
            <Detail key={`${pick.pane}:${pick.sessionId}`} r={pick} {...detailProps(pick)} />
          </> : <div className="empty">pick a session on the left</div>}
        </aside>
      </main>
    </DocLink.Provider>
  );
}
