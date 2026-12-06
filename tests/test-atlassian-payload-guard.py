#!/usr/bin/env python3
"""Tests for hooks/atlassian-payload-guard.py.

The bug that motivated this file: the subagent exemption matched `/subagents/` in
`transcript_path`, but a subagent's PreToolUse payload reports the *parent session's*
transcript. The branch was unreachable, so the gate denied board sweeps on the main thread
AND denied the haiku subagent that its own deny message tells you to dispatch — no legal
path to the data at all.

Every deny branch had been hand-verified; the allow branch had not. Hence: the exemptions
are tested first here, and `agent_id`/`agent_type` payloads are fixtures, not assumptions.

Run: python3 tests/test-atlassian-payload-guard.py
"""

import json
import os
import subprocess
import sys

HOOK = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                    '..', 'hooks', 'atlassian-payload-guard.py')

MAIN_TRANSCRIPT = ('/Users/x/.claude/projects/-Users-x-IdeaProjects-acme-frontend/'
                   'dd7844c1-2a39-4b0f-b97a-be80fa9543e7.jsonl')
SWEEP = 'project = ARCH AND status in ("Ready", "In Progress") ORDER BY Rank ASC'

failures = []


def run(payload, env=None):
    """Returns (allowed: bool, reason: str)."""
    full_env = dict(os.environ)
    full_env.pop('CLAUDE_ATLASSIAN_GUARD', None)
    if env:
        full_env.update(env)
    p = subprocess.run([sys.executable, HOOK], input=json.dumps(payload),
                       capture_output=True, text=True, env=full_env)
    if not p.stdout.strip():
        return True, ''
    out = json.loads(p.stdout)
    hook_out = out.get('hookSpecificOutput', {})
    decision = hook_out.get('permissionDecision')
    return decision != 'deny', hook_out.get('permissionDecisionReason', '')


def check(name, payload, want_allowed, env=None):
    allowed, reason = run(payload, env)
    if allowed != want_allowed:
        got = 'ALLOW' if allowed else f'DENY ({reason.splitlines()[0][:70]})'
        failures.append(f'{name}: wanted {"ALLOW" if want_allowed else "DENY"}, got {got}')
        print(f'  FAIL  {name}')
    else:
        print(f'  ok    {name}')


def jql(**extra):
    p = {
        'hook_event_name': 'PreToolUse',
        'tool_name': 'mcp__atlassian__searchJiraIssuesUsingJql',
        'transcript_path': MAIN_TRANSCRIPT,
        'tool_input': {'cloudId': 'x', 'jql': SWEEP,
                       'fields': ['summary', 'status', 'assignee']},
    }
    p.update(extra)
    return p


def issue(**extra):
    p = {
        'hook_event_name': 'PreToolUse',
        'tool_name': 'mcp__atlassian__getJiraIssue',
        'transcript_path': MAIN_TRANSCRIPT,
        'tool_input': {'cloudId': 'x', 'issueIdOrKey': 'ACME-219',
                       'fields': ['summary', 'status']},
    }
    p.update(extra)
    return p


print('subagent exemption (the regression this file exists for)')
# A real captured payload: parent-session transcript, plus agent_id/agent_type.
check('sweep from subagent (agent_id + agent_type)', jql(
    agent_id='a97bb62bbe19e6455', agent_type='general-purpose'), True)
check('sweep from subagent (agent_id only)', jql(agent_id='a97bb62bbe19e6455'), True)
check('sweep from subagent (agent_type only)', jql(agent_type='general-purpose'), True)
check('no-fields fetch from subagent', issue(
    agent_id='a1', tool_input={'cloudId': 'x', 'issueIdOrKey': 'ACME-219'}), True)
check('ADF-without-markdown from subagent', issue(
    agent_id='a1',
    tool_input={'cloudId': 'x', 'issueIdOrKey': 'ACME-219',
                'fields': ['summary', 'description']}), True)
# Guard against a naive `'agent_id' in payload` that a null/empty value would satisfy.
check('main thread, agent_id absent', jql(), False)
check('main thread, agent_id None', jql(agent_id=None), False)
check('main thread, agent_id empty string', jql(agent_id=''), False)
# The old broken heuristic must not be what grants the exemption.
check('/subagents/ in transcript_path alone does NOT exempt', jql(
    transcript_path='/Users/x/.claude/projects/-p/sess/subagents/agent-a1.jsonl'), False)

print('\nmain-thread JQL')
check('board sweep denied', jql(), False)
check('bounded key =', jql(tool_input={
    'cloudId': 'x', 'jql': 'key = ACME-219', 'fields': ['summary']}), True)
check('bounded key in (…)', jql(tool_input={
    'cloudId': 'x', 'jql': 'key in (ACME-1, ACME-2)', 'fields': ['summary']}), True)
check('bounded key with ORDER BY', jql(tool_input={
    'cloudId': 'x', 'jql': 'key in (ACME-1, ACME-2) ORDER BY Rank ASC',
    'fields': ['summary']}), True)
check('key = plus extra predicate is a sweep', jql(tool_input={
    'cloudId': 'x', 'jql': 'key = ACME-219 AND status = Ready',
    'fields': ['summary']}), False)
check('text search denied', jql(tool_input={
    'cloudId': 'x', 'jql': 'summary ~ "keyHash"', 'fields': ['summary']}), False)
# v2 honors maxResults (2026-11-16: 10 rows ~570 tok, 50 rows ~2.6k), so a small page passes.
check('sweep with maxResults 50 denied', jql(tool_input={
    'cloudId': 'x', 'jql': SWEEP, 'fields': ['summary'], 'maxResults': 50}), False)
