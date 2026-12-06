import { useEffect, useRef, useState } from 'react';
import { noFill } from './nofill.js';
import { uploadFile, attachType } from './api.js';
import { hintTail, sends, useNarrow } from './narrow.js';

// A first prompt can run to pages; where it names the session while it boots
// (the message line) it's its first line, clipped.
const clip = (text) => {
  const line = text.split('\n').find((l) => l.trim())?.trim() || text.trim();
  return line.length > 60 || line !== text.trim() ? `${line.slice(0, 60).trimEnd()}…` : line;
};

export default function Spawn({ open, onClose, spaces, commands, post, setMsg, onStart, onUp }) {
  const [space, setSpace] = useState('');
  const narrow = useNarrow();
  const [cwd, setCwd] = useState('');
  const [prompt, setPrompt] = useState('');
  // A paste into the prompt keeps its text out of sends.jsonl, as a reply's does.
  const pasted = useRef(false);
  // A modal: the page behind waits, Esc or a click outside it closes it, and
  // the prompt box has the cursor, since a one-off question is what it's for.
  const box = useRef(null);
  useEffect(() => {
    const d = box.current;
    if (open && !d.open) { d.showModal(); d.querySelector('textarea[name=prompt]').focus(); } else if (!open && d.open) d.close();
  }, [open]);

  // A file dropped on, pasted into or picked in the modal attaches to its first
  // prompt, as on a reply box: saved by the server, its path typed in. Drops
  // are stopped here, since the open pane's reply box takes drops anywhere in
  // the window and would otherwise get it behind the modal.
  const [attaching, setAttaching] = useState(false);
  const picker = useRef(null);
  const attach = (list) => {
    const attachable = [...list].filter(attachType);
    if (!attachable.length) return false;
    setAttaching(true);
    (async () => {
      try {
        const paths = [];
        for (const f of attachable) paths.push((await uploadFile(f)).path);
        setPrompt((p) => `${p}${p && !/\s$/.test(p) ? ' ' : ''}${paths.join(' ')} `);
        box.current.querySelector('textarea').focus();
      } catch (err) { setMsg(`attach failed: ${err.message}`); } finally { setAttaching(false); }
    })();
    return true;
  };
  const files = (e) => e.dataTransfer?.types.includes('Files');
  const catchDrag = (e) => { if (files(e)) { e.preventDefault(); e.stopPropagation(); } };
  const drop = (e) => {
    if (!files(e)) return;
    e.preventDefault(); e.stopPropagation();
    attach(e.dataTransfer.files);
  };

  const list = spaces || [];
  // Default to the first space with room; keep an explicit pick even once it fills.
  // A full space still takes a spawn into a directory it has a leftover slot in.
  const full = (s) => s.panes >= s.cap && !s.slotCwds.length;
  const sp = list.find((s) => s.label === space) || list.find((s) => !full(s)) || list[0];
  const cwds = sp?.cwds || [];
  const dir = cwds.includes(cwd) ? cwd : cwds[0] || '';

  // Fire and forget: the form clears and closes on the click (App's onStart)
  // and Start is ready for the next. You stay on what you were looking at; the
  // new session takes its turn in the queue once it's up. Starts that overlap
  // share one message line, so a later one doesn't wipe an earlier's result.
  const runs = useRef({ live: 0, done: [] });
  const say = ({ live, done }) => [
    ...done.map(({ out, error, first }) => (error ? `spawn failed${first ? ` (${clip(first)})` : ''}: ${error}`
      : `started ${out.name} in ${out.slot ? 'leftover slot ' : ''}${out.pane}${first ? ` with ${clip(first)}` : ''}`)),
    ...(live ? [`starting ${live > 1 ? `${live} sessions` : 'a session'}… (boot takes ~10–30s)`] : []),
  ].join(' · ');
  const spawn = async (first) => {
    const payload = { space: sp.label, cwd: dir, prompt: first, pasted: pasted.current || undefined };
    pasted.current = false;
    setPrompt('');
    onStart?.();
    const r = runs.current;
    if (!r.live) r.done = [];
    r.live++;
    setMsg(say(r));
    try { r.done.push({ out: await post('spawn', payload), first }); } catch (e) { r.done.push({ error: e.message, first }); }
    r.live--;
    setMsg(say(r));
    onUp?.(r.done.filter((d) => d.out).map((d) => d.out));
  };

  return (
    <dialog id="spawn" ref={box} onClose={onClose} onClick={(e) => { if (e.target === box.current) onClose(); }}
      onDragEnter={catchDrag} onDragLeave={catchDrag} onDragOver={catchDrag} onDrop={drop}>
      <form method="dialog" {...noFill} onSubmit={(e) => { e.preventDefault(); if (sp) spawn(prompt.trim() || undefined); }}>
        <h2>New session</h2>
        {/* As long as you like, and it starts as the reply box sends. No name box: a
            session names itself from its ticket or first prompt, and Rename is on its row. */}
        <textarea name="prompt" rows={6} placeholder={`opening prompt or /command (optional)${hintTail(narrow, 'starts')}`} {...noFill} value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onPaste={(e) => { if (attach(e.clipboardData.files)) e.preventDefault(); else pasted.current = true; }}
          onKeyDown={(e) => { if (sends(e, narrow)) { e.preventDefault(); e.currentTarget.form.requestSubmit(); } }} />
        <div className="where">
          <select name="space" {...noFill} value={sp?.label || ''} onChange={(e) => setSpace(e.target.value)} title="project">
            {list.map((s) => (
              <option key={s.label} value={s.label} disabled={full(s)}>
                {s.label}{full(s) ? ` (full, ${s.panes}/${s.cap})` : s.slotCwds.length ? ' · has slots' : ''}
              </option>
            ))}
          </select>
          <select name="cwd" {...noFill} value={dir} onChange={(e) => setCwd(e.target.value)} title="folder">
            {cwds.map((c) => <option key={c} value={c}>{c.replace(/^.*\/IdeaProjects\//, '')}{sp.slotCwds.includes(c) ? ' (slot)' : ''}</option>)}
          </select>
          {/* The space's presets first, then every installed command, put at the
              front of the prompt as the reply box's /command… does. */}
          {((sp?.presets || []).length > 0 || (commands || []).length > 0) && <select value="" data-track="spawn command" title="put a preset or command at the front of the prompt" onChange={(e) => {
            setPrompt(`${e.target.value} ${prompt}`.trimEnd() + ' '); box.current.querySelector('textarea').focus();
          }}>
            <option value="" disabled>/command…</option>
            {(sp?.presets || []).map((p) => <option key={`p:${p}`} value={p.endsWith(' …') ? p.slice(0, -2) : p}>{p} (preset)</option>)}
            {(commands || []).map((c) => <option key={c.name} value={c.name} title={c.note}>{c.name}{c.note && ` — ${c.note.slice(0, 60)}`}</option>)}
          </select>}
          <span className="grow" />
          {/* A phone can't drop, and pasting a photo means a trip through Photos: pick it here. */}
          <input ref={picker} className="attach" type="file" accept="image/*,.md,.txt,.json,.log,.pdf" multiple
            onChange={(e) => { attach(e.target.files); e.target.value = ''; }} />
          <button type="button" onClick={() => picker.current?.click()} disabled={attaching} data-track="spawn attach" title="attach an image or text file">Image</button>
          <button type="button" onClick={onClose}>Cancel</button>
          <button className="primary" type="submit" disabled={!sp || attaching}>{attaching ? 'Attaching…' : 'Start'}</button>
        </div>
      </form>
    </dialog>
  );
}
