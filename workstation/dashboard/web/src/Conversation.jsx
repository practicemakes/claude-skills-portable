import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { getScreen, getTranscript } from './api.js';
import { usePoll } from './poll.js';
import { md } from './Markdown.jsx';
import { refence } from './commands.js';
import Review from './Review.jsx';
import Shell from './Shell.jsx';
import { canSpeak, hush, speak } from './speech.js';

const SCREEN_MS = 2000;
// A sent message the transcript hasn't shown in this long gets a Put back.
const UNSEEN_MS = 30 * 1000;
// The phone's clock and the Mac's can disagree by a little.
const SKEW_MS = 10 * 1000;
const PENDING_MS = 2000;

/** @typedef {{ id: string, text: string, at: number, queued: boolean }} Sent */

const norm = (t) => t.replace(/\s+/g, ' ').trim();
// Claude Code can rewrite a prompt (an image path becomes [Image #1]), so the
// start is enough, either way round.
const same = (a, b) => { a = norm(a); b = norm(b); return a.startsWith(b.slice(0, 40)) || b.startsWith(a.slice(0, 40)); };

// Three views of one session. History is the transcript: prompts, replies and
// a line per tool call, paging back on request. Screen is the pane as it looks
// now, for what the transcript can't show yet: a reply being written, a menu.
// Diff is its PR's diff, else its directory's changes, with comments that go
// back to the session; only once it has done something. Shell, when chosen
// under More…, is the session's shell, as the Shell button opens it.
/** @param {{ r: import('../../types').Row, foldMine?: boolean, shellTab?: boolean, shellRunning?: boolean, shellLoad?: { text: string, n: number } | null, onLoaded?: () => void, post: (action: string, payload: object) => Promise<any>, setErr: (e: string) => void, sent?: Sent[], dropSent?: (ids: string[]) => void, putBack?: (s: Sent) => void }} props */
export default function Conversation({ r, foldMine = false, shellTab = false, shellRunning = false, shellLoad = null, onLoaded = () => {}, post, setErr, sent = [], dropSent = () => {}, putBack = () => {} }) {
  const [saved, setView] = useState(() => localStorage.getItem('triage.conversation') || 'history');
  // A session waiting on a prompt Walter can't read opens on the screen, the
  // only place it is, until you pick a tab. A question it can read is answered
  // from its buttons, and History carries the reply above it (r.tail), so the
  // view you were reading stays.
  const [picked, setPicked] = useState(false);
  const unread = r.status === 'blocked' && !r.menu && !r.trust && !r.pending;
  // Not the shell: opening one starts one, so it isn't where the next session opens.
  const pick = (v) => { setView(v); setPicked(true); if (v !== 'shell') localStorage.setItem('triage.conversation', v); };
  // A fresh question re-opens the screen, even after a tab was picked on an earlier turn.
  useEffect(() => { if (r.status === 'blocked') setPicked(false); }, [r.status]);
  // A ▶ beside a command opens the shell tab, where the command waits.
  useEffect(() => { if (shellLoad) pick('shell'); }, [shellLoad?.n]);
  const views = ['history', 'screen', ...(!r.fresh && (r.pr || r.cwd) ? ['diff'] : []), ...(r.agents?.length ? ['agents'] : []), ...(shellTab ? ['shell'] : [])];
  const [agentId, setAgentId] = useState(/** @type {string | null} */ (null));
  const running = (r.agents || []).filter((a) => a.running).length;
  // History starts over when the pane's session changes (a /clear), not when
  // Herdr drops its id for a poll or two: that remount blanked it to loading.
  const session = useRef({ pane: r.pane, id: r.sessionId });
  if (session.current.pane !== r.pane || (r.sessionId && r.sessionId !== session.current.id)) session.current = { pane: r.pane, id: r.sessionId };
  const view = unread && !picked ? 'screen' : views.includes(saved) ? saved : 'history';
  // Claude Code's own send-now is ctrl+x ctrl+s, but Herdr drops ctrl+s. Esc does
  // the same: the turn stops and the queued message goes at once.
  const sendNow = () => post('keys', { pane: r.pane, keys: ['esc'] }).then(() => setErr(''), (e) => setErr(`send now failed: ${e.message}`));
  return (
    <div className="conversation">
      <div className="tabs">
        {views.map((v) => (
          <button key={v} className={view === v ? 'on' : ''} onClick={() => pick(v)}
            title={v === 'diff' ? (r.pr ? `PR #${r.pr.number}'s diff; comments go back to the session` : 'changes in this pane\'s directory since the default branch')
              : v === 'agents' ? 'the subagents this session started; open one to read its transcript'
              : v === 'shell' ? `a shell in ${r.cwd}; leaving the tab leaves it running` : undefined}>
            {v === 'agents' && running ? `agents · ${running}` : v === 'shell' && shellRunning && view !== 'shell' ? 'shell ●' : v}</button>
        ))}
      </div>
      {view === 'shell' ? <Shell pane={r.pane} load={shellLoad} onLoaded={onLoaded} />
        : view === 'agents' ? <Agents r={r} open={agentId} setOpen={setAgentId} foldMine={foldMine} />
        : view === 'history' ? <History key={`${session.current.pane}|${session.current.id}`} r={r} foldMine={foldMine} sent={sent} dropSent={dropSent} putBack={putBack} sendNow={sendNow} /> : view === 'screen' ? <Screen pane={r.pane} /> : <Review r={r} post={post} setErr={setErr} />}
    </div>
  );
}

