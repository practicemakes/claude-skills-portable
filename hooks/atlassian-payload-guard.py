#!/usr/bin/env python3
"""PreToolUse gate: keep bulky Atlassian payloads off the main thread.

Why a hook and not another paragraph in the docs
------------------------------------------------
docs/atlassian-mcp-cost.md has carried the rules since 2026-07-12, and §4 was updated
twice to wire them into the `/next` and `/plan` families. Measured 2026-07-30 over 1,131
Atlassian calls in 8 days, that wiring *works*: 97% of `fields`-bearing calls pass a narrow
list. The commands comply because the rule is written into the command.

The residue is exactly what §4 predicted — "ad-hoc JQL calls outside those commands still
rely on following the rules here, and that is now the only leak path left." Every one of
the ten fattest main-thread Atlassian results in that window was an ad-hoc board sweep:

    07-29 Wed 15:30 EDT  10,022 tok  fields=summary,status,updated,project
    07-28 Tue 13:35 EDT   9,737 tok  fields=key,summary,status
    07-26 Sun 10:37 EDT   9,776 tok  fields=summary,status,issuetype

Note the field lists: `key,summary,status` is as narrow as the tool goes and still cost
9,737 tokens. **Field width was never the problem for search** — result count is. The
tool's `maxResults` floors at 50, so there is no parameter that makes a board-wide sweep
cheap. The only lever is *where the call runs*, which is why this gate routes by thread
rather than by payload shape.

**v2 endpoint (re-measured 2026-11-16) changed that premise.** `maxResults` is now honored:
50 rows of `summary,status` came back at ~2.6k tokens (v1: ~9.7k), 10 rows at ~570. So a
small page is cheap enough to stay here, and the gate now lets a main-thread search through
when it asks for at most MAX_MAIN_ROWS rows. Omitting `maxResults` still means 50. v2 also
exposes a second JQL path, `executeRead` -> `getJiraBoardIssueData`, which returns the same
rows (~2.1k tokens for 50), so the same rule covers it.

Keep it in proportion (§4 again): Atlassian's whole residual re-read cost measured $2.53
against $8.80 for plain `Read` and ~$15/day of context dwell. This gate is worth having
because it is nearly free, not because it is the lever.

Policy
------
  subagent call         -> always allow (that is the destination we want)
  main thread, JQL      -> allow only a bounded key lookup; deny sweeps
  main thread, fields   -> deny the default-13 fetch and unescorted ADF

A subagent is identified by `agent_id`/`agent_type` on the hook payload, not by the
transcript path -- see the comment at that check for why the path does not work.

Second gate: a ticket filed without a component (any thread, subagents included)
--------------------------------------------------------------------------------
Measured 2026-11-30: 83% of ARCH tickets created in 90 days (527/638), 90% in 30 days, had no
component. Every one came from our own commands (/refine, the pattern-ticket paths), none of
which set the field, while /next and /queue route a ticket to its repo *by* its component.
So a create (`createJiraIssue`, or `executeWrite` running it) in a project whose
`examples/*/iterate.config.md` declares `jira_components` is denied without a `components`
value in `additional_fields`. This branch runs before the subagent exemption on purpose:
pattern tickets are filed from haiku subagents. Projects with no `jira_components` declared
are untouched.

Escape hatch: CLAUDE_ATLASSIAN_GUARD=off disables the gate entirely.

Registered in ~/.claude/settings.json under PreToolUse.
"""

import glob
import json
import os
import re
import sys

EXAMPLES = os.environ.get('CLAUDE_ITERATE_EXAMPLES') or os.path.join(
    os.path.dirname(os.path.dirname(os.path.realpath(__file__))), 'examples')
COMPONENT_KEYS = {'components', 'component', 'component/s'}

