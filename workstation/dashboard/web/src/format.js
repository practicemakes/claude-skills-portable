export const GROUPS = [
  { status: 'blocked', label: 'Needs you' },
  { status: 'merged', label: 'Merged', hideEmpty: true },
  { status: 'done', label: 'Ready for review' },
  { status: 'working', label: 'Working', collapsed: true },
  { status: 'agents', label: 'Waiting on agents', hideEmpty: true },
  { status: 'unknown', label: 'Unknown', hideEmpty: true },
  { status: 'blank', label: 'Blank', collapsed: true },
];

// Groups split only on what a session did, never on a clock: a row moves when
// its status changes, not when its prompt cache cools (that is the badge's
// job). Blank is a parked session never sent a prompt — nothing to lose.
// Waiting on agents is a turn that ended with a subagent, background shell or
// Monitor still out: it reads done, but it will wake when they report, so it
// isn't ready for review yet (11% of replies went to one, 2026-10-11→17).
// Re-judge these against ~/.local/state/walter/transitions.jsonl.
const outstanding = (r) => (r.agents || []).some((a) => a.running) || (r.background || []).length > 0;
// An orchestrator between its peers' reports waits on them the same way: it
// wakes when one messages it. In Ready it held its working fleet there with it.
// So does a peer that has handed its next step to its lead (fleet.js waitsOnLead),
// and one whose PR a lander holds: the lander's row carries its Merge and ask.
const awaiting = (r) => outstanding(r) || (r.fleet?.working ?? 0) > 0 || !!r.awaitsLead || !!r.awaitsLander;
// Stale: settled and untouched 8h+, so the next turn re-bills a cold context
// against files that have moved on; a handoff then a fresh session is cheaper
// and reads what's there now. Not pinned, not a live orchestrator mid-epic, not one
// you haven't read, not one with work still out. server.js's isStale mirrors it.
export const STALE_MS = 8 * 3600 * 1000;
// What Hand off may take at all: settled, with nothing out; Parked's takes any of these.
export const canHandOff = (r) => (r.status === 'done' || r.status === 'idle') && !r.blank && !r.pinned && !(r.orchestrator && !r.parked)
  && !outstanding(r) && !r.handingOff;
export const staleOf = (r, now) => canHandOff(r) && !r.unseen && now - r.since > STALE_MS;
// Its work landed: settled, its PR merged, nothing else open or still out.
// Not an orchestrator, whose own PR merging is one step of many. These sit in
// Merged, under Needs you: nothing to read, one Stop merged clears them all.
/** @param {import('../../types').Row} r */
export const finished = (r) => (r.status === 'idle' || r.status === 'done') && r.pr?.prState === 'MERGED' && !r.orchestrator
  && !(r.morePrs || []).length && !outstanding(r);
export const groupOf = (r) => (r.status === 'idle' && r.blank ? 'blank'
  : finished(r) ? 'merged'
  // A peer whose PR a lander holds folds under the lander even when its last
  // reply asks something: the lander's row carries the PR's go-ahead. On 11-19
  // acme-949's "Say if you want a follow-up ticket" pulled it into Needs you
  // while its queue-mates folded, so landing rows split for no reason you'd see.
  : (r.status === 'done' || r.status === 'idle') && r.awaitsLander && !r.orchestrator && !r.lander ? 'agents'
  // So does a peer whose PR its asking lead offers to merge (server.js
  // mergesViaLead), whatever its own reply says: the lead's row has the Merge.
  : (r.status === 'done' || r.status === 'idle') && r.mergesViaLead && !r.orchestrator ? 'agents'
  // A settled orchestrator whose reply asks you something: its ask is the
  // fleet's next step, so it goes where asks go, not behind every reply.
  : (r.status === 'done' || r.status === 'idle') && r.asks ? 'blocked'
  // Otherwise an orchestrator steps out of the queue while it has peers: it
  // waits on them, even with none at work, since then they wait on you and
  // its report holds nothing their rows don't. 31 of the 49 bounces between an
  // orchestrator and its own peers 10-17..19 had both in Ready. Its "Later:" errand comes to
  // Needs you once no peer is at work.
  : (r.status === 'done' || r.status === 'idle') && r.orchestrator && r.later && !r.fleet?.working ? 'blocked'
  : (r.status === 'done' || r.status === 'idle') && (awaiting(r) || (r.orchestrator && r.fleet)) ? 'agents'
  // Idle (its pane visited in Herdr) is still to cycle through, not set aside:
  // setting aside is Park's job. It joins Ready behind the unvisited ones
  // (order). Idle opened 6 of 142 list picks on 10-17.
  : r.status === 'idle' ? 'done' : r.status);