// Keep the view pinned to the bottom unless you've scrolled up to read.
/** @returns {[import('react').RefObject<any>, () => void, boolean]} */
function useStickyBottom(dep) {
  const ref = useRef(null);
  const pinned = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  const onScroll = () => {
    const el = ref.current;
    pinned.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 40;
    setAtBottom(pinned.current);
  };
  useLayoutEffect(() => {
    if (pinned.current && ref.current) ref.current.scrollTop = ref.current.scrollHeight;
  }, [dep]);
  return [ref, onScroll, atBottom];
}

// The history's height in the desk's right pane: by default it takes what the
// pane has left (styles.css, the desk's flex pane), so the reply box, buttons,
// a shell and the MCP list all fit and opening one shrinks it. A drag on the
// grip sets a height of its own, kept across reloads, that still gives way
// to those; the reply box follows right under it and the room left goes to
// the pane's foot. A double-click puts it back to filling. Only on the desk
// split, where the pane is sticky and as tall as the window; the phone and the
// narrow layout keep their own.
const HISTORY_MIN = 160;
/** @returns {[any, { onPointerDown: (e: any) => void, onDoubleClick: () => void } | null, number | undefined]} */
function useHistoryHeight(ref) {
  const [desk, setDesk] = useState(false);
  const [h, setH] = useState(/** @type {number | undefined} */ (undefined));
  const [set, setSet] = useState(() => Number(localStorage.getItem('walter.history')) || undefined);
  const check = () => {
    const pane = ref.current?.closest('main.split .pane');
    setDesk(!!pane && !document.body.classList.contains('phone-view') && getComputedStyle(pane).position === 'sticky');
  };
  useLayoutEffect(check);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(() => setH(el.offsetHeight));
    ro.observe(el);
    window.addEventListener('resize', check);
    return () => { ro.disconnect(); window.removeEventListener('resize', check); };
  }, [ref.current]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!desk) return [undefined, null, undefined];
  const onPointerDown = (e) => {
    e.preventDefault();
    const grip = e.currentTarget;
    grip.setPointerCapture(e.pointerId);
    const y0 = e.clientY;
    const h0 = ref.current.offsetHeight;
    let last = h0;
    const move = (ev) => { last = Math.round(Math.max(HISTORY_MIN, h0 + ev.clientY - y0)); setSet(last); };
    const up = () => {
      grip.removeEventListener('pointermove', move);
      grip.removeEventListener('pointerup', up);
      localStorage.setItem('walter.history', String(last));
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up);
  };
  const onDoubleClick = () => { localStorage.removeItem('walter.history'); setSet(undefined); };
  return [set ? { flex: `0 1 ${set}px` } : undefined, { onPointerDown, onDoubleClick }, h];
}

