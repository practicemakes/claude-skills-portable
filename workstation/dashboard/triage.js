'use strict';
// Pure pieces of the Walter dashboard: read a transcript tail, describe what a
// session is waiting on, and rank sessions. No Herdr or HTTP in here, so it is
// testable against fixture text.

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

// Enough for the last few turns of even a tool-heavy session. The transcript
// itself can be tens of MB; only the tail is ever read.
const TAIL_BYTES = 512 * 1024;
// Claude Code writes 1h prompt-cache entries (`ephemeral_1h_input_tokens`).
const CACHE_TTL_MS = 60 * 60 * 1000;
const CACHE_WARN_MS = 10 * 60 * 1000;
const CACHE_WARN_CTX = 100_000;

const TIER = { blocked: 0, done: 1, unknown: 2, idle: 3, working: 4 };

function readTail(file, bytes = TAIL_BYTES) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString('utf8');
    // A mid-file start lands inside a line; drop the fragment.
    return start > 0 ? text.slice(text.indexOf('\n') + 1) : text;
  } finally {
    fs.closeSync(fd);
  }
}

// A Bash call that opens a PR: `gh pr create`, or bin/iterate-tail's ship, which
// runs gh from Python and prints `SHIPPED <repo>#N <url>`. Claude Code writes a
// pr-link only for the former, so from 11-20 every /iterate row had no PR.
const OPENS_PR = /\bgh pr create\b|\biterate-tail ship\b/;
const PR_REF = /(?:\/[\w-]*iterate\s+|\bPR\s*#?|\/pull\/)(\d{2,6})\b/gi;

function parseTranscript(text) {
  const out = {
    title: null, customTitle: null, pr: null, prRef: null, lastPrompt: null, lastText: null, queueAt: null,
    lastAssistantAt: null, promptAt: null, directPromptAt: null, ctx: null, pending: null, model: null, branch: null, gitCwd: null,
  };
  const open = new Map(); // tool_use id -> { tool, input }, deleted on its result
  const handed = new Set(); // PR numbers a SendMessage passed to another session
  const prs = new Map(); // url -> every PR this session linked, in order
  // Background shells and Monitors still out: launched, no task-notification
  // naming their tool use yet. A session that looks done will wake on one.
  const bg = new Map(); // tool_use id -> { tool, what, at }

  for (const line of text.split('\n')) {
    if (!line) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.isSidechain) continue;
    // Claude Code stamps each entry with the branch it ran on and where.
    if (e.gitBranch) { out.branch = e.gitBranch; out.gitCwd = e.cwd || out.gitCwd; }
    if (line.includes('<tool-use-id>')) for (const m of line.matchAll(/<tool-use-id>(toolu_\w+)<\/tool-use-id>/g)) bg.delete(m[1]);

    switch (e.type) {
      case 'ai-title': out.title = e.aiTitle; break;
      case 'custom-title': out.customTitle = e.customTitle; break;
      case 'pr-link':
        out.pr = { number: e.prNumber, url: e.prUrl, repo: e.prRepository };
        prs.delete(e.prUrl); prs.set(e.prUrl, out.pr);
        break;
      case 'last-prompt': out.lastPrompt = e.lastPrompt; break;
      // A reply typed mid-turn moves nothing else until the turn takes it.
      case 'queue-operation': out.queueAt = e.timestamp || out.queueAt; break;
      case 'assistant': {
        const m = e.message || {};
        out.lastAssistantAt = e.timestamp || out.lastAssistantAt;
        // An API error is written as a `<synthetic>` model; it ran no model.
        if (m.model && m.model !== '<synthetic>') out.model = m.model;
        const u = m.usage;
        if (u) out.ctx = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
        for (const c of m.content || []) {
          if (c.type === 'text' && c.text && c.text.trim()) out.lastText = c.text;
          else if (c.type === 'tool_use') {
            open.set(c.id, { tool: c.name, input: c.input || {} });
            if (c.name === 'Monitor' || (c.name === 'Bash' && c.input && c.input.run_in_background)) {
              bg.set(c.id, { tool: c.name, what: String(c.input.description || c.input.command || '').slice(0, 100), at: e.timestamp || null });
            }
            if (c.name === 'SendMessage') {
              const msg = (c.input || {}).message;
              // Only a message that sets the peer to work the PR hands it over:
              // an iterate command with its ticket or PR (`/nw-iterate 1278`).
              // A peer reporting back on its own PR ("MERGE-READY: PR #1337",
              // "owned by this /nw-iterate session") keeps it: counting those
              // dropped the PR, its CI and its Merge button from both rmm61
              // smoke peers. The command opens a line or follows "run", as a
              // hand-off is written: otherwise it is a peer telling its lead
              // where the work resumes ("resume with /acme-iterate ACME-406"),
              // 152 of 156 in two weeks, and counting those dropped #454 from
              // acme-406.
              const said = String(typeof msg === 'string' ? msg : JSON.stringify(msg || ''));
              if (/(?:^|\n|\brun)\s*`?\/[\w-]*iterate\s+(?:[A-Z][A-Z0-9]+-\d+|#?\d+)\b/.test(said)) for (const m of said.matchAll(PR_REF)) handed.add(Number(m[1]));
            }
          }
        }
        break;
      }
      case 'user': {
        const c = e.message && e.message.content;
        // A prompt: typed, sent by Walter, a /command, or a peer's message (an
        // orchestrator's `herdr agent prompt` or SendMessage). Not a tool
        // result, and not a task-notification: that is the session's own
        // background work reporting back, not new work given to it.
        const said = typeof c === 'string' ? c
          : Array.isArray(c) && !c.some((b) => b.type === 'tool_result') ? c.filter((b) => b.type === 'text').map((b) => b.text).join(' ') : '';
        if (!e.isMeta && said && !said.includes('<task-notification>') && !said.startsWith('<local-command')) {
          out.promptAt = e.timestamp || out.promptAt;
          // Not a peer's SendMessage: to an orchestrator, that is a peer reporting back.
          if (!said.includes('<cross-session-message')) out.directPromptAt = e.timestamp || out.directPromptAt;
        }
        if (Array.isArray(c)) {
          for (const b of c) {
            if (b.type !== 'tool_result') continue;
            // Claude Code links only a PR opened in its own repo; the other
            // half of a pair, made from there, is only in `gh pr create`'s output.
            const call = open.get(b.tool_use_id);
            if (call && call.tool === 'Bash' && OPENS_PR.test(call.input.command || '')) {
              const text = typeof b.content === 'string' ? b.content : JSON.stringify(b.content || '');
              for (const m of text.matchAll(/https:\/\/github\.com\/([^/\s"]+\/[^/\s"]+)\/pull\/(\d+)/g)) {
                if (!prs.has(m[0])) prs.set(m[0], { number: Number(m[2]), url: m[0], repo: m[1] });
              }
            }
            open.delete(b.tool_use_id);
          }
        // A new prompt makes the previous reply stale: blank until Claude answers.
        // Tool results arrive as arrays; meta and command-output lines aren't prompts,
        // nor is a subagent's task-notification: an orchestrator's Ask: reply with a
        // hand-back after it (ACME-585, 10-22) lost its gist and its Needs-you slot.
        } else if (typeof c === 'string' && !e.isMeta && !c.startsWith('<local-command') && !c.includes('<task-notification>')) {
          out.lastText = null;
          // A PR it was pointed at, by `/acme-iterate 1247` or "PR #1250", for a
          // session that works a PR it didn't open (no pr-link of its own).
          const ref = [...c.matchAll(PR_REF)].pop();
          if (ref) out.prRef = Number(ref[1]);
        }
        break;
      }
    }
  }

  // A PR this session opened, then handed to another to see through, is that
  // one's: the orchestrator keeps its own name, ticket and PR. Claude Code
  // writes the pr-link again later, so a handoff is for good.
  if (out.pr && handed.has(out.pr.number)) out.pr = null;
  if (out.prRef && handed.has(out.prRef)) out.prRef = null;
  out.prs = [...prs.values()].filter((p) => !handed.has(p.number));
  // No pr-link (iterate-tail opened it): the newest PR it opened is its PR.
  if (!out.pr && out.prs.length) out.pr = out.prs[out.prs.length - 1];
  out.handed = [...handed];
  out.background = [...bg.values()];

  const last = [...open.values()].pop();
  if (last) out.pending = describePending(last);
  return out;
}

function describePending({ tool, input }) {
  if (tool === 'AskUserQuestion') {
    return {
      kind: 'question',
      tool,
      questions: (input.questions || []).map((q) => ({
        question: q.question,
        header: q.header,
        multiSelect: !!q.multiSelect,
        options: (q.options || []).map((o) => ({ label: o.label, description: o.description, ...(o.preview ? { preview: o.preview } : {}) })),
      })),
    };
  }
  if (tool === 'ExitPlanMode') return { kind: 'plan', tool, detail: input.plan || '' };
  const detail = input.command || input.file_path || input.url || input.pattern || input.prompt
    || JSON.stringify(input).slice(0, 400);
  return { kind: 'permission', tool, detail: String(detail), description: input.description || null };
}

// A pending AskUserQuestion is not always in the transcript yet (seen live:
// written only once answered), so the rendered prompt is the fallback. Claude
// Code draws the question as a `│ `-prefixed line; else take the last `?` line.
function questionFromScreen(screen) {
  if (!screen) return null;
  const ls = screen.split('\n').map((l) => l.trim()).filter(Boolean);
  const boxed = ls.filter((l) => l.startsWith('│ ')).pop();
  if (boxed) return boxed.replace(/^│\s*/, '');
  return ls.filter((l) => l.endsWith('?')).pop() || null;
}

// The menu a blocked session is showing, read off the rendered prompt for the
// same reason: options are `N. label` lines, ❯ on the one under the cursor,
// each followed by its wrapped description indented under the label. A reply's
// own numbered list has none of a menu's marks, so only a run holding ❯ or
// checkboxes, or ended by the menu's key-hint footer, counts; the last one
// wins. Numbers past 9 are dropped: a digit key is how one is picked.
const OPTION = /^(\s*)(❯\s*)?(\d)\.\s+(?:\[(.)\]\s+)?(.+?)\s*$/;
const FOOTER = /Enter to (select|confirm)|Esc to cancel/;
const marked = (c) => c.options.some((o) => o.cursor || o.checked != null);
function menuFromScreen(screen) {
  if (!screen) return null;
  // A question with previews draws a box to the right of the options; cut it
  // off, and its lines past the last option, and the notes hint under it, so
  // none reads as a description. Its digits only move the cursor (seen live: a
  // click there sent nothing), so the menu says so for the arrows and Enter.
  let preview = false;
  // The box holds the cursor option's preview, its markdown already drawn (a
  // fence's code as bare lines). Kept, since the transcript may not have the
  // question yet: a command in it is still one to run (11-05).
  const raw = screen.split('\n');
  const at = raw.findLastIndex((l) => /\S\s{2,}┌/.test(l));
  const col = at < 0 ? -1 : raw[at].indexOf('┌');
  const box = [];
  for (let k = at + 1; at >= 0 && k < raw.length; k++) {
    const inner = raw[k].slice(col).match(/^│ ?(.*?)\s*│\s*$/);
    if (!inner) break;
    box.push(inner[1]);
  }
  const shown = box.join('\n').replace(/^\n+|\s+$/g, '') || null;
  const ls = raw.map((l) => {
    const cut = l.replace(/(\S)\s{2,}[┌┐│├┤└┘].*$/, '$1').replace(/^\s{12,}([┌┐│├┤└┘].*|Notes: press n to add notes)$/, '');
    if (cut !== l) preview = true;
    return cut;
  });
  let menu = null;
  let cur = null;
  // A short pane can cut a menu's top off, question and all: a run may start
  // past 1 while nothing but a cut-off description sits above it.
  let top = true;
  ls.forEach((line, i) => {
    const m = line.match(OPTION);
    const n = m ? Number(m[3]) : 0;
    if (!m && !/^\s*$/.test(line) && !/^\s{4,}\S/.test(line)) top = false;
    const next = cur && cur.options.length ? cur.options[cur.options.length - 1].n + 1 : 1;
    if (m && (n === 1 || (top && !cur))) {
      cur = { start: i, options: [] };
    } else if (!(m && cur && n === next)) {
      // A separator or blank sits inside a menu; deeper indent continues the
      // last option's description; anything else ends the run.
      const last = cur && cur.options[cur.options.length - 1];
      // A multi-select's Next sits under its options, cursor and all. Without a
      // tab bar it is the only way to send the ticks, so the menu keeps where.
      const done = line.match(/^\s*(❯\s*)?(Next|Submit)$/);
      if (cur && done) { cur.listSubmit = { label: done[2], after: last ? last.n : 0, cursor: !!done[1] }; return; }
      if (!cur || /^\s*(─+)?\s*$/.test(line)) return;
      if (last && !m && /^\s{4,}\S/.test(line)) { last.description = `${last.description ? `${last.description} ` : ''}${line.trim()}`; return; }
      if (marked(cur) || FOOTER.test(line)) menu = cur;
      cur = null;
      return;
    }
    top = false;
    cur.options.push({ n, label: m[5], description: null, cursor: !!m[2], checked: m[4] == null ? null : m[4] !== ' ' });
  });
  if (cur && marked(cur)) menu = cur;
  if (!menu) return null;
  // The question is the text block right above the options, wrapped to the
  // pane's width, so its lines join back into one; a blank line, a rule or the
  // tab bar ends it. Several questions put a tab bar above: ☐ open, ☒ answered,
  // ✔ the Submit step, which isn't a question.
  const above = ls.slice(0, menu.start).map((l) => l.replace(/^\s*│?\s*/, '').trim());
  let j = above.length - 1;
  while (j >= 0 && !above[j]) j--;
  const q = [];
  // A picker's top edge is a ▔ rule.
  for (; j >= 0 && q.length < 12 && above[j] && !/^[─▔]+$/.test(above[j]) && !TAB_BAR.test(above[j]); j--) q.unshift(above[j]);
  const bar = above.slice(Math.max(0, j - 2), j + 1).reverse().find((l) => TAB_BAR.test(l));
  const tabs = bar ? [...bar.matchAll(/([☐☒✔])\s*(.+?)\s*(?=[☐☒✔→]|$)/g)].filter((t) => t[1] !== '✔').map((t) => ({ label: t[2], done: t[1] === '☒' })) : [];
  // Cut off at the top, what's above is a description's tail, not the question.
  const cut = menu.options[0].n !== 1;
  // The Submit step is reached with →, past the last question; nothing on the
  // question itself says so, so the menu carries it for a button.
  const submit = !cut && !!bar && bar.includes('✔');
  // The question ran off the top of the screen: what's left is its tail. The
  // transcript has none of it while it's open, so say so rather than pass a
  // half sentence off as the question.
  const clipped = !cut && j < 0 && q.length > 0;
  return { question: cut ? null : q.join(' ') || null, clipped, tabs: cut ? [] : tabs, submit, listSubmit: menu.listSubmit || null, preview, shown, options: menu.options };
}
const TAB_BAR = /^←.*[☐☒✔].*→$/;

// Claude Code's first launch in a folder stops on "is this a project you
// trust?", a menu with no digits, so menuFromScreen passes it by and the row
// is left with raw keys. Its cursor starts on No, exit, so the keys that trust
// it depend on where the cursor sits.
function trustFromScreen(screen) {
  if (!screen) return null;
  const ls = screen.split('\n').map((l) => l.trim());
  const yes = ls.findIndex((l) => /^(❯\s*)?Yes, I trust this folder$/.test(l));
  const at = ls.lastIndexOf('Accessing workspace:', yes);
  if (yes < 0 || at < 0) return null;
  return {
    folder: ls.slice(at + 1).find(Boolean) || null,
    keys: ls[yes].startsWith('❯') ? ['enter'] : ['down', 'enter'],
  };
}

// While an AskUserQuestion is open, Claude Code has written none of that reply
// to the transcript (seen live: not its text, not the question), so History
// ends a step short of what the question is about. The screen has it: the
// reply's `⏺ ` text sits between the last prompt or tool call and the rule
// over the question. Wrapped to the pane's width; markdown rejoins the lines.
function tailFromScreen(screen) {
  if (!screen) return null;
  const ls = screen.split('\n');
  const first = ls.findLastIndex((l) => { const m = l.match(OPTION); return m && m[3] === '1'; });
  const rule = ls.findLastIndex((l, i) => i < first && /^\s*─{10,}\s*$/.test(l));
  if (first < 0 || rule < 0) return null;
  let i = rule - 1;
  // Your prompt, a tool's output, a tool call, or the banner: the transcript has those.
  // So do tool calls drawn folded (`Ran 3 shell commands`), a subagent's finish and
  // its message: read as reply, they put text from before them above the question.
  while (i >= 0 && !/^❯ |^\s+⎿|^⏺ [\w.:-]+\(|^⏺ Agent "|^› |^ {2}(?:Ran|Read|Searched|Edited|Wrote|Listed|Fetched|Called|Updated|Created) \d+ \w|^\s*─{10,}\s*$/.test(ls[i])) i--;
  // Your prompt's wrapped lines sit under its ❯ with no blank between; the reply starts at its first ⏺.
  const out = ls.slice(i + 1, rule);
  const top = out.findIndex((l) => l.startsWith('⏺ '));
  // A reply longer than the pane starts above its top, and a blocked pane can't
  // be read further back. What's left is still what the question is about:
  // ACME-611's review summary (10-23) left History with nothing above its question.
  const lead = out.findIndex((l) => l.trim());
  const from = i < 0 && lead >= 0 && lead !== top ? lead : top;
  if (from < 0) return null;
  const lines = out.slice(from).map((l) => l.replace(/^⏺ |^ {2}/, ''));
  // A markdown table reaches the screen already drawn in box characters, and
  // markdown would join its lines into one paragraph of │s (11-18). Fence each
  // drawn run so it keeps its lines.
  const box = (l) => /^\s*[┌├└│]/.test(l);
  const text = lines.flatMap((l, k) => {
    const open = box(l) && !box(lines[k - 1] ?? '');
    const close = box(l) && !box(lines[k + 1] ?? '');
    return [...(open ? ['```'] : []), l, ...(close ? ['```'] : [])];
  }).join('\n').trim();
  return text && from !== top ? `…${text}` : text || null;
}

// A model id as the statusline abbreviates it: family initial and version, so
// claude-opus-5-5 is O5.5. A dated id's date isn't the version.
function modelLabel(id) {
  const m = id && id.match(/^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?=-|\[|$)/);
  if (!m) return id || null;
  return `${m[1][0].toUpperCase()}${m[2]}${m[3] ? `.${m[3]}` : ''}`;
}

// Herdr's ANSI read as its plain read gives it: a cell's nbsp is a space and
// trailing blanks are trimmed. One read then serves the menu and the suggestion.
const CSI = /\x1b\[[0-9;?]*[A-Za-z]/g;
function plainScreen(ansi) {
  if (ansi == null) return null;
  return ansi.replace(CSI, '').replace(/\r/g, '').replace(/ /g, ' ').replace(/ +$/gm, '');
}

// A line as runs of text, each marked faint if drawn dim (SGR 2) or inverse
// (SGR 7, the cursor's cell). A 38/48 colour's own numbers aren't styles.
function faintRuns(line) {
  const runs = [];
  let dim = false;
  let inv = false;
  for (const p of line.split(/(\x1b\[[0-9;]*m)/)) {
    const m = p.match(/^\x1b\[([0-9;]*)m$/);
    if (!m) { if (p) runs.push({ text: p, faint: dim || inv }); continue; }
    const c = (m[1] || '0').split(';').map(Number);
    for (let k = 0; k < c.length; k++) {
      if (c[k] === 38 || c[k] === 48) k += c[k + 1] === 2 ? 4 : 2;
      else if (c[k] === 0) dim = inv = false;
      else if (c[k] === 2) dim = true;
      else if (c[k] === 22) dim = false;
      else if (c[k] === 7) inv = true;
      else if (c[k] === 27) inv = false;
    }
  }
  return runs;
}

// The reply Claude Code suggests next, drawn dim in the empty prompt box, where
// Tab takes it. The box is the screen's last ❯ line; text typed there isn't
// dim, and a fresh session's dim `Try "…"` is a placeholder, not a suggestion.
// A long one wraps onto dim lines below, down to the box's rule.
function suggestionFromScreen(ansi) {
  if (!ansi) return null;
  const ls = ansi.replace(/\r/g, '').split('\n');
  const at = ls.findLastIndex((l) => /^\s*❯/.test(l.replace(CSI, '')));
  if (at < 0) return null;
  const faintText = (runs) => {
    let text = '';
    for (const r of runs) { if (r.text.trim() && !r.faint) return null; text += r.text; }
    return text.replace(/ /g, ' ').trim();
  };
  const runs = faintRuns(ls[at]);
  const i = runs.findIndex((r) => r.text.includes('❯'));
  const parts = [faintText([{ ...runs[i], text: runs[i].text.slice(runs[i].text.indexOf('❯') + 1), faint: true }, ...runs.slice(i + 1)])];
  if (!parts[0] || !runs.slice(i + 1).some((r) => r.faint && r.text.trim())) return null;
  for (const line of ls.slice(at + 1)) {
    if (/^\s*(─|$)/.test(line.replace(CSI, '').replace(/ /g, ' '))) break;
    const more = faintText(faintRuns(line));
    if (!more) return null;
    parts.push(more);
  }
  const text = parts.join(' ');
  return /^Try ".*"$/.test(text) ? null : text;
}

// What sits unsent in the prompt box: the screen's last ❯ line and the lines it
// wraps onto, down to the box's rule. Plain text, so a dim suggestion reads as
// text too; '' is an empty box, null no box on screen.
function boxFromScreen(text) {
  if (!text) return null;
  const ls = text.replace(CSI, '').replace(/\r/g, '').split('\n');
  const at = ls.findLastIndex((l) => /^\s*❯/.test(l));
  if (at < 0) return null;
  const parts = [ls[at].replace(/^\s*❯/, '')];
  for (const line of ls.slice(at + 1)) {
    if (/^\s*(─|$)/.test(line.replace(/ /g, ' '))) break;
    parts.push(line);
  }
  return parts.join(' ').replace(/ /g, ' ').replace(/\s+/g, ' ').trim();
}

// The one line a collapsed row shows: the ask if blocked, else what it said last.
function summarize(row) {
  const p = row.pending;
  if (row.status === 'blocked' && p) {
    if (p.kind === 'question') return p.questions.map((q) => q.question).join(' / ');
    if (p.kind === 'plan') return 'Plan ready for approval';
    return `${p.tool}: ${p.description || p.detail}`;
  }
  if (row.status === 'blocked') return questionFromScreen(row.screen) || 'Waiting on a prompt';
  if (row.fresh) return 'No turns yet';
  const t = row.lastText || row.lastPrompt || '';
  // A Ready row shows it as the reply's gist, so it reads as text: a fence or
  // a table row says nothing, and heading, list and emphasis marks are noise.
  const line = t.split('\n').find((l) => l.trim() && !/^\s*(```|\|)/.test(l)) || '';
  return line.trim().replace(/^(#+|[-*>]|\d+\.)\s+/, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\*\*|__|`/g, '');
}

// The first thing a session was asked, from the head of its transcript. Hook
// attachments run to hundreds of KB before it. A prompt with an image arrives
// as blocks; its "[Image #1]" placeholder says nothing about the work.
// Commands that manage the session rather than give it work.
const PLUMBING = /^\/(clear|compact|resume|model|effort|fast|exit|login|logout|mcp|config|status|cost|help|context|permissions|hooks|memory|init)$/;
// The Herdr agent name for a free-text one, by herdr-session-label.py's rule:
// lowercase words joined by dashes, cut at a word inside 32 characters.
function slug(text, limit = 32) {
  // Herdr wants a letter first: 2026-04-05-stream-deck is stream-deck.
  let s = text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+|-+$/g, '');
  if (s.length > limit) {
    const cut = s.slice(0, limit + 1);
    s = cut.includes('-') ? cut.slice(0, cut.lastIndexOf('-')) : s.slice(0, limit);
  }
  return s.replace(/^-+|-+$/g, '');
}

// A spawn's name from the command it starts with, so the pane names the work
// from its first second: `/handoffs continue acme61-pass14-fix-round` is
// acme61-pass14-fix-round, `/acme-iterate ACME-266` is acme-266. A PR number is
// named for the PR's ticket when the caller found one (`ticketOf`), else
// iterate-1249. The label hook leaves a name it didn't give alone, so this
// one stays. Null for a bare command or plain text: the space's counter, then
// the hook, name it. A taken name gets -2, -3.
const VERBS = new Set(['continue', 'resume', 'resolve', 'start', 'claim', 'pick']);
function promptArg(prompt) {
  const m = (prompt || '').trim().match(/^\/(?:[\w-]+:)?([\w-]+)\s+(.*)$/s);
  if (!m) return null;
  const words = m[2].split(/\s+/);
  while (words.length && VERBS.has(words[0].toLowerCase())) words.shift();
  // A link names what it points at: a Jira browse URL its key, a GitHub PR its
  // number. `/orchestrate https://acme.atlassian.net/browse/ACME-585`
  // was https-acme-atlassian (10-21), with the key cut off.
  const link = (words[0] || '').match(/^https?:\/\/\S*?(?:\/browse\/([A-Z][A-Z0-9]+-\d+)|\/pull\/(\d+))/i);
  const arg = link ? link[1] || link[2] : (words[0] || '').replace(/^#/, '').replace(/[^\w-]+$/, '');
  if (!arg || arg.startsWith('(')) return null;
  return { cmd: m[1], arg, pr: /^\d+$/.test(arg) ? Number(arg) : null };
}
/** @param {string} prompt @param {Set<string>} [taken] @param {(pr: number) => string | null} [ticketOf] */
function nameFromPrompt(prompt, taken = new Set(), ticketOf = () => null) {
  const p = promptArg(prompt);
  if (!p) return null;
  const ticket = p.pr != null ? ticketOf(p.pr) : null;
  // An orchestrator isn't named like the peer it will spawn for its epic:
  // orchestrate-acme-585, which fleet.js reads as an orchestrator before it has peers.
  const lead = /^orchestrat/i.test(p.cmd) ? 'orchestrate-' : '';
  const base = ticket ? slug(lead + ticket) : p.pr != null ? slug(`${p.cmd}-${p.arg}`) : slug(lead + p.arg);
  if (!base) return null;
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) {
    const n = `${slug(base, 32 - String(i).length - 1)}-${i}`;
    if (!taken.has(n)) return n;
  }
}

function firstPromptIn(text) {
  for (const line of text.split('\n')) {
    if (!line.includes('"type":"user"')) continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.type !== 'user' || e.isMeta || e.isSidechain) continue;
    const c = e.message && e.message.content;
    const raw = typeof c === 'string' ? c
      : Array.isArray(c) && !c.some((b) => b.type === 'tool_result') ? c.filter((b) => b.type === 'text').map((b) => b.text).join(' ') : '';
    if (!raw || raw.startsWith('<local-command') || raw.includes('<task-notification>')) continue;
    // Another session's message reads as its sender and its text, not its envelope.
    const peer = raw.match(/<cross-session-message[^>]*from-name="([^"]*)"[^>]*>([\s\S]*?)(?:<\/cross-session-message>|$)/);
    if (peer) return `@${peer[1]}: ${peer[2].replace(/\s+/g, ' ').trim()}`;
    const cmd = raw.match(/<command-name>([^<]*)<\/command-name>/);
    if (cmd && PLUMBING.test(cmd[1])) continue;
    const args = (raw.match(/<command-args>([^<]*)<\/command-args>/) || [])[1];
    const t = cmd ? `${cmd[1]} ${args || ''}` : raw.replace(/\[Image #\d+\]/g, ' ');
    const out = t.replace(/\s+/g, ' ').trim();
    if (out) return out;
  }
  return null;
}

// What a session is assigned to, in a few words: the name you gave it with
// /rename (the dashboard's Rename sends one), else its ticket, else the branch
// of the worktree it runs in, else Claude Code's running title for the work,
// else its first prompt. Never the pane's name — that is set once and goes
// stale when the pane is restarted onto other work.
function assignment(row) {
  // A spawn's --name outlives a /clear onto the next ticket: acme-120's pane,
  // briefed onto ACME-121, kept the title acme-120 (2026-10-19).
  const stale = row.ticket && /^[a-z][a-z0-9]+-\d+$/i.test(row.customTitle || '')
    && row.customTitle.toUpperCase() !== row.ticket.toUpperCase();
  if (row.customTitle && !stale) return row.customTitle;
  if (row.ticket) return row.ticket;
  const wt = (row.cwd || '').match(/(?:-worktrees|\/\.?worktrees)\/([^/]+)/);
  if (wt) return wt[1];
  if (row.title && !/^claude( code)?$/i.test(row.title)) return row.title;
  return row.firstPrompt || '';
}

// Turns as the statusline's ⟳ counts them: one per non-sidechain assistant
// line. Plain substring tests, the same as its awk, so the two numbers agree.
function countTurns(text) {
  let n = 0;
  for (const line of text.split('\n')) {
    if (line.includes('"type":"assistant"') && !line.includes('"isSidechain":true')) n++;
  }
  return n;
}

function cacheInfo(lastAssistantAt, ctx, now) {
  if (!lastAssistantAt) return { expiresAt: null, cold: false, urgent: false };
  const expiresAt = Date.parse(lastAssistantAt) + CACHE_TTL_MS;
  const left = expiresAt - now;
  return {
    expiresAt,
    cold: left <= 0,
    urgent: left > 0 && left <= CACHE_WARN_MS && (ctx || 0) >= CACHE_WARN_CTX,
  };
}

function rank(rows) {
  return [...rows].sort((a, b) =>
    (TIER[a.status] ?? 9) - (TIER[b.status] ?? 9)
    || (b.cache.urgent - a.cache.urgent)
    || ((a.since ?? Infinity) - (b.since ?? Infinity)));
}

// One verdict for a PR's checks, from `gh pr checks --json bucket`: a failure
// outweighs anything still running, which outweighs passes. Skipped checks say
// nothing; a PR with none has no verdict.
function ciState(checks) {
  const b = new Set((checks || []).map((c) => c.bucket));
  if (b.has('fail') || b.has('cancel')) return 'fail';
  if (b.has('pending')) return 'pending';
  if (b.has('pass')) return 'pass';
  return null;
}

// The Jira moves a reply leaves to you: "I'd move RMM-221 to Code Complete",
// "haven't moved RMM-267 to In Progress". Not one already made ("moved X to"
// on its own reports it). The status runs to punctuation or a clause such as
// "after merging", and is at most three words.
const MOVE = /\b(?:move|(?:haven't|have not|didn't|did not) moved?)\s+\**([A-Z][A-Z0-9]+-\d+)\**\s+to\s+\**([A-Z][\w]*(?: [A-Z][\w]*){0,2})\**(?=$|[\s.,;:)!?—–-])/g;
function jiraMoves(text) {
  const out = [];
  for (const m of (text || '').matchAll(MOVE)) {
    if (!out.some((x) => x.key === m[1])) out.push({ key: m[1], status: m[2] });
  }
  return out;
}

// The conversations a Stop walked away from that you may want back — most
// often one an MCP login or an outage cut short. Newest first, one per
// conversation: a later entry for it (a resume, then a clear) or a live session
// on it settles it. A session never named is titled "Claude Code" and has
// nothing worth resuming. `log` is retired.jsonl, oldest first.
const RESUMABLE_MS = 3 * 24 * 3600 * 1000;
function resumable(log, live, spaces, now, max = 8) {
  const seen = new Set(live);
  const out = [];
  for (const e of [...log].reverse()) {
    const at = Date.parse(e.at);
    if (!(now - at < RESUMABLE_MS) || out.length >= max) break;
    if (!e.session || seen.has(e.session)) continue;
    seen.add(e.session);
    if (e.action !== 'stop' || !e.title || e.title === 'Claude Code') continue;
    const space = spaces.find((s) => s.cwds.includes(e.cwd));
    if (space) out.push({ session: e.session, name: e.name, title: e.title, cwd: e.cwd, space: space.label, at });
  }
  return out;
}

// Herdr sometimes drops a pane's session id (seen after a rejected tool call),
// which would make a long session read as freshly booted. Claude Code's own
// per-process record (~/.claude/sessions/<pid>.json) still has it. Pick the one
// running session in the pane's directory that no other pane claims — by the
// title the terminal shows, which is the transcript's ai-title, when the pane
// has one, since several sessions often share a directory.
function matchSession(agent, live, titleOf) {
  const here = live.filter((s) => s.cwd === agent.cwd);
  const title = agent.terminal_title_stripped;
  const hit = title ? here.filter((s) => titleOf(s.sessionId) === title) : here;
  return hit.length === 1 ? hit[0].sessionId : null;
}

// --- Conversation history, for the detail pane ---------------------------

const HISTORY_BYTES = 256 * 1024;
const HISTORY_ENTRIES = 60;
const MAX_PAGE_BYTES = 16 * HISTORY_BYTES;
const CLIP = 2000;

const clip = (t, n = CLIP) => (t.length > n ? `${t.slice(0, n)}… (${t.length - n} more chars)` : t);

// Bytes [start, end) of a transcript, cut back to whole lines, each with the
// byte offset it starts at: the offsets are what pages back through the file.
/** @param {string} file @param {{ before?: number, from?: number }} [opts] */
function readLines(file, { before, from } = {}, span = HISTORY_BYTES) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    let start; let end;
    if (from != null) { start = Math.min(Math.max(0, from), size); end = Math.min(size, start + 4 * HISTORY_BYTES); } else {
      end = Math.min(before ?? size, size); start = Math.max(0, end - span);
    }
    // A window that starts mid-file starts inside a line: back up to its start.
    // Skipping it instead dropped a prompt with an image pasted in, its base64
    // longer than the window, from the newest page, so its send never showed
    // as seen.
    if (start > 0 && from == null) {
      const chunk = Buffer.alloc(64 * 1024);
      let s = start;
      while (s > 0) {
        const n = Math.min(chunk.length, s);
        fs.readSync(fd, chunk, 0, n, s - n);
        const nl = chunk.lastIndexOf(10, n - 1);
        if (nl >= 0) { s = s - n + nl + 1; break; }
        s -= n;
      }
      start = s;
    }
    const buf = Buffer.alloc(end - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const lines = [];
    let at = 0;
    while (at < buf.length) {
      const nl = buf.indexOf(10, at);
      if (nl < 0) break; // an unterminated last line is still being written
      if (nl > at) lines.push({ offset: start + at, text: buf.toString('utf8', at, nl) });
      at = nl + 1;
    }
    // One image read's base64 can outrun the window, leaving it inside a single
    // line: no whole line, so paging back handed out the same offset forever
    // and Load earlier stalled there. Widen until a line fits.
    if (!lines.length && from == null && start > 0) return readLines(file, { before, from }, span * 2);
    return { lines, size };
  } finally {
    fs.closeSync(fd);
  }
}

// One line per tool call: what it acted on, not the whole input.
function toolLine(name, input) {
  const i = input || {};
  const base = (f) => String(f).split('/').pop();
  const what = i.description || i.command || (i.file_path && base(i.file_path)) || i.pattern || i.url
    || i.query || i.skill || (i.prompt && String(i.prompt).split('\n')[0]) || '';
  return String(what).replace(/\s+/g, ' ').slice(0, 160);
}

const resultText = (c) => (typeof c === 'string' ? c
  : Array.isArray(c) ? c.map((b) => (b.type === 'text' ? b.text : `[${b.type}]`)).join('\n') : '');

// Prompts, replies and tool calls, oldest first. A tool call carries its result
// once one is in the window. Sidechains (subagents) show only as their tool call.
// A prompt's text, whether a string or content blocks (a pasted image adds an
// image block beside its `[Image #1]` text).
const promptText = (p) => (typeof p === 'string' ? p
  : Array.isArray(p) ? p.filter((b) => b && b.type === 'text').map((b) => b.text).join('\n') : '');

function parseTurns(lines, { sidechain = false } = {}) {
  const out = [];
  const tools = new Map();
  // What's typed mid-turn waits in Claude Code's queue: an enqueue, then a
  // dequeue as the next turn takes it (oldest first; a user line follows) or a
  // remove as the running turn absorbs it (a queued_command attachment
  // follows, and no user line). Still waiting at the end, it shows as queued.
  const queue = [];
  for (const { offset, text } of lines) {
    let e;
    try { e = JSON.parse(text); } catch { continue; }
    // A subagent's own file is all sidechain; read as one, it's the turns.
    if ((e.isSidechain && !sidechain) || e.isMeta) continue;
    const at = e.timestamp || null;
    const content = e.message && e.message.content;
    if (e.type === 'queue-operation') {
      if (e.operation === 'enqueue') queue.push({ key: `${offset}:q`, kind: 'queued', at, text: promptText(e.content) });
      else if (e.operation === 'dequeue') queue.shift();
      else if (e.operation === 'remove') {
        const i = queue.findIndex((q) => q.text === promptText(e.content));
        queue.splice(i < 0 ? 0 : i, 1);
      }
    } else if (e.type === 'attachment' && e.attachment && e.attachment.type === 'queued_command') {
      const t = promptText(e.attachment.prompt);
      if (t.trim() && !t.startsWith('<')) out.push({ key: `${offset}:u`, kind: 'user', at, text: t });
    } else if (e.type === 'assistant') {
      (content || []).forEach((c, n) => {
        const key = `${offset}:${n}`;
        if (c.type === 'text' && c.text && c.text.trim()) out.push({ key, kind: 'assistant', at, text: c.text });
        else if (c.type === 'tool_use') {
          const t = { key, kind: 'tool', at, tool: c.name, line: toolLine(c.name, c.input), input: clip(JSON.stringify(c.input || {}, null, 2)), result: null, error: false };
          tools.set(c.id, t);
          out.push(t);
        }
      });
    } else if (e.type === 'user') {
      if (Array.isArray(content)) {
        for (const b of content) {
          if (b.type === 'tool_result' && tools.has(b.tool_use_id)) {
            const t = tools.get(b.tool_use_id);
            t.result = clip(resultText(b.content));
            t.error = !!b.is_error;
          } else if (b.type === 'text' && b.text && b.text.trim() && !b.text.startsWith('<')) {
            out.push({ key: `${offset}:u`, kind: 'user', at, text: b.text });
          }
        }
      } else if (typeof content === 'string' && content.trim()) {
        const cmd = content.match(/<command-name>([^<]*)<\/command-name>/);
        // A `!` shell command, written when it starts: shown as typed, so a
        // sent one is confirmed while it runs, not stuck at "sent".
        const bash = content.match(/^<bash-input>([\s\S]*)<\/bash-input>$/);
        // With its args, as typed: a /cmd sent from here is confirmed by it.
        const args = content.match(/<command-args>([^<]*)<\/command-args>/);
        if (cmd) out.push({ key: `${offset}:u`, kind: 'command', at, text: [cmd[1], args && args[1].trim()].filter(Boolean).join(' ') });
        else if (bash) out.push({ key: `${offset}:u`, kind: 'user', at, text: `!${bash[1]}` });
        else if (!content.startsWith('<')) out.push({ key: `${offset}:u`, kind: 'user', at, text: content });
      }
    }
  }
  return [...out, ...queue.filter((q) => q.text.trim() && !q.text.startsWith('<'))];
}

// A page of history. `before` pages back from a byte offset; `from` reads
// forward from one, for refreshing the newest page in place. `start` is the
// offset to pass as the next `before`, and the newest page's `from`.
// A forward read is capped, and an image read writes its whole base64 into the
// transcript, so a page opened a few images back can no longer reach the end:
// then it's the newest page, flagged `reset`, and earlier pages fill the gap.
// A pasted screenshot's base64 alone can fill most of a window, so a page back
// widens until it holds a page of entries: the reset after an image send showed
// two tool calls and Load earlier, the history collapsed under the reply box.
function history(file, opts = {}) {
  let { lines, size } = readLines(file, opts);
  let reset = false;
  if (opts.from != null && size - opts.from > 4 * HISTORY_BYTES) {
    opts = { ...opts, from: undefined };
    ({ lines, size } = readLines(file, opts));
    reset = true;
  }
  let entries = parseTurns(lines, { sidechain: !!opts.sidechain });
  for (let span = 2 * HISTORY_BYTES; opts.from == null && entries.length < HISTORY_ENTRIES
    && lines.length && lines[0].offset > 0 && span <= MAX_PAGE_BYTES; span *= 2) {
    ({ lines, size } = readLines(file, opts, span));
    entries = parseTurns(lines, { sidechain: !!opts.sidechain });
  }
  let start = lines.length ? lines[0].offset : (opts.from ?? opts.before ?? size);
  if (opts.from == null && entries.length > HISTORY_ENTRIES) {
    entries = entries.slice(-HISTORY_ENTRIES);
    start = Number(entries[0].key.split(':')[0]);
  }
  return { entries, start, more: start > 0, size, reset };
}

// A session's subagents, from the files Claude Code keeps beside its
// transcript: <session>/subagents/agent-<id>.jsonl, and a .meta.json with the
// description, type and model it was given. One runs until its parent hears
// back: a tool_result for a foreground one (a background one gets one at
// launch), the task-notification naming its tool use for a background one.
// A parent cleared or restarted never hears back, so one quiet past
// AGENT_QUIET_MS counts as stopped.
const AGENT_QUIET_MS = 15 * 60 * 1000;
const AGENTS_SHOWN = 20;
const doneScans = new Map(); // parent path -> { offset, results, notified }
function heardBack(file) {
  const scan = doneScans.get(file) || { offset: 0, results: new Set(), notified: new Set() };
  let size = 0;
  try { size = fs.statSync(file).size; } catch { return scan; }
  if (size < scan.offset) Object.assign(scan, { offset: 0, results: new Set(), notified: new Set() });
  if (size > scan.offset) {
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(size - scan.offset);
      fs.readSync(fd, buf, 0, buf.length, scan.offset);
      const end = buf.lastIndexOf(10);
      if (end >= 0) {
        const text = buf.toString('utf8', 0, end);
        for (const m of text.matchAll(/"tool_use_id":"(toolu_\w+)"/g)) scan.results.add(m[1]);
        for (const m of text.matchAll(/<tool-use-id>(toolu_\w+)<\/tool-use-id>/g)) scan.notified.add(m[1]);
        scan.offset += end + 1;
      }
    } finally { fs.closeSync(fd); }
  }
  doneScans.set(file, scan);
  return scan;
}

function subagents(file, now = Date.now()) {
  if (!file) return [];
  const dir = path.join(file.replace(/\.jsonl$/, ''), 'subagents');
  let names = [];
  try { names = fs.readdirSync(dir).filter((f) => /^agent-[\w-]+\.jsonl$/.test(f)); } catch { return []; }
  const heard = heardBack(file);
  const out = [];
  for (const f of names) {
    const id = f.slice('agent-'.length, -'.jsonl'.length);
    let st, meta = {};
    try { st = fs.statSync(path.join(dir, f)); } catch { continue; }
    try { meta = JSON.parse(fs.readFileSync(path.join(dir, `agent-${id}.meta.json`), 'utf8')); } catch { /* none written */ }
    const background = meta.requestShape === 'background';
    const back = meta.toolUseId && (background ? heard.notified : heard.results).has(meta.toolUseId);
    out.push({
      id,
      description: meta.description || null,
      type: meta.agentType || null,
      model: meta.model || null,
      background,
      running: !back && now - st.mtimeMs < AGENT_QUIET_MS,
      started: st.birthtimeMs || st.ctimeMs,
      updated: st.mtimeMs,
    });
  }
  return out.sort((a, b) => b.started - a.started).slice(0, AGENTS_SHOWN);
}

// The PRs a session's subagents opened with `gh pr create`, oldest first. An
// iterate run hands the PR to a subagent, and Claude Code writes no pr-link
// for that: the session's own transcript only ever runs `gh pr view` on it, and
// its branch reads as the main checkout's while the work sits in a worktree, so
// the row had no PR (acme-406 and #454, 2026-10-19). Re-read only on change.
const subPrCache = new Map(); // subagent path -> { mtimeMs, size, prs }
function subagentPrs(file) {
  if (!file) return [];
  const dir = path.join(file.replace(/\.jsonl$/, ''), 'subagents');
  let names = [];
  try { names = fs.readdirSync(dir).filter((f) => /^agent-[\w-]+\.jsonl$/.test(f)); } catch { return []; }
  const found = [];
  for (const f of names) {
    const p = path.join(dir, f);
    let st;
    try { st = fs.statSync(p); } catch { continue; }
    let c = subPrCache.get(p);
    if (!c || c.mtimeMs !== st.mtimeMs || c.size !== st.size) {
      c = { mtimeMs: st.mtimeMs, size: st.size, prs: prsCreatedIn(fs.readFileSync(p, 'utf8')) };
      subPrCache.set(p, c);
    }
    found.push(...c.prs);
  }
  return found.sort((a, b) => a.at - b.at);
}
function prsCreatedIn(text) {
  if (!text.includes('gh pr create') && !text.includes('iterate-tail')) return [];
  const creates = new Set();
  const out = [];
  for (const line of text.split('\n')) {
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    const c = e.message && e.message.content;
    if (!Array.isArray(c)) continue;
    for (const b of c) {
      if (b.type === 'tool_use' && b.name === 'Bash' && OPENS_PR.test((b.input && b.input.command) || '')) creates.add(b.id);
      if (b.type !== 'tool_result' || !creates.has(b.tool_use_id)) continue;
      const said = typeof b.content === 'string' ? b.content : JSON.stringify(b.content || '');
      for (const m of said.matchAll(/https:\/\/github\.com\/([^/\s"]+\/[^/\s"]+)\/pull\/(\d+)/g)) {
        out.push({ number: Number(m[2]), url: m[0], repo: m[1], at: Date.parse(e.timestamp) || 0 });
      }
    }
  }
  return out;
}
// A transcript's PRs with its subagents' added: the newest is the session's PR
// when it linked none of its own. A handed-off one stays the peer's.
function withSubagentPrs(t, subs) {
  const mine = subs.filter((p) => !(t.handed || []).includes(p.number)).map(({ at, ...p }) => p);
  if (!mine.length) return t;
  const prs = [...(t.prs || [])];
  for (const p of mine) if (!prs.some((x) => x.url === p.url)) prs.push(p);
  return { ...t, prs, pr: t.pr || mine[mine.length - 1] };
}

// The transcript a /clear or Restart replaced in the same pane: Claude Code
// starts a new one with nothing carried over, so a PR linked before the clear
// was lost to the row (acme-406's #454, 2026-10-19). It is the newest one in
// the same project folder under the same agent name, last written within
// CLEAR_GAP_MS before this one began. A hit is kept; a miss is retried a
// minute on, as the old file's last write can trail the new one's first.
const CLEAR_GAP_MS = 10 * 60 * 1000;
const AGENT_NAME = /"type":"agent-name","agentName":"([^"]+)"/g;
const predecessors = new Map(); // path -> { at, prev }
/** @param {string} p @param {'head' | 'tail'} end */
function nameAt(p, end) {
  let text = '';
  try {
    const fd = fs.openSync(p, 'r');
    const size = fs.fstatSync(fd).size;
    const n = Math.min(size, 256 * 1024);
    const buf = Buffer.alloc(n);
    fs.readSync(fd, buf, 0, n, end === 'head' ? 0 : size - n);
    fs.closeSync(fd);
    text = buf.toString('utf8');
  } catch { return null; }
  const names = [...text.matchAll(AGENT_NAME)].map((m) => m[1]);
  const started = (text.match(/"timestamp":"([^"]+)"/) || [])[1];
  return { name: end === 'head' ? names[0] : names.pop(), started: started ? Date.parse(started) : null };
}
function predecessor(file, now = Date.now()) {
  const c = predecessors.get(file);
  if (c && (c.prev || now - c.at < 60 * 1000)) return c.prev;
  let prev = null;
  const me = nameAt(file, 'head');
  if (me && me.name && me.started) {
    const dir = path.dirname(file);
    let best = 0;
    let names = [];
    try { names = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')); } catch { /* none */ }
    for (const f of names) {
      const p = path.join(dir, f);
      if (p === file) continue;
      let st;
      try { st = fs.statSync(p); } catch { continue; }
      if (st.mtimeMs > me.started + 60 * 1000 || me.started - st.mtimeMs > CLEAR_GAP_MS || st.mtimeMs <= best) continue;
      if ((nameAt(p, 'tail') || {}).name === me.name) { prev = p; best = st.mtimeMs; }
    }
  }
  predecessors.set(file, { at: now, prev });
  return prev;
}

// The MCP servers a session has loaded, from the deferred-tool deltas Claude
// Code writes as servers connect: `mcp__<server>__<tool>` names, folded in
// order. The deltas sit anywhere in a file that only grows, so each file is
// scanned once and then only from where the last scan stopped.
const MCP_CHUNK = 4 * 1024 * 1024;
const mcpScans = new Map(); // path -> { offset, tools, failed, pending }
function mcpServers(file) {
  const scan = mcpScans.get(file) || { offset: 0, tools: new Set(), failed: [], needsAuth: [], pending: [] };
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    if (size < scan.offset) Object.assign(scan, { offset: 0, tools: new Set(), failed: [], needsAuth: [], pending: [] });
    // Whole lines only, cut on the newline byte so a chunk never splits a
    // character; a line longer than the chunk widens the next read.
    let chunk = MCP_CHUNK;
    while (scan.offset < size) {
      const buf = Buffer.alloc(Math.min(chunk, size - scan.offset));
      fs.readSync(fd, buf, 0, buf.length, scan.offset);
      const end = buf.lastIndexOf(10);
      if (end < 0) {
        // An unterminated last line is still being written: leave it for next time.
        if (scan.offset + buf.length >= size) break;
        chunk *= 2; continue;
      }
      for (const line of buf.toString('utf8', 0, end).split('\n')) {
        if (!line.includes('"deferred_tools_delta"')) continue;
        let a;
        try { const o = JSON.parse(line); if (o.isSidechain) continue; a = o.attachment; } catch { continue; }
        if (a?.type !== 'deferred_tools_delta') continue;
        for (const n of [...(a.addedNames || []), ...(a.readdedNames || [])]) scan.tools.add(n);
        for (const n of a.removedNames || []) scan.tools.delete(n);
        // A failure is { name, errorCode, error } now; older transcripts have the bare name.
        scan.failed = (a.failedMcpServers || []).map((f) => (typeof f === 'string' ? { name: f } : { name: f.name, error: f.error || f.errorCode }));
        scan.needsAuth = (a.needsAuthMcpServers || []).map((f) => (typeof f === 'string' ? f : f.name));
        scan.pending = a.pendingMcpServers || [];
      }
      scan.offset += end + 1;
      chunk = MCP_CHUNK;
    }
  } finally {
    fs.closeSync(fd);
  }
  mcpScans.set(file, scan);
  const count = new Map();
  for (const t of scan.tools) {
    const m = t.match(/^mcp__(.+?)__./);
    if (m) count.set(m[1], (count.get(m[1]) || 0) + 1);
  }
  const servers = [...count].map(([name, tools]) => ({ name, tools })).sort((a, b) => a.name.localeCompare(b.name));
  return { servers, failed: scan.failed, needsAuth: scan.needsAuth, pending: scan.pending };
}

// The sessions an orchestrator's reply tells you to clear, and the ones it is
// still waiting on, by their peer names (acme-8e) — the only names it
// has, and not the ones on screen. Read in order: "clear"/"close" switches to
// clearing, "waiting"/"still running" to waiting, "keep" to neither, and a
// sentence end or a new paragraph back to neither — except under a heading
// that ends in a colon, whose list (bullets, or a code block one per line)
// keeps the heading's word until the list ends. A bare suffix ("d6", as in
// "acme-8e, d6, 5d") counts when a live peer has it and it sits in a list of
// names or in brackets ("(c9)"), so "be" or "10" in prose names nobody; when
// two peers have it, the project last named in the reply picks. A PR number
// ("#1293") names the peer whose PR it is. Walter has the last word: a peer
// whose PR is still open isn't cleared, whatever the reply says (held).
const NAMED_RE = /\b(?:(don'?t|do not|not yet)\s+)?(clear|close)\b|\b(waiting|wait|still (?:running|working)|in flight|in progress)\b|\b(keep|leave)\b|([A-Za-z0-9_.-]+)-([0-9a-f]{2})\b|\b([0-9a-f]{2})\b|(```)|(:[ \t]*\n)|(\n[ \t]*\n)|#(\d{2,6})\b|[.!?](?=\s|$)/gi;
// What may sit between two names of one list: commas, bullets, "and", "then".
const LIST_GAP = /^[\s,;&/*•-]*(?:(?:and|or|then)\b)?[\s,;&/*•-]*$/i;
function namedPeers(text, rows, self) {
  if (!text || !/\b(clear|close)\b/i.test(text)) return null;
  const others = rows.filter((r) => r.peer && r.pane !== self);
  const full = new Map(others.map((r) => [r.peer.toLowerCase(), r]));
  const bySuffix = new Map();
  for (const r of others) {
    const m = r.peer.match(/^(.+)-([0-9a-f]{2})$/i);
    if (m) bySuffix.set(m[2].toLowerCase(), [...(bySuffix.get(m[2].toLowerCase()) || []), { r, project: m[1].toLowerCase() }]);
  }
  const out = { clear: [], waiting: [] };
  const taken = new Set();
  let mode = null;
  let project = null;
  let held = null; // the word a list's heading set, kept for the whole list
  let fence = false;
  let listStart = false; // a heading's colon was just passed: its list may follow a blank line
  let lastName = -1; // where the last name ended, for a bare suffix listed after it
  const byPr = new Map(others.filter((r) => r.pr).map((r) => [r.pr.number, r]));
  for (const m of text.matchAll(NAMED_RE)) {
    if (m[2]) { mode = m[1] ? null : 'clear'; continue; }
    if (m[3]) { mode = 'waiting'; continue; }
    if (m[4]) { mode = null; continue; }
    if (m[8]) { fence = !fence; continue; }
    if (m[9]) { held = mode; listStart = true; continue; }
    if (m[10]) {
      if (fence || listStart) continue;
      mode = held = null;
      continue;
    }
    let row = null;
    if (m[5]) {
      row = full.get(`${m[5]}-${m[6]}`.toLowerCase()) || null;
      if (row) project = m[5].toLowerCase();
    } else if (m[7]) {
      const at = m.index;
      const listed = lastName >= 0 && LIST_GAP.test(text.slice(lastName, at));
      const bracketed = /[(`[]/.test(text[at - 1] || '') && /[)`\]]/.test(text[at + 2] || '');
      if (!listed && !bracketed) continue;
      const hits = bySuffix.get(m[7].toLowerCase()) || [];
      const pick = hits.length === 1 ? hits : hits.filter((h) => h.project === project);
      row = pick.length === 1 ? pick[0].r : null;
    } else if (m[11]) {
      row = byPr.get(Number(m[11])) || null;
    } else {
      // A sentence end: inside a heading's list, back to the heading's word.
      if (!fence) mode = held;
      continue;
    }
    listStart = false;
    lastName = m.index + m[0].length;
    if (!row || !mode || taken.has(row.pane)) continue;
    taken.add(row.pane);
    out[mode].push(row);
  }
  // Only what a Clear would do something to: not mid-turn, not already fresh,
  // and not a peer whose PR is still open, which the reply may have misread.
  const ref = (r) => ({ pane: r.pane, name: r.name, peer: r.peer });
  const ready = out.clear.filter((r) => (r.status === 'idle' || r.status === 'done') && !r.fresh);
  const clear = ready.filter((r) => !(r.pr && r.pr.prState === 'OPEN')).map(ref);
  const open = ready.filter((r) => r.pr && r.pr.prState === 'OPEN').map((r) => ({ ...ref(r), pr: r.pr.number }));
  return clear.length || open.length ? { clear, waiting: out.waiting.map(ref), held: open } : null;
}

// Where each MCP server a session could have comes from, for its directory —
// the scope that decides whether a session started in one repo has it at all.
// User and local scope live in ~/.claude.json (local keyed by the project's
// path), project scope in a .mcp.json from the directory up; on one name,
// local beats project beats user, as in Claude Code. Names are spelled as the
// tool prefix spells them: anything outside [A-Za-z0-9_-] becomes _.
const mcpToolName = (n) => n.replace(/[^A-Za-z0-9_-]/g, '_');
function mcpSources(cwd, home = os.homedir()) {
  const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
  const cfg = read(path.join(home, '.claude.json')) || {};
  const dirs = [];
  for (let d = cwd ? path.resolve(cwd) : ''; d && d !== path.dirname(d); d = path.dirname(d)) dirs.push(d);
  const src = new Map();
  const put = (servers, scope) => { for (const n of Object.keys(servers || {})) src.set(mcpToolName(n), scope); };
  put(cfg.mcpServers, 'user');
  for (const d of [...dirs].reverse()) put((read(path.join(d, '.mcp.json')) || {}).mcpServers, 'project');
  for (const d of [...dirs].reverse()) put(cfg.projects?.[d]?.mcpServers, 'local');
  return src;
}

// A session's loaded servers with their scope, and the ones configured for its
// directory that it doesn't have: switched off, never approved, or started in
// the other repo. claude.ai connectors and plugins have no file here; their
// prefix says which they are.
function withSources(m, src) {
  const scope = (n) => src.get(n) || (n.startsWith('claude_ai_') ? 'claude.ai' : n.startsWith('plugin_') ? 'plugin' : null);
  const seen = new Set([...m.servers.map((s) => s.name), ...[...m.failed.map((f) => f.name), ...(m.needsAuth || []), ...m.pending].map(mcpToolName)]);
  return {
    ...m,
    servers: m.servers.map((s) => ({ ...s, source: scope(s.name) })),
    missing: [...src].filter(([n]) => !seen.has(n)).map(([name, source]) => ({ name, source }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

// When its detection rules update from herdr.dev, Herdr re-detects every
// pane's agent and forgets which finished turns you haven't visited: done goes
// unknown, then idle, within seconds, and stays idle. Across that a done pane
// stays done, until a turn or question moves it, you move to it in Herdr
// (what clears done there), or another session starts in it. A blip past
// REDETECT_MS is Claude Code exiting, not a re-detection. `hold` is the pane's state between polls, null when none.
const REDETECT_MS = 15 * 1000;
function redetected(hold, { status, prev, focused, session, now }) {
  if (!hold && status === 'unknown' && prev === 'done') hold = { at: now, held: false, focused, session };
  // A different session in the pane (Claude Code restarted) is new, not finished.
  if (!hold || hold.session !== session) return { status, hold: null };
  const movedHere = focused && hold.focused !== focused;
  const keep = !movedHere && (hold.held ? status === 'idle'
    : (status === 'unknown' || status === 'idle') && now - hold.at < REDETECT_MS);
  if (!keep) return { status, hold: null };
  return { status: 'done', hold: { ...hold, held: hold.held || status === 'idle', focused } };
}

module.exports = {
  PR_REF, predecessor, subagentPrs, prsCreatedIn, withSubagentPrs, redetected, modelLabel, namedPeers, history, subagents, mcpServers, mcpSources, withSources, parseTurns, toolLine, countTurns, readTail, parseTranscript, describePending, menuFromScreen, trustFromScreen, tailFromScreen, plainScreen, suggestionFromScreen, boxFromScreen, summarize, firstPromptIn, assignment, slug, promptArg, nameFromPrompt, cacheInfo, rank, matchSession, ciState, resumable, jiraMoves, TIER };
