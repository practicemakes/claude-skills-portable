import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import AsyncButton from './AsyncButton.jsx';
import { fileUrl, getDoc, getDocs } from './api.js';
import { usePoll } from './poll.js';
import { ago } from './format.js';
import { DocBase, md } from './Markdown.jsx';
import { noFill } from './nofill.js';
import { longPress } from './ContextMenu.jsx';
import { sendHint, sends, useNarrow } from './narrow.js';

const POLL_MS = 60000;
const CLOSED = new Set(['consumed', 'resolved']);
const toggled = (set, key) => { const next = new Set(set); next.has(key) ? next.delete(key) : next.add(key); return next; };
const base = (p) => p.replace(/\/+$/, '').split('/').pop();

const KEY_RE = /^([A-Z][A-Z0-9]*)-\d+/;
// Herdr's agent-name form, as the server's slug: a letter first, dashes, cut at a word inside 32.
const slugOf = (text) => {
  let s = text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+|-+$/g, ''); // a letter first, as Herdr wants
  if (s.length > 32) { const cut = s.slice(0, 33); s = cut.includes('-') ? cut.slice(0, cut.lastIndexOf('-')) : s.slice(0, 32); }
  return s.replace(/^-+|-+$/g, '');
};

// Where a doc's work happens. A handoff's folder is the repo name, so it
// resumes in the space directory of that name (the skill finds its handoffs by
// repo). A plan named for a ticket (ACME-61-…) goes to the space with that
// Jira project; otherwise you pick.
function target(doc, spaces) {
  const name = doc.id.split('/').pop().replace(/\.md$/, '');
  if (doc.id.startsWith('handoffs/')) {
    const project = doc.id.split('/')[1];
    const slug = name.replace(/^\d{4}-\d{2}-\d{2}-/, '');
    const sp = spaces.find((s) => s.cwds.some((c) => base(c) === project));
    return { space: sp?.label || '', cwd: sp?.cwds.find((c) => base(c) === project) || '', name: slugOf(slug), prompt: `/handoffs continue ${slug}` };
  }
  // A repo's own markdown: the space with the directory it's in.
  if (doc.id.startsWith('/')) {
    const sp = spaces.find((s) => s.cwds.some((c) => doc.path.startsWith(`${c}/`)));
    return { space: sp?.label || '', cwd: sp?.cwds.find((c) => doc.path.startsWith(`${c}/`)) || '', name: '', prompt: presets(doc)[0].prompt };
  }
  const key = (name.match(KEY_RE) || [])[0];
  const sp = key && spaces.find((s) => s.jira && s.jira.toUpperCase() === key.split('-')[0]);
  // Named for the ticket, else the plan's file, as a handoff is for its slug.
  return { space: sp?.label || '', cwd: sp?.cwds[0] || '', name: key ? key.toLowerCase() : slugOf(name), prompt: presets(doc)[0].prompt };
}

// What a session can be asked to do with the doc; the first is the default.
// Each only fills the prompt, which stays editable.
function presets(doc) {
  if (doc.id.startsWith('handoffs/')) {
    const slug = doc.id.split('/').pop().replace(/\.md$/, '').replace(/^\d{4}-\d{2}-\d{2}-/, '');
    return [
      { label: 'Continue', prompt: `/handoffs continue ${slug}` },
      { label: 'Resolve', prompt: `/handoffs resolve ${slug}` },
    ];
  }
  if (doc.id.startsWith('/')) {
    return [
      { label: 'Read', prompt: `Read ${doc.path} and ` },
      { label: 'Review', prompt: `Review ${doc.path} against the code: list what is wrong, stale or missing. Don't edit it yet.` },
      { label: 'Revise', prompt: `Read ${doc.path} and revise it: ` },
    ];
  }
  return [
    { label: 'Continue', prompt: `Read the plan at ${doc.path} and continue the work it describes.` },
    { label: 'Review', prompt: `Review the plan at ${doc.path} against the code and its ticket: list what is wrong, stale or missing. Don't edit it yet.` },
    { label: 'Revise', prompt: `Read the plan at ${doc.path} and revise it: ` },
    { label: 'Remove', prompt: `The plan at ${doc.path} looks finished or obsolete. Check nothing in it is still open, tell me what you found, and delete it only once I agree.` },
  ];
}