// Up one of your messages: from the bottom, to the last one you sent, so what
// came after it reads top-down; from there, to the one before. One the view
// can't move to (the last, already in frame near the end, on a tall desk
// pane) is passed over for the one before. False when none is loaded above,
// for the caller to page back.
function upToMine(el) {
  const atBottom = el.scrollTop + el.clientHeight >= el.scrollHeight - 40;
  const top = el.getBoundingClientRect().top;
  const max = el.scrollHeight - el.clientHeight;
  const to = (y) => Math.min(max, Math.max(0, el.scrollTop + y - 4));
  const mine = [...el.querySelectorAll(':scope > .turn.user')].map((t) => t.getBoundingClientRect().top - top);
  const moves = mine.filter((y, i) => (y < -4 || (atBottom && i === mine.length - 1)) && Math.abs(to(y) - el.scrollTop) > 8);
  const y = moves[moves.length - 1];
  if (y == null) return false;
  el.scrollTo({ top: to(y), behavior: 'smooth' });
  return true;
}
// ↑ mine and ↓ end float over the history's last line. A spacer their width
// after the last word (.tail-end) drops to its own line only when that line
// would run under them. ↓ end is always there (disabled at the bottom), so
// the width doesn't change on the way back down and the line doesn't re-wrap.
function reserveCorner(el) {
  el.querySelectorAll('.tail-end').forEach((n) => n.classList.remove('tail-end'));
  const jump = el.querySelector(':scope > .jump');
  const first = jump?.firstElementChild, last = jump?.lastElementChild;
  const end = jump?.previousElementSibling;
  if (!first || !last || !end) return;
  el.style.setProperty('--jump-w', `${last.getBoundingClientRect().right - first.getBoundingClientRect().left + 8}px`);
  // Down to the element holding the last word: through a last child that is an
  // element (past trailing whitespace), and into a closed tool's summary.
  let n = end;
  for (;;) {
    if (n.tagName === 'DETAILS' && !n.open) { n = n.querySelector(':scope > summary') || n; break; }
    let c = n.lastChild;
    while (c && c.nodeType === 3 && !c.textContent.trim()) c = c.previousSibling;
    if (!c || c.nodeType !== 1 || /^(BR|HR|IMG|INPUT|svg)$/.test(c.tagName)) break;
    n = c;
  }
  n.classList.add('tail-end');
}

// A long turn can push your last message off the newest page: page back this
// many times looking for it before settling for the top.
const SEEK_PAGES = 5;

// The session's subagents, newest first: what each was sent to do, on what
// model, and whether it's still out. One opens on its own transcript, read
// only — a subagent takes messages from its parent, not from here.
/** @param {{ r: import('../../types').Row, open: string | null, setOpen: (id: string | null) => void, foldMine?: boolean }} props */
function Agents({ r, open, setOpen, foldMine = false }) {
  const a = open && r.agents.find((x) => x.id === open);
  if (a) return <>
    <div className="agent-head">
      <button onClick={() => setOpen(null)}>‹ agents</button>
      <span className={a.running ? '' : 'dim'}>{a.description || a.type}{a.model ? ` · ${a.model}` : ''} · {a.running ? 'running' : 'done'}</span>
    </div>
    <History key={a.id} r={r} agent={a} foldMine={foldMine} />
  </>;
  const now = Date.now();
  return (
    <div className="history agents">
      {r.agents.map((x) => (
        <button key={x.id} className={`agent${x.running ? ' running' : ''}`} onClick={() => setOpen(x.id)}>
          <span className="desc">{x.description || x.type || x.id}</span>
          <span className="dim">{[x.model, x.background ? 'background' : null, x.running ? `running ${mins(now - x.started)}` : `done ${mins(now - x.updated)} ago`].filter(Boolean).join(' · ')}</span>
        </button>
      ))}
    </div>
  );
}
const mins = (ms) => (ms < 60000 ? `${Math.max(1, Math.round(ms / 1000))}s` : ms < 3600000 ? `${Math.round(ms / 60000)}m` : `${Math.round(ms / 3600000)}h`);

