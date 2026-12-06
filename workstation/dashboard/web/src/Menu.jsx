import { useEffect, useState } from 'react';
import AsyncButton from './AsyncButton.jsx';
import { sends } from './narrow.js';
import { noFill } from './nofill.js';
import { md, CopyButton, RunButton } from './Markdown.jsx';
import { commandsIn, refence } from './commands.js';

// Every text a question carries, previews included: a command in any of them
// goes in its Commands strip.
const questionTexts = (p) => (p?.kind === 'question'
  ? p.questions.flatMap((q) => [q.question, ...q.options.flatMap((o) => [o.label, o.description, o.preview])]) : []);

// What a question asks you to run, gathered where you answer it, each with copy
// and ▶ (into the row's shell, unsent). The text above a question is often off
// a phone's screen by then, and an option's preview isn't drawn here at all.
/** @param {{ texts?: (string | null | undefined)[], cmds?: string[] }} props */
export function Commands({ texts = [], cmds = commandsIn(...texts) }) {
  if (!cmds.length) return null;
  return (
    <div className="q-cmds">
      <span className="hdr">to run</span>
      {cmds.map((c) => <div className="q-cmd" key={c}><code>{c}</code><RunButton text={c} /><CopyButton text={c} kind="question" /></div>)}
    </div>
  );
}

// The transcript's copy of the question on screen, when it has one: the screen
// rejoins wrapped lines and cuts a long question's start off a short pane; the
// transcript has it whole, as written. Matched on its words, spacing aside.
const flat = (t) => t.replace(/\s+/g, '');
function asWritten(m, p) {
  if (!m.question || p?.kind !== 'question') return null;
  const q = flat(m.question);
  return p.questions.find((x) => (m.clipped ? flat(x.question).endsWith(q) : flat(x.question) === q)) || null;
}

/** @param {{ p: import('../../types').Pending | null }} props */
export function Pending({ p }) {
  if (!p) return null;
  if (p.kind === 'question') {
    return <>
      <Commands texts={questionTexts(p)} />
      {p.questions.map((q, i) => (
        <div className="q" key={i}>
          <span className="hdr">{q.header}{q.multiSelect ? ' · multi' : ''}</span>
          {md(q.question)}
          <ol>{q.options.map((o, j) => <li key={j}>{o.label}{o.description && <span className="d"> — {o.description}</span>}{o.preview && md(o.preview)}</li>)}</ol>
        </div>
      ))}
    </>;
  }
  if (p.kind === 'plan') return <><div className="label">plan</div>{md(p.detail)}</>;
  return <><div className="label">{p.tool}{p.description ? ` · ${p.description}` : ''}</div><pre>{p.detail}</pre></>;
}