check('sweep with maxResults 20 allowed', jql(tool_input={
    'cloudId': 'x', 'jql': SWEEP, 'fields': ['summary'], 'maxResults': 20}), True)
check('sweep with maxResults 21 denied', jql(tool_input={
    'cloudId': 'x', 'jql': SWEEP, 'fields': ['summary'], 'maxResults': 21}), False)
check('small page still needs fields', jql(tool_input={
    'cloudId': 'x', 'jql': SWEEP, 'maxResults': 10}), False)


def board(**inputs):
    return {'hook_event_name': 'PreToolUse', 'tool_name': 'mcp__atlassian__executeRead',
            'transcript_path': MAIN_TRANSCRIPT,
            'tool_input': {'cloudId': 'x', 'name': 'getJiraBoardIssueData',
                           'inputs': {'boardId': 17, 'jql': SWEEP, **inputs}}}


check('executeRead board sweep denied', board(), False)
check('executeRead board sweep, maxResults 10 allowed', board(maxResults=10), True)
check('executeRead board sweep from subagent', {**board(), 'agent_id': 'a1'}, True)
check('executeRead other operation untouched', {**board(), 'tool_input': {
    'cloudId': 'x', 'name': 'listJiraIssueTransitions',
    'inputs': {'issueIdOrKey': 'ACME-1'}}}, True)

print('\nmain-thread field policy')
check('no fields denied', issue(tool_input={'cloudId': 'x', 'issueIdOrKey': 'ACME-219'}), False)
check('fields=[*all] denied', issue(tool_input={
    'cloudId': 'x', 'issueIdOrKey': 'ACME-219', 'fields': ['*all']}), False)
check('description without markdown denied', issue(tool_input={
    'cloudId': 'x', 'issueIdOrKey': 'ACME-219',
    'fields': ['summary', 'description']}), False)
check('description WITH markdown allowed', issue(tool_input={
    'cloudId': 'x', 'issueIdOrKey': 'ACME-219', 'fields': ['summary', 'description'],
    'responseContentFormat': 'markdown'}), True)
check('narrow routing set allowed', issue(), True)

def create(agent=False, via_execute=False, **args):
    fields = {'cloudId': 'x', 'projectKey': 'ACME', 'summary': 's', 'issueType': 'Story',
              **args}
    if via_execute:
        tool, tin = 'executeWrite', {'cloudId': 'x', 'name': 'createJiraIssue',
                                     'inputs': fields}
    else:
        tool, tin = 'createJiraIssue', fields
    p = {'hook_event_name': 'PreToolUse', 'tool_name': f'mcp__atlassian__{tool}',
         'transcript_path': MAIN_TRANSCRIPT, 'tool_input': tin}
    if agent:
        p['agent_id'] = 'a1'
    return p


# A fixture config, so the create gate is tested against a known project, not whatever
# examples/ holds today. ACME routes by component; NWND declares no jira_components.
import tempfile
FIXTURE = tempfile.mkdtemp()
for name, body in (('acme', 'ticket_prefix: ACME\nrepos:\n  - slug: acme/api\n'
                            '    jira_components: [Backend]\n  - slug: acme/web\n'
                            '    jira_components: [Web, Mobile]\n'),
                   ('northwind', 'ticket_prefix: NWND\nrepos:\n  - slug: nw/app\n')):
    os.makedirs(os.path.join(FIXTURE, name))
    with open(os.path.join(FIXTURE, name, 'iterate.config.md'), 'w') as f:
        f.write(body)
os.environ['CLAUDE_ITERATE_EXAMPLES'] = FIXTURE

BACKEND = {'components': [{'name': 'Backend'}]}
print('\ncreate needs a component where the project routes by one')
check('ACME create without component denied', create(), False)
check('ACME create without component denied from a subagent', create(agent=True), False)
check('ACME create with components allowed', create(additional_fields=BACKEND), True)
check('ACME create, "Components" key case-insensitive',
      create(additional_fields={'Components': [{'name': 'Web'}]}), True)
check('ACME create with empty components denied',
      create(additional_fields={'components': []}), False)
check('ACME create via executeWrite without component denied',
      create(via_execute=True), False)
check('ACME create via executeWrite with component allowed',
      create(via_execute=True, additional_fields=BACKEND), True)
check('project inferred from parent key', create(projectKey='', parent='ACME-12'), False)
check('project with no jira_components untouched', create(projectKey='NWND'), True)
check('lowercase project key still gated', create(projectKey='acme'), False)
check('executeWrite of another operation untouched', {
    'hook_event_name': 'PreToolUse', 'tool_name': 'mcp__atlassian__executeWrite',
    'transcript_path': MAIN_TRANSCRIPT,
    'tool_input': {'cloudId': 'x', 'name': 'createIssueLink', 'inputs': {}}}, True)
check('CLAUDE_ATLASSIAN_GUARD=off allows a componentless create', create(),
      True, env={'CLAUDE_ATLASSIAN_GUARD': 'off'})

print('\npassthrough and escape hatch')
check('non-atlassian tool untouched', {
    'hook_event_name': 'PreToolUse', 'tool_name': 'Bash',
    'transcript_path': MAIN_TRANSCRIPT, 'tool_input': {'command': 'ls'}}, True)
check('CLAUDE_ATLASSIAN_GUARD=off allows a sweep', jql(),
      True, env={'CLAUDE_ATLASSIAN_GUARD': 'off'})
check('unparseable stdin fails open', 'not-json-at-all', True)

print()
if failures:
    print(f'{len(failures)} FAILED:')
    for f in failures:
        print(f'  - {f}')
    sys.exit(1)
print('all passed')
