import { Fragment } from 'react';
import { ago, finished, k, staleOf, turnBand } from './format.js';

const CI_MARK = { pass: 'CI ✓', fail: 'CI ✗', pending: 'CI …' };

/** @param {{ r: import('../../types').Row, now: number }} props */
function CacheBadge({ r, now }) {
  if (r.status === 'working' || !r.cache.expiresAt) return null;
  if (r.cache.cold) return <span className="badge cold" title="prompt cache expired; next turn re-bills the context">cold</span>;
  if (!r.cache.urgent) return null;
  const left = Math.round((r.cache.expiresAt - now) / 60000);
  return <span className="badge urgent" title="1h prompt cache expires soon">cache {left}m</span>;
}

// Why a PR has its place: the chain, and what ties it to each before it.
/** @param {import('../../types').Row} r */
const orderTitle = (r) => [`merge order in ${r.pr?.repo}: ${(r.mergeOrder?.chain || []).map((n) => `#${n}`).join(' → ')}`,
  ...(r.mergeOrder?.after || []).map((b) => `after #${b.number}: ${b.why}`),
  'PRs into the same base that share files merge one after another, a sweep (50+ files) first; a stacked PR after the one it stacks on.'].join('\n');

// A derived peer name is the directory plus two hex digits (acme-8e),
// and the suffix tells them apart. A /rename replaces it with yours (ACME-61),
// which is the whole address; its digits aren't a suffix.
export const peerTag = (peer) => (peer && (peer.match(/^[a-z0-9._-]+-([0-9a-f]{2})$/) || [])[1]) || null;

// A row's Jira ticket: "jira" when the name already reads the key; the key itself when it doesn't.
function JiraLink({ r }) {
  return r.ticketUrl ? <a data-track="jira link" href={r.ticketUrl} target="_blank" rel="noopener" onClick={(e) => e.stopPropagation()} title={r.ticket}>
    {(r.assignment || '').toUpperCase().includes(r.ticket) ? 'jira' : r.ticket}</a> : null;
}
// A PR closed unmerged says so in place of its CI: rmm #703 kept its red CI ✗
// after closing, reading as a build to fix.
export const closed = (p) => p.prState === 'CLOSED';
const PrLink = ({ p, title = undefined }) =>
  <a data-track="PR link" href={p.url} target="_blank" rel="noopener" onClick={(e) => e.stopPropagation()}
    className={closed(p) ? 'badge closed' : undefined} title={closed(p) ? `PR #${p.number} closed without merging` : title}>
    {closed(p) ? 'closed ' : ''}#{p.number}</a>;

// Whether a fleet's or a merge order's PR can go now, in one badge where CI ✓,
// 2nd · after #388 and a Merge button's · review pending used to sit apart
// (acme-be, 10-20): after the PR it waits on, its review still to brief, or
// merge now, which says CI is green. Null where CI and the order speak alone.
const LANDING_STATE = { 'catching-up': 'catching up', ci: 'CI', asking: 'asking you', returned: 'back with its peer' };
/** @param {import('../../types').Row} r */
export function verdictOf(r) {
  const p = r.pr;
  // In a lander's queue its place there is the verdict: the lander decides
  // when it catches up and brings its Merge (landers.js).
  if (p && r.landing) {
    const { pos, of, state, lander } = r.landing;
    return { cls: state === 'asking' ? 'now' : 'after', text: `landing ${pos}/${of}${LANDING_STATE[state] ? ` · ${LANDING_STATE[state]}` : ''}`,
      why: `${pos} of ${of} in ${lander}'s queue (${state}); its Merge is on ${lander}'s row` };
  }
  if (!p || p.prState !== 'OPEN' || p.draft || p.mergeState === 'DIRTY' || r.ci !== 'pass' || !(r.lead || r.mergeOrder)) return null;
  if (!(r.status === 'idle' || r.status === 'done')) return null;
  const after = r.mergeOrder?.after || [];
  if (after.length) return { cls: 'after', text: `after #${after[after.length - 1].number}`, why: `CI is green; #${after.map((b) => b.number).join(', #')} merge first` };
  if (r.awaitsLead && p.mergeState === 'BLOCKED') return { cls: 'after', text: 'review pending', why: 'CI is green; GitHub blocks it (a required review) and its lead has its review to brief' };
  return { cls: 'now', text: 'merge now', why: `CI is green, no conflicts${r.mergeOrder?.of > 1 ? `, and it is first of ${r.mergeOrder.of}` : ''}` };
}

