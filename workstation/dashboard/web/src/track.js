import { QUERY, sends } from './narrow.js';

// Which controls get used, so the seldom-used ones can move behind a More…
// menu. One capture listener sees every click; nothing per component. A
// control's name is its data-track, else its text with numbers folded (#1249,
// Go to acme6 → "#N", "Go to acmeN"); its area is the nearest section below.
// Fire-and-forget to the server, which appends it to clicks.jsonl. A phone's
// clicks are flagged: its layout differs (icons, one row, the list behind the
// session), so its counts are read apart.
const AREAS = [
  ['.q.menu', 'menu'], ['.actions', 'actions'], ['.composer', 'composer'], ['.conversation', 'conversation'],
  ['.doc-start', 'doc-start'], ['.doc-pane', 'doc'], ['aside.pane h2', 'pane-title'], ['#spawn', 'spawn'],
  ['.ticket-row', 'jira'], ['.doc-row', 'docs'], ['.row.slot', 'slots'], ['.row', 'list'], ['header', 'header'],
];
// .toggle: a section heading that opens and shuts (Jira to do, Stopped, MCP servers).
const CONTROL = 'button, a, [data-track], .toggle';
const PHONE = window.matchMedia('(max-width: 760px)'); // narrow.js's breakpoint

function name(el) {
  if (el.dataset.track) return el.dataset.track;
  // A heading's name stops at its count, before any button it holds ("Jira to do · 12 refresh").
  if (el.matches('.toggle')) return `toggle ${(el.textContent || '').split(/\s*[·(—]/)[0].replace(/\s+/g, ' ').trim().slice(0, 30)}`;
  // A <Labels> button holds every state's text at once, for a steady width
  // ("ClearClearing…Confirm"): read only the one showing.
  const on = el.querySelector('.labels > :not(.off)') || el;
  const text = (on.textContent || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
  return text.replace(/\d+/g, 'N').slice(0, 40) || el.tagName.toLowerCase();
}

function area(el) {
  for (let n = el; n && n !== document.body; n = n.parentElement) {
    const hit = AREAS.find(([sel]) => n.matches(sel));
    if (hit) return hit[1];
  }
  return 'other';
}

// Which session row was picked, and from where: its section (the heading above
// it), its place in that section and in the whole list, and what the row said
// (age, cold, unseen, agents) — so the list's order can be judged by what gets
// picked from it, and a revival told from a glance. `seen` is what the list held
// at that moment, by section, so a pick reads against its alternatives.
function rowOf(el) {
  const row = el.closest('.list .row');
  if (!row) return undefined;
  const list = row.closest('.list');
  const rows = [...list.querySelectorAll(':scope > .row')];
  let section = 'none';
  for (let n = row.previousElementSibling; n; n = n.previousElementSibling) {
    if (n.tagName === 'H2') { section = (n.textContent || '').split(/\s*·/)[0].trim().toLowerCase().slice(0, 30); break; }
  }
  const sib = (dir) => { let i = 0; for (let n = row[dir]; n && n.tagName !== 'H2'; n = n[dir]) if (n.matches('.row')) i++; return i; };
  const seen = {};
  let cur = 'none';
  for (const n of list.children) {
    if (n.tagName === 'H2') cur = (n.textContent || '').split(/\s*·/)[0].trim().toLowerCase().slice(0, 30);
    else if (n.matches('.row')) seen[cur] = (seen[cur] || 0) + 1;
  }
  // The section's head, so a pick that skipped it reads against whether it had
  // been read: `at` counts the rows above, so the head is at 0.
  let head = row;
  for (let n = row.previousElementSibling; n && n.tagName !== 'H2'; n = n.previousElementSibling) if (n.matches('.row')) head = n;
  const d = row.dataset;
  return {
    head: head === row ? undefined : { session: head.dataset.session, unseen: head.dataset.unseen === 'true' || undefined },
    session: d.session, space: d.space, section, at: sib('previousElementSibling'), of: sib('previousElementSibling') + 1 + sib('nextElementSibling'),
    index: rows.indexOf(row), rows: rows.length, seen, idleMs: d.since ? Date.now() - Number(d.since) : undefined,
    cold: d.cold === 'true' || undefined, unseen: d.unseen === 'true' || undefined,
    agents: Number(d.agents) || undefined, bg: Number(d.bg) || undefined, ctx: Number(d.ctx) || undefined,
    open: row.classList.contains('open') || undefined, scrollY: Math.round(window.scrollY) || undefined,
    // A fleet's: an orchestrator, or a peer and its lead, to read bounces between them.
    orchestrator: d.orchestrator === 'true' || undefined, lead: d.lead || undefined,
  };
}

const beacon = (el, label) => {
  const status = el.closest('[data-status]')?.getAttribute('data-status') || undefined;
  // data-kind: what a copy copied, or the shape of the menu an answer went to.
  const kind = el.closest('[data-kind]')?.getAttribute('data-kind') || undefined;
  const body = JSON.stringify({ label, area: area(el), status, kind, phone: PHONE.matches || undefined, row: rowOf(el) });
  navigator.sendBeacon?.('/api/track', new Blob([body], { type: 'application/json' }));
};

// Something that wasn't a click but is read against clicks (a list settling).
export function trackEvent(label, area) {
  const body = JSON.stringify({ label, area, phone: PHONE.matches || undefined });
  navigator.sendBeacon?.('/api/track', new Blob([body], { type: 'application/json' }));
}

export function startTracking() {
  document.addEventListener('click', (e) => {
    const el = e.target instanceof Element && e.target.closest(CONTROL);
    if (!el || el.matches(':disabled')) return;
    beacon(el, name(el));
  }, true);
  // Enter sends too (spawn's Start, a typed answer, a rename), and in a textarea
  // (the composer, a review comment) whatever sends() says sends there, ⌘↵ apart
  // from ↵. A textarea's Enter that doesn't send is a new line, ⇧↵ apart from ↵,
  // so the ↩-sends trial shows who still reaches for ⌘ or Shift. Esc in the
  // composer is Cancel's interrupt.
  document.addEventListener('keydown', (e) => {
    const el = e.target;
    if (e.key === 'Escape' && el instanceof HTMLTextAreaElement && el.closest('.composer')) return beacon(el, '⎋ esc');
    if (e.key !== 'Enter' || e.isComposing || !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return;
    if (el instanceof HTMLTextAreaElement && !sends(e, window.matchMedia(QUERY).matches)) return beacon(el, e.shiftKey ? '⇧↵ newline' : '↵ newline');
    beacon(el, e.metaKey || e.ctrlKey ? '⌘↵ enter' : '↵ enter');
  }, true);
}
