import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { useNarrow } from './narrow.js';
import { noFill } from './nofill.js';

// The session's own shell, in its directory, run by Walter. Closing this only
// detaches: the shell keeps running, and reopening replays what it printed.
// `pane` opens the session's shell (starting one if needed); `shellKey`
// reattaches to one already running, whether or not its session still is.
// `load` is a command a ▶ put here, typed in but not run: a phone's one line
// goes in the line box, where the keyboard needn't come up to read it; else it
// pastes at the prompt. A block of several lines waits for the shell to take a
// bracketed paste, as a ready zsh does: pasted before that, each newline would
// run its line. Not taken in a few seconds, it isn't pasted at all.
/** @param {{ pane?: string, shellKey?: string, load?: { text: string, n: number } | null, onLoaded?: () => void }} props */
export default function Shell({ pane, shellKey, load = null, onLoaded = () => {} }) {
  const host = useRef(null);
  const terminal = useRef(/** @type {Terminal | null} */ (null));
  const socket = useRef(/** @type {WebSocket | null} */ (null));
  const narrow = useNarrow();
  const [line, setLine] = useState('');
  const box = useRef(/** @type {HTMLDivElement | null} */ (null));
  const queued = useRef(/** @type {{ text: string, tries: number } | null} */ (null));
  const narrowNow = useRef(narrow);
  narrowNow.current = narrow;
  // Pastes what's queued once the shell can take it; retried until then.
  const deliver = useRef(() => {});
  deliver.current = () => {
    const q = queued.current, t = terminal.current, ws = socket.current;
    if (!q || !t) return;
    const multi = q.text.includes('\n');
    if (ws?.readyState === WebSocket.OPEN && (!multi || t.modes.bracketedPasteMode)) {
      queued.current = null;
      t.paste(q.text);
      return;
    }
    if (++q.tries > 25) {
      queued.current = null;
      t.write('\r\n\x1b[2m[the shell isn\'t taking a paste yet: copy the command instead]\x1b[0m\r\n');
      return;
    }
    setTimeout(() => deliver.current(), 200);
  };
  useEffect(() => {
    const term = new Terminal({ fontSize: 12, cursorBlink: true, scrollback: 5000, fontFamily: 'ui-monospace, Menlo, monospace' });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(host.current);
    terminal.current = term;
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/shell?${shellKey ? `key=${encodeURIComponent(shellKey)}` : `pane=${encodeURIComponent(pane)}`}`);
    socket.current = ws;
    const size = () => {
      fit.fit();
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ r: [term.cols, term.rows] }));
    };
    // A shell's replay of what it printed sets its paste mode, so a queued block waits a beat for it.
    ws.onopen = () => { size(); term.focus(); setTimeout(() => deliver.current(), 150); };
    ws.onmessage = (e) => term.write(e.data);
    ws.onclose = () => term.write('\r\n\x1b[2m[disconnected]\x1b[0m\r\n');
    const typed = term.onData((d) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ d })); });
    const seen = new ResizeObserver(size);
    seen.observe(host.current);
    // Copy on select, as everywhere else in Walter. xterm keeps its own
    // selection, invisible to window.getSelection(), so useCopyOnSelect misses it.
    const el = host.current;
    const copy = () => { if (term.hasSelection()) navigator.clipboard.writeText(term.getSelection()).catch(() => {}); };
    el.addEventListener('mouseup', copy);
    return () => { el.removeEventListener('mouseup', copy); seen.disconnect(); typed.dispose(); ws.close(); term.dispose(); terminal.current = null; socket.current = null; };
  }, [pane, shellKey]);
  useEffect(() => {
    if (!load) return;
    if (narrowNow.current && !load.text.includes('\n')) setLine(load.text);
    else { queued.current = { text: load.text, tries: 0 }; deliver.current(); }
    box.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    onLoaded();
  }, [load?.n]);
  // A phone can't paste into xterm: it draws the screen itself and takes keys
  // through a hidden one-pixel textarea, so a long-press finds nothing to paste
  // into. This line is a plain input that can: Enter types it in as a paste
  // (bracketed, if the shell asked for that), then Return. Empty, Enter is just Return.
  const enter = (e) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing || !terminal.current) return;
    e.preventDefault();
    if (line) terminal.current.paste(line);
    terminal.current.input('\r');
    setLine('');
  };
  // For a shell that's hung: kill it and start a fresh one in its place, here.
  const restart = () => {
    const ws = socket.current;
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ restart: true }));
    terminal.current?.focus();
  };
  return (
    <div className="shell" ref={box}>
      <button className="quiet shell-restart" onClick={restart} title="kill this shell and whatever it's running, and start a fresh one here">restart</button>
      <div className="shell-term" ref={host} />
      {narrow && <input className="shell-line" {...noFill} value={line} enterKeyHint="send" placeholder="paste or type a line — Enter runs it"
        onChange={(e) => setLine(e.target.value)} onKeyDown={enter} />}
    </div>
  );
}