// Hand a doc to a session: a new one (space, directory and name prefilled and
// editable; a blank one comes from the /command's argument, else a counter) or one already
// running, which gets the prompt as a reply. A session named for the doc's
// ticket is picked when there is one. Not a blocked session: the text would
// land on its menu.
/** @param {{ doc: any, spaces: any[], rows: any[], post: any, setMsg: any, onClose: () => void }} props */
function Start({ doc, spaces, rows, post, setMsg, onClose }) {
  const [f, setF] = useState(() => target(doc, spaces));
  const live = (rows || []).filter((r) => r.status !== 'blocked');
  const [to, setTo] = useState(() => (f.name && live.find((r) => r.name === f.name)?.pane) || '');
  const [busy, setBusy] = useState(false);
  const narrow = useNarrow();
  const going = useRef(false); // Enter can land twice before busy re-renders
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const sp = spaces.find((s) => s.label === f.space);
  const into = live.find((r) => r.pane === to);
  const what = doc.id.split('/').pop();
  const ready = !busy && !!f.prompt.trim() && (!!into || (!!sp && !!f.cwd));
  // Enter goes through the button's guard: a second Enter during a 10–30s boot
  // started a second session.
  const start = async () => {
    if (going.current || !ready) return;
    going.current = true;
    setBusy(true);
    try {
      if (into) {
        await post('prompt', { pane: into.pane, text: f.prompt.trim() });
        setMsg(`sent ${what} to ${into.name}`);
      } else {
        setMsg(`starting a session in ${f.space}… (boot takes ~10–30s)`);
        const out = await post('spawn', { space: f.space, cwd: f.cwd, name: f.name.trim() || undefined, prompt: f.prompt });
        setMsg(`started ${out.name} in ${out.pane} on ${what}`);
      }
      onClose();
    } catch (e) { setMsg(`${into ? 'send' : 'start'} failed: ${e.message}`); }
    going.current = false;
    setBusy(false);
  };
  return (
    <div className="doc-start">
      <span className="presets">
        {presets(doc).map((p) => <button key={p.label} data-track={`preset ${p.label}`} className={f.prompt === p.prompt ? 'on' : ''} onClick={() => setF((x) => ({ ...x, prompt: p.prompt }))}>{p.label}</button>)}
      </span>
      <select value={to} onChange={(e) => setTo(e.target.value)} title="a new session, or one already running">
        <option value="">new session</option>
        {live.map((r) => <option key={r.pane} value={r.pane}>{r.name} · {r.status}</option>)}
      </select>
      {!into && <><select value={f.space} onChange={(e) => {
        const next = spaces.find((s) => s.label === e.target.value);
        setF((x) => ({ ...x, space: e.target.value, cwd: next?.cwds[0] || '' }));
      }}>
        <option value="">project…</option>
        {spaces.map((s) => <option key={s.label} value={s.label}>{s.label}</option>)}
      </select>
      <select value={f.cwd} onChange={set('cwd')} disabled={!sp}>
        {(sp?.cwds || []).map((c) => <option key={c} value={c}>{c.replace(/^\/Users\/[^/]+/, '~')}</option>)}
      </select>
      <input className="name" {...noFill} value={f.name} onChange={set('name')} placeholder="label (optional)" /></>}
      {/* A box, not a line: on a phone the prompt (a doc's whole path) wrapped
          out of sight. It starts as the New session box does. */}
      <textarea className="prompt" rows={1} {...noFill} value={f.prompt} onChange={set('prompt')} title={sendHint(narrow, 'starts') || undefined}
        onKeyDown={(e) => { if (sends(e, narrow)) { e.preventDefault(); start(); } }} />
      <button className="primary" data-track={into ? 'send to session' : 'start session'} disabled={!ready} onClick={start}>{into ? `Send to ${into.name}` : 'Start session'}</button>
    </div>
  );
}

// The doc in the right pane, in a session's place, rendered as the session
// would show it: drag the divider for a wide one; wide tables and code scroll
// on their own. Closing brings back the session that was there.
// A relative link reads from the doc's folder, else from the directory its
// work happens in (target): a plan's docs/… is a path in its ticket's repo.
/** @param {{ doc: any, spaces: any[], rows: any[], post: any, setMsg: any, onClose: () => void, pinned: boolean, onPin: () => void }} props */
export function DocPane({ doc, onClose, pinned, onPin, ...startProps }) {
  const meta = Object.entries(doc.meta || {});
  return (
    <div className="doc-pane">
      <div className="viewer-head">
        <span className="path" title="copy path" data-track="copy path" onClick={() => navigator.clipboard?.writeText(doc.path)}>{doc.path}</span>
        <button className={pinned ? 'on' : ''} onClick={onPin} data-track={pinned ? 'unpin doc' : 'pin doc'}
          title={pinned ? 'take it out of Pinned' : 'keep it in Pinned, above the sessions, one click away'}>{pinned ? 'Unpin' : 'Pin'}</button>
        <button onClick={onClose}>close</button>
      </div>
      <Start doc={doc} onClose={onClose} {...startProps} />
      {meta.length > 0 && <dl className="fm">{meta.map(([k, v]) => <Fragment key={k}><dt>{k}</dt><dd>{v}</dd></Fragment>)}</dl>}
      <DocBase.Provider value={[doc.path.replace(/\/[^/]*$/, ''), target(doc, startProps.spaces).cwd].filter(Boolean)}>{md(doc.body)}</DocBase.Provider>
    </div>
  );
}

