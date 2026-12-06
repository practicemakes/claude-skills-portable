import { Fragment, useEffect, useState } from 'react';
import { getDiff } from './api.js';
import { noFill } from './nofill.js';
import { hintTail, sends, useNarrow } from './narrow.js';

// Past this many lines, files start collapsed: open the ones you came for.
const OPEN_LINES = 1500;
const SNIPPET = 100;

const ref = (path, l) => (l.kind === '-' ? `${path} (removed line, was L${l.old})` : `${path}:${l.new}`);

// The comments as one prompt, in diff order, each anchored to file:line and
// quoting the line so the session can find it even after it moves.
function reviewPrompt(source, comments) {
  const items = Object.values(comments).filter((c) => c.text.trim()).sort((a, b) => a.order - b.order);
  return [`Review comments on ${source}:`, '',
    ...items.map((c, i) => `${i + 1}. \`${c.ref}\` — \`${c.line.trim().slice(0, SNIPPET)}\`\n   ${c.text.trim().replace(/\n/g, '\n   ')}`),
    '', 'Address each one, then reply with what you changed.'].join('\n');
}

// What a finished session changed, with comments sent back to it as one
// prompt. Click a line to comment on it.
/** @param {{ r: import('../../types').Row, post: (action: string, payload: object) => Promise<any>, setErr: (e: string) => void }} props */
export default function Review({ r, post, setErr }) {
  const [diff, setDiff] = useState(null);
  const narrow = useNarrow();
  const [loadErr, setLoadErr] = useState('');
  const [closed, setClosed] = useState(() => new Set());
  const [comments, setComments] = useState({});
  const [editing, setEditing] = useState(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    let live = true;
    getDiff(r.pane).then((d) => {
      if (!live) return;
      setDiff(d);
      const total = d.files.reduce((n, f) => n + f.hunks.reduce((m, h) => m + h.lines.length, 0), 0);
      if (total > OPEN_LINES) setClosed(new Set(d.files.map((f) => f.path)));
    }, (e) => live && setLoadErr(e.message));
    return () => { live = false; };
  }, [r.pane]);

  if (loadErr) return <div className="empty" style={{ color: 'var(--red)' }}>diff failed: {loadErr}</div>;
  if (!diff) return <div className="hint">loading diff…</div>;
  if (!diff.files.length) return <div className="hint">no changes in {diff.source}</div>;

  const n = Object.values(comments).filter((c) => c.text.trim()).length;
  const setText = (key, text) => setComments((cs) => ({ ...cs, [key]: { ...cs[key], text } }));
  const startComment = (key, c) => {
    setComments((cs) => (cs[key] ? cs : { ...cs, [key]: { ...c, text: '' } }));
    setEditing(key);
  };
  const send = async () => {
    setSending(true);
    try {
      await post('prompt', { pane: r.pane, text: reviewPrompt(diff.source, comments) });
      setComments({}); setEditing(null); setErr('');
    } catch (e) { setErr(`review failed: ${e.message}`); }
    setSending(false);
  };
  const toggle = (path) => setClosed((s) => { const x = new Set(s); x.has(path) ? x.delete(path) : x.add(path); return x; });

  let order = 0;
  return (
    <div className="review">
      <div className="label">diff · {diff.source} · {diff.files.length} files{diff.truncated ? ' · truncated, open the PR for the rest' : ''}</div>
      {diff.files.map((f) => {
        const open = !closed.has(f.path);
        return (
          <div className="file" key={f.path}>
            <div className={`file-head toggle${open ? ' open' : ''}`} data-track="toggle diff file" onClick={() => toggle(f.path)}>
              {f.path} <span className="hint">{f.status !== 'modified' ? f.status : ''}{f.binary ? ' binary' : ''}</span>
            </div>
            {open && f.hunks.map((h, hi) => (
              <table className="hunk" key={hi}><tbody>
                <tr className="hh"><td colSpan={3}>{h.header}</td></tr>
                {h.lines.map((l, li) => {
                  const key = `${f.path}#${hi}:${li}`;
                  const c = comments[key];
                  const at = order++;
                  return (
                    <Fragment key={li}>
                      <tr className={`dl k${l.kind === '+' ? 'add' : l.kind === '-' ? 'del' : 'ctx'}`} title="click to comment" data-track="comment line"
                        onClick={() => startComment(key, { ref: ref(f.path, l), line: l.text, order: at })}>
                        <td className="no">{l.old ?? ''}</td><td className="no">{l.new ?? ''}</td>
                        <td className="src">{l.kind}{l.text}</td>
                      </tr>
                      {c && (editing === key || c.text.trim()) && (
                        <tr className="cm"><td colSpan={3}>
                          <textarea {...noFill} autoFocus={editing === key} value={c.text} placeholder={`comment on ${c.ref}${hintTail(narrow, 'sends all')}`}
                            onChange={(e) => setText(key, e.target.value)} onFocus={() => setEditing(key)}
                            onKeyDown={(e) => { if (sends(e, narrow)) { e.preventDefault(); if (n) send(); } }} />
                        </td></tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody></table>
            ))}
          </div>
        );
      })}
      <div className="actions">
        <button className="primary" onClick={send} disabled={!n || sending || r.status === 'blocked'}
          title={r.status === 'blocked' ? 'answer the prompt on screen first' : 'send every comment as one prompt'}>
          {sending ? 'Sending…' : `Send ${n} comment${n === 1 ? '' : 's'}`}
        </button>
        {n > 0 && <button onClick={() => { setComments({}); setEditing(null); }}>Discard</button>}
      </div>
    </div>
  );
}
