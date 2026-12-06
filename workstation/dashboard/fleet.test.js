'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { leadOf, succeedsOf, predecessors, fleetOf, orchestrators, busyOf, askOf, gateOf, laterOf, waitsOnLead } = require('./fleet');

test("the merge gate: the PRs an ask says to merge, and nothing it doesn't name", () => {
  assert.deepEqual(gateOf('say "merge #622"'), [622]);
  assert.deepEqual(gateOf('say "merge #629" to send the go-ahead'), [629]);
  assert.deepEqual(gateOf('say "merge #1377" and/or "merge #1378"'), [1377, 1378]);
  assert.deepEqual(gateOf('say `merge #622, #625`'), [622, 625]);
  assert.deepEqual(gateOf('#625 is waiting on its final review; say "merge #622"'), [622]);
  assert.deepEqual(gateOf('Should I spawn ACME-12 next?'), []);
  assert.deepEqual(gateOf(null), []);
});

const row = (pane, o = {}) => ({ pane, status: 'idle', ...o });

test("a brief's lead tag, less the punctuation after it", () => {
  assert.equal(leadOf(row('a', { firstPrompt: 'Orchestrated by acme-api-e6: fix the login' })), 'acme-api-e6');
  assert.equal(leadOf(row('a', { firstPrompt: 'fix the login' })), undefined);
  assert.equal(leadOf(row('a', { firstPrompt: '/acme-iterate ACME-593 — You are a dev peer launched by orchestrator acme-be1. You' })), 'acme-be1');
  // A brief in a file the first prompt points at.
  const brief = 'Never ask the user directly. Report to the orchestrator session named prc-orch via SendMessage (to: prc-orch) with: closed tickets';
  assert.equal(leadOf(row('a', { firstPrompt: 'Read ~/.claude/plans/prc-peers/acme-778.md and follow it exactly.', brief })), 'prc-orch');
  assert.equal(leadOf(row('a', { firstPrompt: 'x', brief: 'then SendMessage (to: acme-be1).' })), 'acme-be1');
});

test('a successor names the orchestrator it took over from, and is one itself', () => {
  const next = row('next', { name: 'nw-orch', firstPrompt: '/handoffs continue nw-board-orchestrator (invoke the skill), then /orchestrate status. You succeed orchestrator northwind-bd; report your peer name' });
  assert.equal(succeedsOf(next), 'northwind-bd');
  assert.equal(succeedsOf(row('a', { firstPrompt: '/handoffs continue x. You succeed orchestrator Acme-BE1.' })), 'acme-be1');
  assert.equal(succeedsOf(row('a', { firstPrompt: 'who will succeed the orchestrator?' })), undefined);
  assert.deepEqual([...orchestrators([next, row('peer', { firstPrompt: 'Orchestrated by northwind-bd for RMM' })])], ['next']);
});

test('an orchestrator: named by a brief, started by /orchestrate, or titled so; not a peer that says "orchestrator"', () => {
  const rows = [
    row('lead', { peer: 'orchestrator' }),
    row('peer', { peer: 'cb-2', firstPrompt: 'Orchestrated by orchestrator. Fix it' }),
    row('slash', { firstPrompt: '/orchestrate ACME-12' }),
    row('about', { firstPrompt: 'why did the orchestrator stall?' }),
    row('titled', { customTitle: 'rmm61-release-orchestrator' }),
    row('keyed', { name: 'orchestrate-acme-383' }),
    row('topic', { name: 'orchestrate-session-reuse-across-prs' }),
    row('topic2', { name: 'queue-clicks-and-orchestrator' }),
    row('acme-lead', { name: 'acme-be1', peer: 'acme-api-33' }),
    row('acme-peer', { peer: 'acme-593-x', name: 'acme-593', firstPrompt: '/acme-iterate ACME-593 — You are a dev peer launched by orchestrator acme-be1. You are' }),
    row('refired', { name: 'orchestrator-reconfiguration-for', lastText: 'Reviews are next.\n\nWaiting on: acme-593, gone-1' }),
    row('quoting', { lastText: 'It said:\nWaiting on: nobody-here' }),
  ];
  assert.deepEqual([...orchestrators(rows)].sort(), ['keyed', 'lead', 'acme-lead', 'refired', 'slash', 'titled'].sort());
});

test("a fleet is the rows whose lead is it; busy is mid-turn, asking, a subagent out, or handing off", () => {
  const lead = row('lead');
  const rows = [lead, row('p1', { lead: { pane: 'lead' } }), row('p2', { lead: { pane: 'other' } })];
  assert.deepEqual(fleetOf(lead, rows).map((r) => r.pane), ['p1']);
  assert.equal(busyOf(row('a')), false);
  assert.equal(busyOf(row('a', { status: 'done', background: [{ what: 'dev server' }] })), false);
  assert.equal(busyOf(row('a', { status: 'working' })), true);
  assert.equal(busyOf(row('a', { status: 'blocked' })), true);
  assert.equal(busyOf(row('a', { agents: [{ running: true }] })), true);
  assert.equal(busyOf(row('a'), new Map([['a', {}]])), true);
});

test("an orchestrator's ask: its last paragraph's question or go-ahead, above the status lines", () => {
  const report = '**PR #389:** CI is green.\n\n**#389\'s review hasn\'t run yet.** The same is true of #388. I\'m still waiting for your go-ahead to clear `wW:p1` and send each peer its review brief. That would wipe the unsent text.\n\nWaiting on: acme-457, acme-473';
  assert.equal(askOf(report), "I'm still waiting for your go-ahead to clear wW:p1 and send each peer its review brief.");
  assert.equal(askOf('Done.\n\nShould I spawn ACME-12 next?'), 'Should I spawn ACME-12 next?');
  assert.equal(askOf('Is it merged? Yes.\n\nACME-12 merged; ACME-13 is running.\n\nWaiting on: acme-13'), null);
  assert.equal(askOf(null), null);
});