# A key lookup is bounded by construction: you named the issues, so the result set is the
# list you typed. Anything else -- project/parent/status/assignee/text -- is a sweep whose
# size is a property of the board, not of the query.
KEY_EQ = re.compile(r'\b(?:issue)?key\s*=\s*[\w\-]+', re.I)
KEY_IN = re.compile(r'\b(?:issue)?key\s+in\s*\([^)]*\)', re.I)
ID_EQ = re.compile(r'\bid\s*=\s*\d+', re.I)
ID_IN = re.compile(r'\bid\s+in\s*\([^)]*\)', re.I)
ORDER_BY = re.compile(r'\border\s+by\b.*$', re.I | re.S)
# Any comparison or set/keyword operator surviving the strip means another predicate.
RESIDUAL_OP = re.compile(r'(=|~|<|>|\b(?:in|is|was|changed|not)\b)', re.I)

ADF_FIELDS = {'description', 'comment', 'environment'}

# Largest main-thread page we let through unescorted: ~1.1k tokens at v2's ~52 tok/row.
MAX_MAIN_ROWS = 20
# executeRead operations that run arbitrary JQL and return issue rows.
JQL_OPERATIONS = {'getJiraBoardIssueData'}


def allow():
    sys.exit(0)


def deny(reason):
    print(json.dumps({
        'hookSpecificOutput': {
            'hookEventName': 'PreToolUse',
            'permissionDecision': 'deny',
            'permissionDecisionReason': reason,
        }
    }))
    sys.exit(0)


def is_bounded(jql):
    """True when every predicate in the query is an explicit key/id lookup."""
    stripped = ORDER_BY.sub('', jql or '')
    found = False
    for pat in (KEY_IN, KEY_EQ, ID_IN, ID_EQ):
        stripped, n = pat.subn(' ', stripped)
        found = found or n > 0
    if not found:
        return False
    # Whatever is left should be nothing but boolean glue.
    residue = re.sub(r'\b(and|or)\b|[()\s]', ' ', stripped, flags=re.I)
    return not RESIDUAL_OP.search(residue)


def component_projects():
    """{ticket_prefix: [component, ...]} for every example config declaring jira_components."""
    out = {}
    for path in sorted(glob.glob(os.path.join(EXAMPLES, '*', 'iterate.config.md'))):
        try:
            text = open(path, encoding='utf-8').read()
        except OSError:
            continue
        prefix = re.search(r'^ticket_prefix:\s*([A-Za-z][\w]*)', text, re.M)
        comps = []
        for m in re.finditer(r'^\s*jira_components:\s*\[([^\]]*)\]', text, re.M):
            comps += [c.strip().strip('"\'') for c in m.group(1).split(',') if c.strip()]
        if prefix and comps:
            out.setdefault(prefix.group(1).upper(), []).extend(comps)
    return out


def has_components(fields):
    for key, value in (fields or {}).items():
        if key.lower() in COMPONENT_KEYS and value:
            return True
    return False


def check_create(base, tool_input):
    """Deny a create in a component-routed project that names no component."""
    if base == 'createJiraIssue':
        args = tool_input
    elif base == 'executeWrite' and tool_input.get('name') == 'createJiraIssue':
        args = tool_input.get('inputs') if isinstance(tool_input.get('inputs'), dict) else {}
    else:
        return
    project = (args.get('projectKey') or '').upper()
    if not project:
        project = (args.get('parent') or '').split('-')[0].upper()
    required = component_projects().get(project)
    if not required:
        return
    extra = args.get('additional_fields')
    if has_components(extra if isinstance(extra, dict) else {}):
        return
    deny(
        f"`createJiraIssue` in {project} without a component.\n\n"
        f"{project} routes tickets to repos by component (`jira_components` in its iterate "
        "config; /next Step 5.2, /queue), and a ticket filed without one routes by guess. "
        f"Components on this board: {', '.join(sorted(set(required)))}.\n\n"
        "Re-issue the same call with additional_fields={\"components\": [{\"name\": "
        "\"<component of the repo this ticket lands in>\"}]}. An epic lists every component "
        "its children land in."
    )