// The open session's links, at the end of its title. Its list row moves once
// it's opened (seen rows queue behind unseen ones), and 62 of 111 link clicks
// from 10-17 to 10-20 came after opening that row, mostly within 30s, hunting
// for the link back in the list. The title stays put. A phone's title already
// carries the row's Meta, links and all.
/** @param {{ r: import('../../types').Row }} props */
export function Links({ r }) {
  const prs = [...(r.pr ? [{ ...r.pr, repo: '', ci: r.ci }] : []), ...(r.morePrs || [])];
  if (!r.ticketUrl && !prs.length) return null;
  return (
    <span className="links">
      {/* The key where the title's name doesn't read it, else jira: a claimed
          ticket's header read acme-585 · acme-585 · … ACME-585. */}
      <JiraLink r={r} />
      {prs.map((p) => <Fragment key={p.url}>
        <PrLink p={p} title={p.repo ? `${p.repo} #${p.number}` : undefined} />
        {p.ci && !closed(p) && <span className={`badge ci ${p.ci}`} title={`CI on PR #${p.number}: ${p.ci}`}>{CI_MARK[p.ci]}</span>}
      </Fragment>)}
    </span>
  );
}

// Context, turns and model: what the statusline says about a session. The
// desktop's open session ends its title with them, beside its links, for the
// same reason the links are there: the row they sit on moves once it's opened.
/** @param {{ r: import('../../types').Row, detail?: boolean }} props */
export function Gauges({ r, detail = false }) {
  return (
    <>
      {r.ctx != null && <span className={`ctx ${r.ctxBand || ''}`} title="context tokens, as the statusline counts them: yellow 100k+, compact by ~150k">{k(r.ctx)}</span>}
      {r.turns > 0 && <span className={`ctx ${turnBand(r)}`} title="turns (assistant messages), as the statusline's ⟳ counts them">{r.turns}⟳</span>}
      {/* The list names only a session off the default model, where the rate
          can differ 5×; the detail names it either way. */}
      {r.model && (detail || r.modelOff) && <span className={r.modelOff ? 'model off' : 'dim'}
        title={r.modelOff ? 'model of the last turn: not the default (in the header)' : 'model of the last turn'}>{r.model}</span>}
    </>
  );
}

