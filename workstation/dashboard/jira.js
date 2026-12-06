'use strict';
// Read-only Jira client for the dashboard's ticket list. One JQL search per
// project the template gives a `jira` key — one shared search would let a big
// backlog's Medium tickets crowd a small one's out of the page; nothing here writes to Jira —
// claiming a ticket stays with /next and /acme-next, whose transition is the lock.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// KEY=value lines; the token lives here rather than in the repo or the shell
// profile. chmod 600.
const ENV_FILE = path.join(os.homedir(), '.config', 'walter', 'jira.env');
const TTL_MS = 60 * 1000;
const MAX_RESULTS = 100;

function config() {
  const env = { ...process.env };
  try {
    for (const line of fs.readFileSync(ENV_FILE, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
      if (m && !env[m[1]]) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  } catch { /* no file: env only */ }
  const site = (env.JIRA_SITE || '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
  if (!site || !env.JIRA_EMAIL || !env.JIRA_API_TOKEN) return null;
  return { site, email: env.JIRA_EMAIL, token: env.JIRA_API_TOKEN };
}

// A ticket's page, for a key in one of the projects with a `jira` key: a
// branch or PR title can carry a look-alike (UTF-8) that is no ticket.
function ticketUrl(key, projectKeys, cfg = config()) {
  if (!cfg || !key || !projectKeys.has(key.split('-')[0].toUpperCase())) return null;
  return `https://${cfg.site}/browse/${key.toUpperCase()}`;
}

// To Do only: that is the pool /next can claim from — an In Progress ticket's
// "start" transition no longer exists, so its claim would fail anyway.
function jqlFor(keys) {
  return `project in (${keys.map((k) => `"${k}"`).join(', ')}) AND statusCategory = "To Do"`
    + ' AND issuetype != Epic AND issuetype not in subTaskIssueTypes() ORDER BY priority DESC, Rank ASC';
}

// Groups in priority order, tickets in rank order within each project. Issues
// arrive per project, each sorted priority DESC, so a group's position is the
// best rank Jira gave it in any project's results.
function groupByPriority(issues, projects, site) {
  // One Jira project can back several spaces (a frontend and a backend space
  // on one board): the ticket lists once and can start in any of them.
  const bySpace = new Map();
  for (const p of projects) bySpace.set(p.jira.project, [...(bySpace.get(p.jira.project) || []), p]);
  const groups = [];
  for (const i of issues) {
    const f = i.fields || {};
    const priority = (f.priority && f.priority.name) || 'None';
    const spaces = bySpace.get(i.key.split('-')[0]);
    if (!spaces) continue;
    const project = spaces[0];
    let g = groups.find((x) => x.priority === priority);
    if (!g) groups.push(g = { priority, tickets: [] });
    g.tickets.push({
      key: i.key,
      space: project.label,
      summary: f.summary || '',
      status: (f.status && f.status.name) || '',
      type: (f.issuetype && f.issuetype.name) || '',
      parent: (f.parent && f.parent.key) || null,
      url: `https://${site}/browse/${i.key}`,
      prompt: (project.jira.prompt || '').replaceAll('{key}', i.key) || null,
      starts: spaces.map((p) => ({ space: p.label, prompt: (p.jira.prompt || '').replaceAll('{key}', i.key) || null })),
    });
  }
  const order = new Map();
  for (const i of issues) {
    const name = (i.fields && i.fields.priority && i.fields.priority.name) || 'None';
    const rank = Number((i.fields && i.fields.priority && i.fields.priority.id) || 99);
    if (!order.has(name)) order.set(name, rank);
  }
  return groups.sort((a, b) => order.get(a.priority) - order.get(b.priority));
}

let cache = null;
async function tickets(projects, { force = false } = {}) {
  const withJira = projects.filter((p) => p.jira && p.jira.project);
  const cfg = config();
  if (!cfg) return { configured: false, envFile: ENV_FILE, groups: [] };
  if (!withJira.length) return { configured: true, site: cfg.site, groups: [] };
  if (!force && cache && Date.now() - cache.at < TTL_MS) return cache;
  const auth = `Basic ${Buffer.from(`${cfg.email}:${cfg.token}`).toString('base64')}`;
  const search = async (key) => {
    const res = await fetch(`https://${cfg.site}/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { Authorization: auth, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jql: jqlFor([key]),
        fields: ['summary', 'priority', 'status', 'issuetype', 'parent'],
        maxResults: MAX_RESULTS,
      }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`jira ${res.status}: ${body.slice(0, 200)}`);
    }
    return res.json();
  };
  const keys = [...new Set(withJira.map((p) => p.jira.project))];
  const pages = await Promise.all(keys.map(search));
  const issues = pages.flatMap((d) => d.issues || []);
  // A rejected token is not a 401 on search: Jira runs it anonymously and
  // returns nothing. An empty pool is rare enough to be worth confirming.
  if (!issues.length) {
    const me = await fetch(`https://${cfg.site}/rest/api/3/myself`, {
      headers: { Authorization: auth, Accept: 'application/json' }, signal: AbortSignal.timeout(15000),
    });
    if (!me.ok) throw new Error(`jira auth failed (${me.status}): check JIRA_EMAIL and JIRA_API_TOKEN in ${ENV_FILE}`);
  }
  cache = {
    configured: true, site: cfg.site, at: Date.now(),
    truncated: keys.filter((k, i) => !pages[i].isLast && !!pages[i].nextPageToken)
      .flatMap((k) => withJira.filter((p) => p.jira.project === k).map((p) => p.label)),
    groups: groupByPriority(issues, withJira, cfg.site),
  };
  return cache;
}

module.exports = { tickets, jqlFor, groupByPriority, ticketUrl, config, ENV_FILE };