def main():
    if os.environ.get('CLAUDE_ATLASSIAN_GUARD', '').lower() == 'off':
        allow()

    try:
        payload = json.load(sys.stdin)
    except Exception:
        allow()  # never let a parse failure block the user's work

    tool = payload.get('tool_name') or ''
    if 'atlassian' not in tool:
        allow()

    base = tool.split('__')[-1]
    tool_input = payload.get('tool_input') or {}

    # Before the subagent exemption: subagents file tickets too (see module docstring).
    check_create(base, tool_input)

    # A subagent window is precisely where we want this payload to land.
    #
    # Detect it by the `agent_id`/`agent_type` keys, which the PreToolUse payload carries
    # only for a subagent's calls. Do NOT match on `transcript_path`: a subagent's payload
    # reports the *parent session's* .jsonl, not its own
    # `<session>/subagents/agent-<id>.jsonl`, so the `/subagents/` substring this check
    # originally looked for never appeared and the exemption was unreachable for every
    # subagent. Verified 2026-07-30 by dumping live payloads: a dispatched haiku agent
    # running a board sweep arrived with agent_id=a97bb62b…, agent_type=general-purpose and
    # transcript_path=…/-Users-you-IdeaProjects-acme-frontend/dd7844c1-….jsonl.
    #
    # The symptom was self-contradictory and worth recognising if it recurs: the deny text
    # tells you to dispatch a subagent, and the dispatched subagent hits the same deny.
    if payload.get('agent_id') or payload.get('agent_type'):
        allow()

    inputs = tool_input.get('inputs') if isinstance(tool_input.get('inputs'), dict) else {}
    jql_op = base == 'searchJiraIssuesUsingJql' or (
        base == 'executeRead' and tool_input.get('name') in JQL_OPERATIONS)
    if jql_op:
        jql = tool_input.get('jql') or inputs.get('jql') or ''
        try:
            rows = int(tool_input.get('maxResults') or inputs.get('maxResults') or 50)
        except (TypeError, ValueError):
            rows = 50
        if rows > MAX_MAIN_ROWS and not is_bounded(jql):
            deny(
                "Main-thread JQL sweep blocked (atlassian-mcp-cost.md §4-5).\n\n"
                f"  query: {jql.strip()[:160]}  (maxResults {rows})\n\n"
                f"Pages over {MAX_MAIN_ROWS} rows (default 50, max 100) land at ~2.6-5k "
                "tokens on v2 even with narrow `fields`, and are then re-read on EVERY "
                "subsequent turn of this session.\n\n"
                f"If you only need the top few, pass maxResults <= {MAX_MAIN_ROWS}. "
                "Otherwise dispatch it: Agent(subagent_type='general-purpose', model='haiku') "
                "running this query and returning a compact table (key - summary - status). "
                "The raw payload stays in the subagent's window; you keep the conclusion.\n\n"
                "Exempt without a subagent: bounded key lookups, e.g. "
                "`key = ACME-288` or `key in (ACME-1, ACME-2)`."
            )

    if base in ('searchJiraIssuesUsingJql', 'getJiraIssue'):
        fields = tool_input.get('fields') or []
        fmt = (tool_input.get('responseContentFormat') or '').lower()
        if not fields:
            deny(
                f"`{base}` called without `fields` (atlassian-mcp-cost.md §2).\n\n"
                "Omitting it defaults to 13 fields including the ADF `description`, which is "
                "5-15k tokens of JSON scaffolding per issue.\n\n"
                "Pass an explicit narrow list. Light routing set: "
                "['summary','status','assignee','issuelinks','components','labels']. "
                "If you need the description, add it AND set "
                "responseContentFormat='markdown'."
            )
        if '*all' in fields:
            deny(
                f"`{base}` called with fields=['*all'] (atlassian-mcp-cost.md §2).\n\n"
                "That returns every custom field on the issue. Name the fields you actually "
                "need instead."
            )
        if ADF_FIELDS.intersection(f.lower() for f in fields) and fmt != 'markdown':
            deny(
                f"`{base}` requests an ADF-bearing field "
                f"({', '.join(sorted(ADF_FIELDS.intersection(f.lower() for f in fields)))}) "
                "without responseContentFormat='markdown' (atlassian-mcp-cost.md §2).\n\n"
                "ADF is a nested JSON node tree -- you pay for the wrapper, not the words. "
                "Re-issue the same call with responseContentFormat='markdown'."
            )

    allow()


if __name__ == '__main__':
    main()
