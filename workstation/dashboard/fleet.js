'use strict';
// An orchestrator and the peers it leads: who is one, whose lead is whose, and
// whether a fleet is settled enough to end together.

// An orchestrator: a peer's brief names it by its peer tag or pane name, its
// own first prompt says it orchestrates (/orchestrate, or a handoff like
// rmm61-release-orchestrator), its title says so, or its last reply names peers.
// A name the label hook gives from a topic isn't one ("orchestrate-session-reuse-across-prs",
// "queue-clicks-and-orchestrator": sessions about orchestrating), unless it
// orchestrates a key; a title, which you set, may say orchestrator anywhere.
const KEYED = /orchestrat(?:e|es|ing)[\s_-]+[a-z][a-z0-9]*[\s_-]?\d+\b/i;
const ORCHESTRATES = new RegExp(`orchestrator|${KEYED.source}`, 'i');
// Only a prompt that starts one: a peer's brief ("Orchestrated by
// orchestrator") or a prompt about orchestrators isn't one.
const STARTS_ORCHESTRATING = /^\s*\/(orchestrate\b|handoffs continue \S*orchestrat)/i;
// Its lead's peer tag or pane name, less the punctuation a brief puts after it
// ("by acme-api-e6:"). A brief says "Orchestrated by", or "launched by
// orchestrator acme-be1", naming the lead's pane.
// A brief may also sit in a file the first prompt points at ("Read
// ~/.claude/plans/prc-peers/acme-778.md and follow it exactly", r.brief): on
// 11-03 prc-orch's nine peers were briefed that way, naming it as "the
// orchestrator session named prc-orch" and "SendMessage (to: prc-orch)", and
// it led no one.
const LEAD = /(?:Orchestrated by|launched by orchestrator|orchestrator session named|SendMessage \(to:) (\S+)/i;
const leadOf = (r) => (`${r.firstPrompt || ''}\n${r.brief || ''}`.match(LEAD) || [])[1]?.replace(/[^\w-]+$/, '');
// What a brief may call a session by.
const tagsOf = (r) => [r.peer, r.name].filter(Boolean);
// The orchestrator a successor took over from, as /orchestrate Step 8 starts
// it: "You succeed orchestrator northwind-bd." Briefs that name the one that
// stopped are its fleet. On 10-23 nw-orch's status lines named four of six:
// rmm-306 sat on its own at Ready's head, skipped 9 times, its decision also
// nw-orch's ask.
const succeedsOf = (r) => ((r.firstPrompt || '').match(/\bsucceeds? orchestrator (\S+)/i) || [])[1]?.replace(/[^\w-]+$/, '').toLowerCase();
// Its last reply ends on /orchestrate's status lines ("Waiting on: acme-457,
// acme-be1"), naming another live session by peer tag or pane name. An
// orchestrator refired to take over a fleet has nothing else to show it by.
const STATUS_LINE = /^(?:Waiting on|Clear):[ \t]*(.+)$/gim;
const statusNames = (r) => new Set([...(r.lastText || '').matchAll(STATUS_LINE)]
  .flatMap((m) => m[1].split(/[\s,;]+/)).map((n) => n.replace(/[`*]/g, '').toLowerCase()).filter(Boolean));
const listsPeers = (r, rows) => {
  const names = statusNames(r);
  return names.size > 0 && rows.some((o) => o !== r && tagsOf(o).some((t) => names.has(t.toLowerCase())));
};
// What a settled orchestrator's reply asks of you. /orchestrate's Step 7 ends
// a status message with an "Ask:" line, which is the ask as written. Without
// one, the last ask phrase in the reply's prose (code and quotes skipped),
// a status table's row that waits on you, or the question its last paragraph
// ends on. acme-be's waited 2.5h on
// "I'm still waiting for your go-ahead to clear wW:p1…" filed in Ready, and
// on 10-20 five of its asks ("Say `merge #388` to send the go-ahead.") sat
// mid-report above a status table, where the last paragraph never saw them.
const ASK = /\b(?:your (?:typed |explicit )?go-ahead|a go-ahead|go-ahead from you|go-ahead needed|waiting (?:for|on) (?:you\b|your)|needs? you to|(?:still )?yours to decide|still yours\b|want me to|should I|shall I|ok(?:ay)? to (?:go|proceed)|your call|needs? your (?:decision|answer|ok))|^say ["“]?\S/i;
// Emphasis marks, not the underscores inside USER_DATA_PURGE.
const MARKS = /[*`]|(?<!\w)_|_(?!\w)/g;
const ASK_LINE = /^[ \t>*_]*Ask:[ \t*_]*(\S.*)$/im;
// "Later:" is an ask that can wait for the peers: an errand, not the fleet's
// next step. ACME-585's "delete six Jira links" (10-23), asked while acme-534
// worked, led Needs you and was passed over 7 times. Said so, it isn't an ask
// now, and the prose isn't searched for one: the reply said what it needs and
// when (format.js groupOf brings it to Needs you once no peer is at work).
const LATER_LINE = /^[ \t>*_]*Later:[ \t*_]*(\S.*)$/im;
const laterOf = (text) => ((text || '').match(LATER_LINE)?.[1] || '').replace(MARKS, '').trim().slice(0, 200) || null;
const sentencesOf = (para) => para.replace(MARKS, '').split(/(?<=[.?!])\s+/).map((s) => s.trim()).filter(Boolean);
function askOf(text) {
  const body = (text || '').replace(/(?:\n[ \t]*(?:Waiting on|Clear):[^\n]*)+\s*$/i, '').trim();
  const line = body.match(ASK_LINE);
  if (line) return line[1].replace(MARKS, '').trim().slice(0, 200) || null;
  if (LATER_LINE.test(body)) return null;
  const prose = body.replace(/^```[\s\S]*?^```[ \t]*$/gm, '').split(/\n[ \t]*\n/)
    .map((p) => p.split('\n').filter((l) => !/^\s*(?:\||>)/.test(l)).join(' ').trim()).filter(Boolean);
  const asks = prose.flatMap(sentencesOf).filter((s) => ASK.test(s));
  if (asks.length) return asks[asks.length - 1].slice(0, 200);
  // A status table's row that waits on you ("| ACME-438 | #387 | merge-ready,
  // waiting on your `merge #387` |"), its cells as the gist.
  const row = body.split('\n').filter((l) => /^\s*\|/.test(l) && ASK.test(l.replace(MARKS, ''))).pop();
  if (row) return row.replace(MARKS, '').split('|').map((c) => c.trim()).filter((c) => c && c !== '—').join(' · ').slice(0, 200);
  const q = sentencesOf(prose[prose.length - 1] || '').pop();
  return q && /\?$/.test(q) ? q.slice(0, 200) : null;
}
// The PRs an ask puts at the merge gate: each "merge #N" it says, and a list
// after one ("merge #622, #625"). /orchestrate's Ask line reads 'say "merge
// #388"' or 'say "merge #1377" and/or "merge #1378"'. A PR its peer calls
// ready but the ask doesn't name is still waiting on something (a final
// review): on 11-28 orch5's Merge offered #625, review pending, beside #622.
const MERGE_ASK = /\bmerge\s+[`"']?#\d+(?:[`"']?\s*(?:,|&|\band\/or\b|\band\b|\bor\b)\s*[`"']?#\d+)*/gi;
const gateOf = (ask) => [...new Set([...(ask || '').matchAll(MERGE_ASK)]
  .flatMap((m) => [...m[0].matchAll(/#(\d+)/g)].map((n) => Number(n[1]))))];
// A settled peer whose reply hands the next step to its lead ("Next:
// acme-api-84 clears this session and re-briefs it", "stays stopped
// until the orchestrator clears it") waits on it, not on you. Not when it also
// waits on your go-ahead: acme-473's "Next: acme-api-84 relays the merge
// decision; merge only on your typed go-ahead" was yours, typed in its pane.
function waitsOnLead(text, leadTags) {
  if (askOf(text)) return false;
  const lead = [...(leadTags || []).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), 'orchestrator', 'lead'].join('|');
  const t = (text || '').replace(/[*_`]/g, '');
  return new RegExp(`^\\s*Next:?\\s.*\\b(?:${lead})\\b`, 'im').test(t)
    || new RegExp(`\\buntil (?:the |my )?(?:${lead})\\b|\\bwait(?:ing|s)? (?:on|for) (?:the |my )?(?:${lead})\\b`, 'i').test(t);
}
// The peers whose lead (set in state()) is this orchestrator.
const fleetOf = (lead, rows) => rows.filter((p) => p.lead?.pane === lead.pane);
function orchestrators(rows) {
  const by = new Set(rows.map(leadOf).filter(Boolean));
  return new Set(rows.filter((r) => tagsOf(r).some((t) => by.has(t))
    || STARTS_ORCHESTRATING.test(r.firstPrompt || '') || KEYED.test(r.name || '') || ORCHESTRATES.test(r.customTitle || '')
    || (r.named && (r.named.clear.length || r.named.waiting.length)) || listsPeers(r, rows) || !!succeedsOf(r)).map((r) => r.pane));
}
// The lander a successor took over from, as /land Step 5 and Walter's Swap
// lander start it: "You succeed lander fe-lander."
const succeedsLanderOf = (r) => ((r.firstPrompt || '').match(/\bsucceeds? lander (\S+)/i) || [])[1]?.replace(/[^\w-]+$/, '').toLowerCase();
// An orchestrator's last line once its successor has its fleet (/orchestrate
// Step 8): the broadcast goes out first, so this line means nothing is left.
const SUCCEEDED_BY = /\bSucceeded by ([\w-]+)/gi;
/**
 * Sessions a successor has taken over from, for Walter to close: a lander
 * once its successor is the live one (the state file names it), an
 * orchestrator once its last reply says "Succeeded by <successor>". Only one
 * that started as a lander, or one the successor names in turn, and never the
 * successor itself; whether it has settled is the caller's.
 * @param {any[]} rows @param {Set<string>} liveLanders panes @param {Set<string>} leads panes
 * @returns {{ row: any, by: any, kind: 'lander' | 'orchestrator' }[]}
 */
function predecessors(rows, liveLanders, leads) {
  const named = (r, n) => tagsOf(r).some((t) => t.toLowerCase() === n);
  const out = [];
  for (const s of rows) {
    const lander = liveLanders.has(s.pane) && succeedsLanderOf(s);
    const orch = !lander && leads.has(s.pane) && succeedsOf(s);
    const name = lander || orch;
    if (!name) continue;
    const old = rows.find((o) => o !== s && named(o, name));
    if (!old) continue;
    if (lander && /^\s*\/land\b/i.test(old.firstPrompt || '')) out.push({ row: old, by: s, kind: 'lander' });
    const said = [...(old.lastText || '').matchAll(SUCCEEDED_BY)].map((m) => m[1].toLowerCase());
    if (orch && said.some((n) => named(s, n))) out.push({ row: old, by: s, kind: 'orchestrator' });
  }
  return out;
}
// Too busy to end: mid-turn, asking, a subagent out, or a handoff underway.
// herdr-spaces.py _settled refuses a stop on the first three anyway.
const busyOf = (r, handingOff) => r.status === 'working' || r.status === 'blocked'
  || (r.agents || []).some((a) => a.running) || !!handingOff?.has(r.pane);

module.exports = { leadOf, tagsOf, succeedsOf, succeedsLanderOf, predecessors, statusNames, askOf, gateOf, laterOf, waitsOnLead, fleetOf, orchestrators, busyOf };