/** @param {{ r: import('../../types').Row, foldMine?: boolean, sent?: Sent[], dropSent?: (ids: string[]) => void, putBack?: (s: Sent) => void, sendNow?: () => void, agent?: import('../../types').Agent }} props */
function History({ r, foldMine = false, sent = [], dropSent = () => {}, putBack = () => {}, sendNow, agent }) {
  const [older, setOlder] = useState({ entries: [], start: null, more: false });
  const [latest, setLatest] = useState(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const fromRef = useRef(null);
  // The state poll moves these when the session writes; refetch the newest page then.
  // queueAt shows a reply queued mid-turn from elsewhere (the terminal, the phone).
  const changed = agent ? `${agent.updated}|${agent.running}` : `${r.turns}|${r.status}|${(r.lastText || '').length}|${r.lastPrompt || ''}|${r.queueAt || ''}`;
  // A reply typed mid-turn is folded into the running turn, which moves none of
  // those; until each send shows up, read again every couple of seconds.
  const [tick, setTick] = useState(0);
  const pending = sent.length > 0;
  useEffect(() => {
    if (!pending) return undefined;
    const id = setInterval(() => setTick((n) => n + 1), PENDING_MS);
    return () => clearInterval(id);
  }, [pending]);

  const moreRef = useRef(false); // whether anything precedes the newest page, from its first read
  useEffect(() => {
    let live = true;
    const from = fromRef.current;
    getTranscript(r.pane, { ...(from == null ? {} : { from }), agent: agent?.id }).then((page) => {
      if (!live) return;
      if (from == null || page.reset) { fromRef.current = page.start; moreRef.current = page.more; }
      if (page.reset) setOlder({ entries: [], start: null, more: false });
      setLatest(page.entries);
      setErr('');
    }, (e) => live && setErr(e.message));
    return () => { live = false; };
  }, [r.pane, changed, tick]);

  const earlier = async () => {
    const before = older.start ?? fromRef.current;
    setLoading(true);
    try {
      const page = await getTranscript(r.pane, { before, agent: agent?.id });
      setOlder((o) => ({ entries: [...page.entries, ...o.entries], start: page.start, more: page.more }));
    } catch (e) { setErr(e.message); }
    setLoading(false);
  };

  const entries = [...older.entries, ...(latest || [])];
  const more = older.start != null ? older.more : moreRef.current;
  // The reply to read aloud: every assistant text since your last message, tool calls skipped.
  const lastMine = entries.findLastIndex((e) => e.kind === 'user' || e.kind === 'command');
  const reply = [...entries.slice(lastMine + 1).filter((e) => e.kind === 'assistant').map((e) => e.text), ...(!agent && r.tail ? [refence(r.tail)] : [])].join('\n\n');
  const [speaking, setSpeaking] = useState(false);
  useEffect(() => { hush(); setSpeaking(false); }, [r.pane]);
  useEffect(() => hush, []);
  const readAloud = () => {
    if (speaking) { hush(); setSpeaking(false); return; }
    setSpeaking(true);
    speak(reply, () => setSpeaking(false));
  };
  // Each sent message is confirmed by one prompt (or queued one) the
  // transcript shows since it was sent: the one that reads the same, else the
  // first. Until then it shows as yours, dimmed.
  const used = new Set();
  const confirmed = [];
  const waiting = [];
  for (const s of sent) {
    const since = (latest || []).filter((e) => (e.kind === 'user' || e.kind === 'queued' || e.kind === 'command') && !used.has(e.key) && Date.parse(e.at) >= s.at - SKEW_MS);
    const hit = since.find((e) => same(e.text, s.text)) || since[0];
    if (hit) { used.add(hit.key); if (hit.kind !== 'queued') confirmed.push(s.id); } else waiting.push(s);
  }
  // Queued in the transcript is shown by the transcript's own queued line.
  const queuedFor = new Set([...used].filter((k) => k.endsWith(':q')));
  useEffect(() => { if (confirmed.length) dropSent(confirmed); }, [confirmed.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  const tail = agent ? null : r.tail;
  const [ref, onScroll, atBottom] = useStickyBottom(`${entries.length}|${waiting.length}|${tail || ''}`);
  const [box, grip, boxH] = useHistoryHeight(ref);
  useLayoutEffect(() => { if (atBottom && ref.current) ref.current.scrollTop = ref.current.scrollHeight; }, [boxH]); // eslint-disable-line react-hooks/exhaustive-deps
  const now = Date.now();
  const anyMine = more || waiting.length > 0 || entries.some((e) => e.kind === 'user' || e.kind === 'command' || e.kind === 'queued');
  // Paging back for ↑: the view holds its place from the bottom while a page
  // lands above it, then looks again.
  const seek = useRef({ left: 0, fromEnd: 0 });
  const up = () => {
    const el = ref.current;
    if (upToMine(el)) return;
    if (!more) { el.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    seek.current = { left: SEEK_PAGES, fromEnd: el.scrollHeight - el.scrollTop };
    if (!loading) earlier();
  };
  useLayoutEffect(() => {
    const el = ref.current;
    if (!seek.current.left || !el) return;
    seek.current.left -= 1;
    el.scrollTop = el.scrollHeight - seek.current.fromEnd;
    if (upToMine(el)) seek.current.left = 0;
    else if (more && seek.current.left) earlier();
    else { seek.current.left = 0; el.scrollTo({ top: 0, behavior: 'smooth' }); }
  }, [older.start]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { if (ref.current) reserveCorner(ref.current); });
  if (err && !latest) return <div className="empty">{err}</div>;
  if (!latest) return <div className="empty">loading…</div>;
  return (<>
    <div className={`history${box ? ' set' : ''}`} ref={ref} onScroll={onScroll} style={box}>
      {more && <button className="earlier" onClick={earlier} disabled={loading}>{loading ? 'Loading…' : 'Load earlier'}</button>}
      {!entries.length && <div className="empty">no turns yet</div>}
      {entries.map((e) => <Entry key={e.key} e={e} fold={foldMine} mine={queuedFor.has(e.key)} who={agent ? 'its brief' : 'you'} sendNow={r.status === 'working' ? sendNow : null} />)}
      {tail && <div className="turn assistant" title="read off the screen: Claude Code writes this reply to the transcript once the question is answered">{md(refence(tail))}</div>}
      {/* Claude Code writes a `! command` to the transcript only once it ends,
          or is backgrounded at 120s, so one still running reads as running. */}
      {waiting.map((s) => (
        <Mine key={s.id} className=" pending" text={s.text} fold={foldMine}
          label={<>you · {s.queued ? 'queued' : 'sent'}{s.queued && sendNow && r.status === 'working' && <> <SendNow sendNow={sendNow} /></>}{now - s.at > UNSEEN_MS && (!s.queued && /^!\s/.test(s.text) && r.status === 'working'
            ? <span title="a ! command shows in the transcript once it finishes, or at 120s when Claude Code moves it to the background">{' · running'}</span> : <>
            {' · not seen yet '}<button onClick={() => putBack(s)} title="take it out of here and put it back in the reply box">Put back</button></>)}</>} />
      ))}
      <div className="jump">
        {canSpeak() && (reply || speaking) && <button className={speaking ? 'on' : ''} onClick={readAloud} data-track={speaking ? 'stop reading' : 'read aloud'}
          title={speaking ? 'stop reading' : 'read the latest reply aloud: its text since your last message, code and tables shortened'}>{speaking ? '■ stop' : '🔊 read'}</button>}
        {anyMine && <button className="up" onClick={up} disabled={loading} title={`up to the ${agent ? 'brief' : 'message of yours'} before this point`}>↑ {agent ? 'brief' : 'mine'}</button>}
        <button className="end" onClick={() => ref.current.scrollTo({ top: ref.current.scrollHeight, behavior: 'smooth' })} disabled={atBottom} title={atBottom ? 'already at the latest' : 'down to the latest'}>↓ end</button>
      </div>
    </div>
    {grip && <div className="history-grip" title="drag to resize; double-click to fill the pane" {...grip} />}
  </>);
}

const SendNow = ({ sendNow }) => <button onClick={sendNow} title="stop the running turn (Esc) so this goes now">Send now</button>;

// A message of yours longer than LONG_LINES (as wrapped) can fold to its first
// FOLD_LINES, faded out. Open by default, or folded when More… → Fold long
// messages is chosen (fold); switching it re-folds or re-opens every one. Open,
// its label sticks to the top while you read down it, so Fold is always in reach.
const LONG_LINES = 10;
const FOLD_LINES = 5; // .turn.user.folded's max-height in styles.css
function Mine({ className = '', label, text, fold: byDefault = false }) {
  const ref = useRef(null);
  const [lines, setLines] = useState(0);
  const [folded, setFolded] = useState(byDefault);
  useEffect(() => setFolded(byDefault), [byDefault]);
  useLayoutEffect(() => {
    const el = ref.current;
    const s = getComputedStyle(el);
    const lh = parseFloat(s.lineHeight) || 19;
    setLines(Math.round((el.scrollHeight - parseFloat(s.paddingTop) - parseFloat(s.paddingBottom)) / lh));
  }, [text]);
  const long = lines > LONG_LINES;
  const fold = (f) => {
    setFolded(f);
    // Folding from below its top would leave you past it: bring its top back in view.
    const turn = ref.current.parentElement;
    if (f) requestAnimationFrame(() => { if (turn.getBoundingClientRect().top < turn.parentElement.getBoundingClientRect().top) turn.scrollIntoView({ block: 'start' }); });
  };
  return (
    <div className={`turn user${className}${long ? ' long' : ''}${long && folded ? ' folded' : ''}`}>
      <div className="label">{label}{long && <button className="fold" onClick={() => fold(!folded)}
        title={folded ? 'show all of it' : `show only its first ${FOLD_LINES} lines`}>{folded ? `Unfold · ${lines} lines` : 'Fold'}</button>}</div>
      <div className="text" ref={ref} onClick={long && folded ? () => fold(false) : undefined}>{text}</div>
    </div>
  );
}

function Entry({ e, mine, fold = false, who = 'you', sendNow }) {
  if (e.kind === 'queued') return <Mine className=" pending" fold={fold} label={<>{mine ? 'you · ' : ''}queued{sendNow && <> <SendNow sendNow={sendNow} /></>}</>} text={e.text} />;
  // A /command typed is yours as much as a prompt is, so it reads as one.
  if (e.kind === 'user' || e.kind === 'command') return <Mine label={who} fold={fold} text={e.text} />;
  if (e.kind === 'assistant') return <div className="turn assistant">{md(e.text)}</div>;
  return (
    <details className={`turn tool${e.error ? ' error' : ''}${e.result == null ? ' open-call' : ''}`}>
      <summary><span className="tool-name">{e.tool}</span> {e.line}{e.error ? ' ✗' : ''}</summary>
      <pre>{e.input}</pre>
      {e.result != null && <pre className="result">{e.result || '(no output)'}</pre>}
    </details>
  );
}

function Screen({ pane }) {
  const [text, setText] = useState(null);
  const [err, setErr] = useState('');
  // A read still out when the pane changes is dropped, not shown as the new one's.
  const shown = useRef(pane);
  shown.current = pane;
  const read = useCallback(() => getScreen(pane).then((s) => { if (shown.current === pane) { setText(s.text.replace(/\s+$/, '')); setErr(''); } },
    (e) => shown.current === pane && setErr(e.message)), [pane]);
  usePoll(read, SCREEN_MS);
  const [ref, onScroll] = useStickyBottom(text);
  if (text == null) return <div className="empty">{err || 'loading…'}</div>;
  return <pre className="screen" ref={ref} onScroll={onScroll}>{text}</pre>;
}