// The numbers beside a row: its marks, links, CI, context and age. A phone's
// open session shows them too, with the list they sit in out of sight.
/** @param {{ r: import('../../types').Row, now: number, mark?: string, detail?: boolean, nested?: boolean }} props */
export function Meta({ r, now, mark, detail = false, nested = false }) {
  const running = (r.agents || []).filter((a) => a.running);
  // A renamed session's peer name is its title, already on screen.
  // A fleet's peer with a ticket or PR goes by those: /orchestrate's asks name
  // it so, and its lead's Waiting on: badges it waiting. A bare ce or 80 matched
  // nothing the orchestrator wrote (10-20).
  // Out of a fleet nothing names it by tag, so a bare 9d read as an age (a phone's
  // stage-prod-deploy, 10-23): only a lead's own peers, or one a lead badges, show it.
  const tag = r.lead && (r.ticket || r.pr) ? null : !r.lead && !mark ? null : peerTag(r.peer) || (r.peer && r.peer !== r.customTitle ? r.peer : null);
  const verdict = verdictOf(r);
  return (
    <span className="meta">
      {mark && <span className={`badge named ${mark}`} title={mark === 'clear' ? 'an orchestrator says this one can be cleared' : 'an orchestrator is still waiting on this one'}>{mark === 'clear' ? 'clear' : 'waiting'}</span>}
      {/* The suffix orchestrators name it by (acme-8e), so their replies can be read against the list. */}
      {tag && <span className="peer" title={`peer ${r.peer}`}>{tag}</span>}
      {/* A peer out where you act on it: which orchestrator's fleet it is in,
          by its epic (↳ acme-585) when Walter named it orchestrate-acme-585. */}
      {/* Nested under a lander, its lead is no longer the row above. */}
      {r.lead && (!nested || r.awaitsLander) && <span className="badge lead" title={`a peer of ${r.lead.name}, the orchestrator it reports to`}>↳ {r.lead.name.replace(/^orchestrate-(?=[a-z])/, '')}</span>}
      {r.lander && <span className="badge lead" title={r.lander.repo ? `lander for ${r.lander.repo}: ${r.lander.queued} PR${r.lander.queued === 1 ? '' : 's'} queued to merge, one at a time` : 'a lander whose state file does not name it yet'}>lands {r.lander.repo ? `${r.lander.repo.split('/').pop()} · ${r.lander.queued}` : '…'}</span>}
      <CacheBadge r={r} now={now} />
      {/* bin/heavy: its build or test run holds a slot, or waits for one. */}
      {r.heavy && <span className={`badge ${r.heavy.state === 'running' ? 'agents' : 'cold'}`}
        title={`${r.heavy.state === 'running' ? 'running in' : 'waiting for'} a ${r.heavy.cls} slot (bin/heavy): ${r.heavy.cmd}`}>
        {r.heavy.state === 'running' ? `building · ${r.heavy.cls}` : `queued · ${r.heavy.cls}${r.heavy.ahead ? ` · ${r.heavy.ahead} ahead` : ''}`}</span>}
      {r.handingOff ? <span className="badge agents" title="writing its handoff; stopped once the file lands">handing off</span>
        : staleOf(r, now) && <span className="badge cold" title="idle 8h+: hand off and close it (More → Hand off, or the heading's Hand off stale), then /handoffs continue starts fresh">stale</span>}
      {/* Subagents still out: the session isn't done until they report back. */}
      {running.length > 0 && <span className="badge agents" title={running.map((a) => a.description || a.type).join('\n')}>
        {running.length} agent{running.length > 1 ? 's' : ''}</span>}
      {/* A background shell or Monitor still out: done-looking, but it will wake. */}
      {r.background?.length > 0 && <span className="badge agents" title={r.background.map((b) => `${b.tool}: ${b.what}`).join('\n')}>
        bg{r.background.length > 1 ? ` ${r.background.length}` : ''}</span>}
      <JiraLink r={r} />
      {r.pr && <PrLink p={r.pr} />}
      {verdict ? <span className={`badge verdict ${verdict.cls}`} title={`PR #${r.pr.number}: ${verdict.why}${r.mergeOrder ? `\n${orderTitle(r)}` : ''}`}>{verdict.text}</span>
        : <>
      {/* A merged PR's CI is history: stage-prod-deploy's red CI ✗ beside merged read as a build to fix. */}
      {r.ci && !closed(r.pr) && r.pr.prState !== 'MERGED' && <span className={`badge ci ${r.ci}`} title={`CI on PR #${r.pr.number}: ${r.ci}`}>{CI_MARK[r.ci]}</span>}
      {r.mergeOrder && <span className={`badge order${r.mergeOrder.after.length ? ' after' : ''}`} title={orderTitle(r)}>{r.mergeOrder.label}</span>}
      </>}
      {r.pr?.prState === 'OPEN' && r.pr.mergeState === 'DIRTY' && <span className="badge conflicts" title={`PR #${r.pr.number} has conflicts with its base: GitHub won't merge it`}>conflicts</span>}
      {r.pr?.prState === 'OPEN' && r.pr.draft && <span className="badge cold" title={`PR #${r.pr.number} is a draft`}>draft</span>}
      {/* The detail's heading already says merged. */}
      {finished(r) && !detail && <span className="badge merged" title={`PR #${r.pr.number} merged and nothing else is open: Stop is safe`}>merged</span>}
      {/* Its other open PRs, the pair's other half usually; past two, a count. */}
      {(r.morePrs || []).slice(0, 2).map((p) => <Fragment key={p.url}>
        <PrLink p={p} title={`${p.repo} #${p.number}, also open from this session`} />
        {p.ci && <span className={`badge ci ${p.ci}`} title={`CI on PR #${p.number}: ${p.ci}`}>{CI_MARK[p.ci]}</span>}
      </Fragment>)}
      {(r.morePrs || []).length > 2 && <span className="dim" title={r.morePrs.slice(2).map((p) => `${p.repo} #${p.number}`).join('\n')}>+{r.morePrs.length - 2}</span>}
      <Gauges r={r} detail={detail} />
      <span title="waiting since">{ago(r.since, now)}</span>
    </span>
  );
}