test("an orchestrator's ask: its Ask: line, else the last ask anywhere in its prose, tables and code skipped", () => {
  // 10-20 16:37: the ask sat mid-report, the last paragraph a status table
  // whose row "waiting on your `merge #387`" made a gist of table markup.
  const table = 'All three cleared.\n\nSay `merge #387` and I\'ll send it to that peer.\n\n| Ticket | PR | State |\n|---|---|---|\n| ACME-438 | #387 | **merge-ready**, waiting on your `merge #387` |\n\nWaiting on: wW:p1, wY:p1';
  assert.equal(askOf(table), "Say merge #387 and I'll send it to that peer.");
  // 20:37, the same table with no ask above it; 22:00 and 22:27, asks in other words.
  assert.equal(askOf(table.replace(/Say[^\n]*\n\n/, '')), 'ACME-438 · #387 · merge-ready, waiting on your merge #387');
  assert.equal(askOf('No new tickets are Ready to dispatch. The next Chef children are still To Do and need you to move them to Ready.\n\nWaiting on: acme-473'),
    'The next Chef children are still To Do and need you to move them to Ready.');
  assert.match(askOf('Still yours to decide:\n- **Firebase credentials:** what to do about the committed files (widen ACME-592, or a new ticket?)'), /^Still yours to decide: - Firebase/);
  const both = 'Say `merge #389` to send the go-ahead.\n\nOne more: should I start a short peer for ACME-571?\n\n```\ngh pr list\n```';
  assert.equal(askOf(both), 'One more: should I start a short peer for ACME-571?');
  assert.equal(askOf('**Go-ahead needed:** may I clear `wW:p1`, `wY:p1` and `wZ:p1` and send each peer its review brief?'),
    'Go-ahead needed: may I clear wW:p1, wY:p1 and wZ:p1 and send each peer its review brief?');
  assert.equal(askOf('Long report. Should I? No, it can wait.\n\nAsk: say "merge #388" to send the go-ahead\nWaiting on: wZ:p1'), 'say "merge #388" to send the go-ahead');
  assert.equal(askOf('#387 merged. Is #388 next? Yes, CI is running.\n\n```\nshould I\n```\n\nWaiting on: wZ:p1'), null);
});

test("a peer that hands its next step to its lead waits on it", () => {
  assert.ok(waitsOnLead('PR #389 is open.\n\nNext: acme-api-84 clears this session and re-briefs it for review', ['acme-api-84']));
  assert.ok(waitsOnLead('This session stays stopped until the orchestrator clears it and briefs it again.', []));
  assert.ok(!waitsOnLead('Next: tell me "merge #387" and I\'ll run gh pr merge.', ['acme-api-84']));
  assert.ok(!waitsOnLead('The orchestrator pattern is fine. Want me to merge?', []));
  // 10-20 18:40, acme-473: the merge was yours to type in its pane.
  assert.ok(!waitsOnLead('PR #389 is green.\n\nNext: acme-api-84 relays the merge decision; merge only on your typed go-ahead.', ['acme-api-84']));
});

test("a Later: line is an errand, not an ask: no ask is read from the prose under it", () => {
  const report = 'ACME-534 is implementing.\n\nShould I delete ACME-426\'s six links?\n\nLater: say `delete` to drop ACME-426\'s six Jira links\nWaiting on: acme-534';
  assert.equal(askOf(report), null);
  assert.equal(laterOf(report), "say delete to drop ACME-426's six Jira links");
  assert.equal(askOf('Ask: say "merge #388"\nLater: retitle ACME-426'), 'say "merge #388"');
  assert.equal(laterOf('Done.\n\nWaiting on: acme-1'), null);
});

test('a lander is closed once its successor holds the file; an orchestrator once it says Succeeded by', () => {
  const oldL = row('l1', { name: 'fe-lander', firstPrompt: '/land fe' });
  const newL = row('l2', { name: 'fe-lander-2', firstPrompt: '/land fe. You succeed lander fe-lander.' });
  // Not before the successor is the live one: the old one still holds the queue.
  assert.deepEqual(predecessors([oldL, newL], new Set(['l1']), new Set()), []);
  assert.deepEqual(predecessors([oldL, newL], new Set(['l2']), new Set()).map((p) => [p.row.pane, p.kind]), [['l1', 'lander']]);
  // A session that merely shares the name, never a lander, stays.
  assert.deepEqual(predecessors([row('l1', { name: 'fe-lander' }), newL], new Set(['l2']), new Set()), []);
  const oldO = row('o1', { name: 'nw-orch', lastText: 'Broadcast sent.' });
  const newO = row('o2', { name: 'nw-orch-2', firstPrompt: '/handoffs continue x. You succeed orchestrator nw-orch.' });
  const leads = new Set(['o1', 'o2']);
  assert.deepEqual(predecessors([oldO, newO], new Set(), leads), []);
  oldO.lastText = 'ORCHESTRATOR CHANGE sent to 4 peers.\nSucceeded by nw-orch-2.';
  assert.deepEqual(predecessors([oldO, newO], new Set(), leads).map((p) => [p.row.pane, p.kind]), [['o1', 'orchestrator']]);
  // Succeeded by someone else: not this successor's to close.
  oldO.lastText = 'Succeeded by other-orch.';
  assert.deepEqual(predecessors([oldO, newO], new Set(), leads), []);
});