// Within a group: by project, in the project list's order, then oldest session
// first. Neither changes while a session lives, so rows hold their places.
// Needs you and Ready for review are queues instead: longest waiting first, a
// new arrival joining at the foot. `since` only moves when the status does, so
// these rows hold their places too. By project, Ready read as a wall of one
// project's rows with the one that had waited longest wherever its project fell
// (2026-10-17: 46% of picks came in hunts of 2+ inside a minute).
// A blocked orchestrator leads Needs you: answering it unblocks a wave. In
// Ready it waits its turn like the rest: done, it is mostly between its peers'
// reports (2026-10-18: at Ready's head it was opened 24 times and skipped past
// 78, which was 78 of the 82 Ready picks that weren't the head).
// Only while its peers wait on it, though: one asking with a peer still working
// goes behind the other asks, since answering the peers is what moves the
// fleet. On 10-23 ACME-585's, asking to delete six Jira links with a peer at
// work, led Needs you and was passed over 5 times, opened 3; queued by its
// wait, it was still the oldest ask and was passed over 3 more times in as
// many minutes for peers' questions.
const QUEUES = new Set(['blocked', 'done']);
export function order(rows, spaces, group) {
  const at = new Map((spaces || []).map((s, i) => [s.label, i]));
  const idx = (r) => at.get(r.space) ?? Infinity;
  const queue = QUEUES.has(group);
  // A "Later:" errand is never the fleet's next step: it goes behind the asks.
  // One with no peers yet, asking to start its first wave, goes behind every
  // fleet already out: on 10-23 orchestrate-rmm-321's "say go" led Needs you
  // and was passed over 11 times in an hour for nw-orch and its peers.
  const leads = (r) => (group !== 'blocked' || !r.orchestrator ? 0
    : r.status === 'blocked' ? 1 : !r.fleet ? -2 : r.later || r.fleet.working ? -1 : 1);
  // In Ready, one you've looked at since it finished (opened here, or its pane
  // visited in Herdr) goes behind the rest, queued from the look: `since` is
  // its last activity, not the look, so by it alone it would sit at the head.
  // On 10-19 a read-and-left row held Ready's head 2h and was skipped past 53
  // times; without it the head took 86 of 171 picks.
  const visited = (r) => +(group === 'done' && (r.status === 'idle' || !r.unseen));
  const queued = (r) => (visited(r) ? Math.max(r.since ?? 0, r.looked ?? 0) : r.since ?? 0);
  return [...rows].sort((a, b) => (queue ? leads(b) - leads(a) || visited(a) - visited(b) || queued(a) - queued(b) : 0)
    || idx(a) - idx(b) || (a.started ?? 0) - (b.started ?? 0) || a.pane.localeCompare(b.pane));
}

export function ago(ms, now) {
  if (ms == null) return '';
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60); if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60); if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

// The statusline's ⟳ colours: turns only matter in proportion to context, so a
// long session over a small context stays green. Gates open when ctx is unknown.
// The legend (Help.jsx) quotes these.
export const TURNS_YELLOW = 30;
export const TURNS_RED = 75;
export const TURNS_WARM_CTX = 60_000;
export function turnBand(r) {
  const warm = r.ctx == null || r.ctx >= TURNS_WARM_CTX;
  const elevated = r.ctx == null || (r.ctxBand && r.ctxBand !== 'green');
  if (r.turns >= TURNS_RED && elevated) return 'red';
  if (r.turns >= TURNS_YELLOW && warm) return 'yellow';
  return 'green';
}

// What a session is working on, for anything that has to identify it in words:
// what it is assigned to (see assignment in triage.js), else its pane name.
export const topicOf = (r) => r.assignment || r.name;

export const k = (n) => n == null ? '' : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);