// The menu on a blocked session's screen, one button per option: a click
// sends its digit, which is how Claude Code picks one. The transcript often
// lacks the question until it is answered, so this is read off the screen.
// A click locks the menu until the screen changes: the next question can draw
// before the poll replaces this one, and a second click would answer it. The
// lock lifts after a few seconds anyway, in case the key never landed.
// "Type something" opens a box here instead: its digit only opens Claude
// Code's text field, so the answer goes with it, digit then text then Enter.
// In a multi-select a digit only toggles a box (seen live: the text went
// nowhere and Enter ticked option 1), so the cursor is walked onto the field
// and the text, which ticks it, goes without Enter on the field. ↓ then moves
// to the in-list Submit and Enter there moves on, as a single-select's Enter
// does; neither the field nor that row takes → (seen live).
const FREE = /^type something\.?$/i;
/** @param {{ m: import('../../types').Menu, pending?: import('../../types').Pending | null, tail?: string | null, screen: string | null, keys: (...keys: string[]) => () => Promise<void>, answer: (n: number, text: string, how?: { keys: string[], after: string[] }) => Promise<boolean> }} props */
export function Menu({ m, pending = null, tail = null, screen, keys, answer }) {
  const [sentOn, setSentOn] = useState(/** @type {string | null} */ (null));
  const [typing, setTyping] = useState(/** @type {number | null} */ (null));
  const [text, setText] = useState('');
  useEffect(() => {
    if (sentOn == null) return undefined;
    const id = setTimeout(() => setSentOn(null), 4000);
    return () => clearTimeout(id);
  }, [sentOn]);
  const locked = sentOn != null && sentOn === screen;
  const written = asWritten(m, pending);
  // Without the transcript's copy, the screen's box: the cursor option's preview, as a block.
  const shownMd = m.shown ? `\`\`\`\n${m.shown}\n\`\`\`` : null;
  // With previews a digit only moves the cursor: walk it there, then Enter.
  const at = m.options.find((o) => o.cursor)?.n;
  const walk = (n) => (at == null ? [String(n)] : Array(Math.abs(n - at)).fill(n > at ? 'down' : 'up'));
  // The screen draws only the cursor option's preview, so each one seen is kept
  // for this question: Show preview walks the cursor onto an option, no Enter,
  // and the redrawn box lands here. The transcript's copy, once it has one, has them all.
  const [seen, setSeen] = useState(/** @type {Record<string, string>} */ ({}));
  useEffect(() => setSeen({}), [m.question]);
  const onCursor = m.options.find((o) => o.cursor)?.label;
  useEffect(() => {
    if (shownMd && onCursor) setSeen((x) => (x[onCursor] === shownMd ? x : { ...x, [onCursor]: shownMd }));
  }, [shownMd, onCursor]);
  const previewOf = (o) => written?.options.find((x) => x.label === o.label)?.preview || (written ? null : seen[o.label] || (o.cursor ? shownMd : null));
  const pick = (n) => async () => { setSentOn(screen); await keys(...(m.preview ? [...walk(n), 'enter'] : [String(n)]))(); };
  // A multi-select with no tab bar sends its ticks from the Submit row under
  // its options: walk the cursor onto it, then Enter. Hidden when the cursor
  // is somewhere neither it nor an option is, since the walk would miss.
  const ls = m.listSubmit;
  const toList = ls && (ls.cursor ? ['enter'] : at == null ? null : [...Array(ls.after - at + 1).fill('down'), 'enter']);
  const submit = async () => {
    if (!text.trim() || typing == null) return;
    setSentOn(screen);
    const multi = m.options.some((o) => o.checked != null);
    if (await answer(typing, text, multi ? { keys: walk(typing), after: ['down', 'enter'] } : undefined)) { setTyping(null); setText(''); }
  };
  // The menu's shape goes to clicks.jsonl with each answer, to tell which
  // kinds the list's quick option 1 leaves to an open.
  const kind = [m.tabs.length && 'tabs', m.preview && 'preview', m.options.some((o) => o.checked != null) && 'multi',
    m.listSubmit && 'list', FREE.test(m.options[0]?.label || '') && 'free first', quickKeys(m) && 'quick'].filter(Boolean).join(' ') || 'plain';
  return (
    <div className="q menu" data-kind={kind}>
      {m.tabs.length > 0 && <div className="tabs-bar">
        {m.tabs.map((t, i) => <span key={i} className={t.done ? 'done' : ''}>{t.done ? '☒' : '☐'} {t.label}</span>)}
        {m.submit && <span className="dim">✔ Submit</span>}
        {/* The current tab isn't parsed (it's colour only), so Prev always
            shows; ← on the first question does nothing. */}
        <AsyncButton data-track="menu prev" onClick={keys('left')} title="sends ←: the previous question">← Prev</AsyncButton>
        {/* Answers go in from the Submit step, one → past the last question. */}
        {m.submit && <AsyncButton data-track="menu next" onClick={keys('right')}
          title="sends →: the next question, or the Submit step after the last one">
          {m.tabs.every((t) => t.done) ? 'Submit →' : 'Next →'}</AsyncButton>}
      </div>}
      <Commands texts={[refence(tail), m.question, ...m.options.flatMap((o) => [o.label, o.description]), shownMd, ...Object.values(seen), ...questionTexts(pending)]} />
      {written ? md(written.question) : m.question && md(`${m.clipped ? '… ' : ''}${m.question}`)}
      {m.clipped && !written && <div className="hint">the pane is too short to show the start of the question; Go to pane for it</div>}
      {m.options[0].n !== 1 && <div className="hint">the pane is too short to show the question and the first options; Go to pane for the rest</div>}
      <ol>{m.options.map((o) => (
        <li key={o.n}>
          <AsyncButton data-track={`option ${o.n}`} className={o.cursor || typing === o.n ? 'cursor' : ''}
            onClick={FREE.test(o.label) ? async () => setTyping(typing === o.n ? null : o.n) : pick(o.n)} disabled={locked}>
            {o.n}. {o.checked == null ? '' : o.checked ? '☒ ' : '☐ '}{o.label}</AsyncButton>
          {o.description && <span className="d"> — {o.description}</span>}
          {/* The preview drawn beside the options, which the screen's menu leaves out: shown open, as a toggle was too small a tap. */}
          {(() => {
            const pv = previewOf(o);
            if (pv) return <div className="preview">{md(pv)}</div>;
            return m.preview && !written && !o.cursor && !FREE.test(o.label) && at != null
              && <AsyncButton className="quiet show-preview" data-track="menu show preview" onClick={keys(...walk(o.n))} disabled={locked}
                title="moves the cursor here, without answering, so the screen draws this option's preview">show preview</AsyncButton>;
          })()}
        </li>
      ))}</ol>
      {toList && <AsyncButton className="primary" data-track="menu list submit" onClick={async () => { setSentOn(screen); await keys(...toList)(); }} disabled={locked}
        title="walks the cursor to the Submit row under the options, then Enter">{ls.label} ↵</AsyncButton>}
      {typing != null && <div className="menu-text">
        <label className="sr-only" htmlFor="menu-answer">Answer</label>
        <input {...noFill} id="menu-answer" autoFocus value={text} placeholder="your answer — ↩ sends, Esc closes" onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } else if (e.key === 'Escape') setTyping(null); }} />
        <AsyncButton className="primary" data-track="menu answer" onClick={submit} disabled={locked || !text.trim()}>Send</AsyncButton>
      </div>}
    </div>
  );
}

// A blocked row's option 1, answered from the list without opening it: 65% of
// menu answers were option 1 (255 of 395, 2026-10-10→17), most right after an
// open made only to click it. Only on a plain single choice whose option 1 is a
// pick, not a "Type something"; the question and option show on hover, and the
// button locks until the screen changes, as the Menu's do.
export function quickKeys(m) {
  const o = m?.options[0];
  if (!o || o.n !== 1 || o.checked != null || FREE.test(o.label) || m.tabs.length || m.listSubmit) return null;
  if (!m.preview) return ['1'];
  const at = m.options.find((x) => x.cursor)?.n;
  return at == null ? null : [...Array(at - 1).fill('up'), 'enter'];
}