// An svg, png, pdf or html file a session named, in the same place: a picture
// fits the pane's width, a PDF or page fills the pane in a frame (a page
// sandboxed, as the server serves it). Open in tab, for zooming or saving.
/** @param {{ doc: any, onClose: () => void }} props */
export function FilePane({ doc, onClose }) {
  const src = fileUrl([doc.path]);
  const { type } = doc.file;
  return (
    <div className="doc-pane file-pane">
      <div className="viewer-head">
        <span className="path" title="copy path" data-track="copy path" onClick={() => navigator.clipboard?.writeText(doc.path)}>{doc.path}</span>
        <a className="button" href={src} target="_blank" rel="noreferrer" data-track="open file in tab">open in tab</a>
        <button onClick={onClose}>close</button>
      </div>
      {type.startsWith('image/') ? <img src={src} alt={doc.path.split('/').pop()} />
        : <iframe src={src} title={doc.path} {...(type.startsWith('text/html') && { sandbox: 'allow-scripts allow-popups' })} />}
    </div>
  );
}

// A doc in a list: the Plans & handoffs list, or Pinned, where `space` says
// what kind it is since it sits among sessions. Right-click for its menu.
/** @param {{ d: any, now: number, open: boolean, onOpen: () => void, onMenu: (e: any) => void, space?: string, pinned?: boolean }} props */
export function DocRow({ d, now, open, onOpen, onMenu, space, pinned }) {
  // A plan's title is its file name, so only a folder is left to label it.
  const label = space ?? (d.project || (d.kind === 'plan' ? '' : d.name));
  return (
    <div data-track={`open ${d.kind}`} data-flip={`doc:${d.id}`}
      className={`doc-row${space ? ' pinned' : ''}${label ? '' : ' bare'}${CLOSED.has(d.status) ? ' closed' : ''}${open ? ' open' : ''}`}
      onClick={onOpen} onContextMenu={onMenu} {...longPress(onMenu)} title={d.heading && d.heading !== d.title ? `${d.heading}\n${d.id}` : d.id}>
      {label && <span className="space">{label}</span>}
      <span className="what">{d.title}</span>
      <span className="meta">{pinned && <span>pinned</span>}{d.status && <span>{d.status}</span>}<span>{ago(d.mtime, now)}</span></span>
    </div>
  );
}

// Handoffs and plans on disk. Handoffs follow the project filter (their folder
// is the repo name, matched against each space's directories); plans have no
// project, so they always show. Consumed/resolved handoffs hide behind a toggle.
/** @param {{ spaces: any[], rows: any[], selected: Set<string>, now: number, openId: string | null, onView: (doc: any) => void, pinned: Set<string>, onMenu: (d: any) => (e: any) => void }} props */
export default function Docs({ spaces, selected, now, openId, onView, pinned, onMenu }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState(false);
  const [openGroups, setOpenGroups] = useState(() => new Set(['handoff']));
  const [showClosed, setShowClosed] = useState(false);

  const load = useCallback(async () => {
    try { setData(await getDocs()); setErr(''); } catch (e) { setErr(e.message); }
  }, []);
  usePoll(load, POLL_MS, open);

  const view = async (d) => {
    try { onView(await getDoc(d.id)); } catch (e) { setErr(`${d.name}: ${e.message}`); }
  };

  const repos = new Set();
  for (const s of spaces || []) if (!selected.size || selected.has(s.label)) for (const c of s.cwds) repos.add(base(c));
  const inView = (d) => d.kind === 'plan' || !selected.size || selected.has(d.project) || repos.has(d.project);
  const docs = (data?.docs || []).filter(inView);
  const handoffs = docs.filter((d) => d.kind === 'handoff');
  const closed = handoffs.filter((d) => CLOSED.has(d.status)).length;
  const groups = [
    { kind: 'handoff', label: 'Handoffs', docs: showClosed ? handoffs : handoffs.filter((d) => !CLOSED.has(d.status)) },
    { kind: 'plan', label: 'Plans', docs: docs.filter((d) => d.kind === 'plan') },
  ];

  return (
    <>
      <h2 className={`toggle${open ? ' open' : ''}`} onClick={() => setOpen((o) => !o)}>
        Plans &amp; handoffs{data ? ` · ${groups[0].docs.length + groups[1].docs.length}` : ''}
        {open && <AsyncButton className="inline" onClick={(e) => { e.stopPropagation(); return load(); }} pendingLabel="refreshing…">refresh</AsyncButton>}
        {open && closed > 0 && <button className="inline" onClick={(e) => { e.stopPropagation(); setShowClosed((s) => !s); }}>
          {showClosed ? 'hide' : 'show'} {closed} closed
        </button>}
      </h2>
      {open && err && <div className="empty" style={{ color: 'var(--red)' }}>{err}</div>}
      {open && data && groups.map((g) => {
        const gOpen = openGroups.has(g.kind);
        return (
          <Fragment key={g.kind}>
            <h3 className={`toggle${gOpen ? ' open' : ''}`} onClick={() => setOpenGroups((s) => toggled(s, g.kind))}>
              {g.label} · {g.docs.length}
            </h3>
            {gOpen && !g.docs.length && <div className="empty">nothing</div>}
            {gOpen && g.docs.map((d) => <DocRow key={d.id} d={d} now={now} open={openId === d.id} onOpen={() => view(d)} onMenu={onMenu(d)} pinned={pinned.has(d.id)} />)}
          </Fragment>
        );
      })}
    </>
  );
}
