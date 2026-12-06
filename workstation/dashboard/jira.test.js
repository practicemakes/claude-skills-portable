'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { jqlFor, groupByPriority, ticketUrl } = require('./jira');

const projects = [
  { label: 'nw', jira: { project: 'NW', prompt: '/nw-next {key}' } },
  { label: 'acme', jira: { project: 'ACME', prompt: '/next {key}' } },
];
const IDS = { Highest: '1', High: '2', Medium: '3' };
const issue = (key, priority, summary = key) => ({ key, fields: { summary, priority: priority && { name: priority, id: IDS[priority] }, status: { name: 'To Do' }, issuetype: { name: 'Story' } } });

test('jql covers every project and only the claimable pool', () => {
  const jql = jqlFor(['NW', 'ACME']);
  assert.match(jql, /project in \("NW", "ACME"\)/);
  assert.match(jql, /statusCategory = "To Do"/);
  assert.match(jql, /ORDER BY priority DESC/);
});

test('groups keep Jira order and map tickets to their space and prompt', () => {
  const groups = groupByPriority([issue('ACME-9', 'Highest'), issue('NW-4', 'High'), issue('ACME-2', 'Highest'), issue('NW-7', null)], projects, 'x.atlassian.net');
  assert.deepStrictEqual(groups.map((g) => g.priority), ['Highest', 'High', 'None']);
  assert.deepStrictEqual(groups[0].tickets.map((t) => t.key), ['ACME-9', 'ACME-2']);
  const t = groups[1].tickets[0];
  assert.strictEqual(t.space, 'nw');
  assert.strictEqual(t.prompt, '/nw-next NW-4');
  assert.strictEqual(t.url, 'https://x.atlassian.net/browse/NW-4');
});

test('tickets from projects without a space are dropped', () => {
  assert.deepStrictEqual(groupByPriority([issue('OTHER-1', 'High')], projects, 's'), []);
});

test('per-project results merge into one priority order', () => {
  // NW's page then ACME's: ACME's Highest must still lead.
  const groups = groupByPriority([issue('NW-1', 'Medium'), issue('ACME-1', 'Highest'), issue('ACME-2', 'Medium')], projects, 's');
  assert.deepStrictEqual(groups.map((g) => [g.priority, g.tickets.map((t) => t.key)]), [['Highest', ['ACME-1']], ['Medium', ['NW-1', 'ACME-2']]]);
});

test('ticketUrl: only a key in a space\'s Jira project gets a link', () => {
  const cfg = { site: 'x.atlassian.net' };
  const keys = new Set(['ACME']);
  assert.equal(ticketUrl('acme-266', keys, cfg), 'https://x.atlassian.net/browse/ACME-266');
  assert.equal(ticketUrl('UTF-8', keys, cfg), null);
  assert.equal(ticketUrl(null, keys, cfg), null);
  assert.equal(ticketUrl('ACME-1', keys, null), null);
});
