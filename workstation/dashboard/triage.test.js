'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { prsCreatedIn, withSubagentPrs, redetected, modelLabel, namedPeers, history, subagents, mcpServers, mcpSources, withSources, parseTurns, parseTranscript, menuFromScreen, trustFromScreen, tailFromScreen, plainScreen, suggestionFromScreen, boxFromScreen, summarize, firstPromptIn, assignment, slug, nameFromPrompt, cacheInfo, rank, countTurns, ciState, resumable, jiraMoves } = require('./triage');

test('a failed check outweighs running ones, which outweigh passes', () => {
  const of = (...bs) => ciState(bs.map((bucket) => ({ bucket })));
  assert.equal(of('pass', 'pending', 'cancel'), 'fail');
  assert.equal(of('pass', 'pending', 'skipping'), 'pending');
  assert.equal(of('pass', 'skipping'), 'pass');
  assert.equal(of('skipping'), null);
  assert.equal(ciState([]), null);
});

const lines = (...xs) => xs.map((x) => JSON.stringify(x)).join('\n');
const assistant = (ts, content, usage) => ({ type: 'assistant', timestamp: ts, message: { content, usage } });
const result = (id) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] } });

test('an answered tool use is not pending; the unanswered one is', () => {
  const t = parseTranscript(lines(
    { type: 'ai-title', aiTitle: 'Prod repair' },
    assistant('2026-09-28T01:00:00Z', [{ type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'ls' } }]),
    result('a'),
    assistant('2026-09-28T01:05:00Z', [
      { type: 'text', text: 'Two options.' },
      { type: 'tool_use', id: 'b', name: 'AskUserQuestion', input: { questions: [{ question: 'Which?', header: 'Pick', options: [{ label: 'A' }] }] } },
    ], { input_tokens: 2, cache_read_input_tokens: 90000, cache_creation_input_tokens: 500 }),
  ));
  assert.equal(t.title, 'Prod repair');
  assert.equal(t.ctx, 90502);
  assert.equal(t.lastText, 'Two options.');
  assert.equal(t.pending.kind, 'question');
  assert.equal(t.pending.questions[0].question, 'Which?');
  assert.equal(summarize({ status: 'blocked', pending: t.pending }), 'Which?');
});

test('a new prompt blanks the last message until the reply; tool results, meta lines and task-notifications do not', () => {
  const said = (text) => assistant('2026-09-28T01:00:00Z', [{ type: 'text', text }]);
  const prompt = (content, extra) => ({ type: 'user', message: { content }, ...extra });
  assert.equal(parseTranscript(lines(said('old'), prompt('next?'))).lastText, null);
  assert.equal(parseTranscript(lines(said('old'), prompt('next?'), said('new'))).lastText, 'new');
  assert.equal(parseTranscript(lines(said('old'), result('a'))).lastText, 'old');
  assert.equal(parseTranscript(lines(said('old'), prompt('caveat', { isMeta: true }))).lastText, 'old');
  assert.equal(parseTranscript(lines(said('old'), prompt('<local-command-stdout></local-command-stdout>'))).lastText, 'old');
  assert.equal(parseTranscript(lines(said('Ask: merge #1?'), prompt('<task-notification><task-id>a</task-id></task-notification>'))).lastText, 'Ask: merge #1?');
});

test('promptAt: a typed or peer prompt counts; a task-notification, tool result or meta line does not', () => {
  const prompt = (at, content, extra) => ({ type: 'user', timestamp: at, message: { content }, ...extra });
  const at = (...ls) => parseTranscript(lines(...ls)).promptAt;
  assert.equal(at(prompt('T1', 'go on')), 'T1');
  assert.equal(at(prompt('T1', '<cross-session-message from-name="lead">Merge #1240.</cross-session-message>')), 'T1');
  assert.equal(at(prompt('T1', [{ type: 'text', text: '/nw-iterate 1278' }])), 'T1');
  assert.equal(at(prompt('T1', 'go on'), prompt('T2', '<task-notification><task-id>a</task-id></task-notification>')), 'T1');
  assert.equal(at(prompt('T1', 'go on'), result('a')), 'T1');
  assert.equal(at(prompt('T1', 'go on'), prompt('T2', 'reminder', { isMeta: true })), 'T1');
  assert.equal(at(prompt('T1', '<local-command-stdout></local-command-stdout>')), null);
  const peer = parseTranscript(lines(prompt('T1', 'go on'), prompt('T2', '<cross-session-message from-name="p">done</cross-session-message>')));
  assert.deepEqual([peer.promptAt, peer.directPromptAt], ['T2', 'T1']);
});

test('a PR handed to another session by SendMessage is no longer this one\'s', () => {
  const link = (n) => ({ type: 'pr-link', prNumber: n, prUrl: `https://github.com/o/r/pull/${n}`, prRepository: 'o/r' });
  const send = (message) => assistant('x', [{ type: 'tool_use', id: 's', name: 'SendMessage', input: { to: 'northwind-fe', message } }]);
  const t = parseTranscript(lines(link(1278), send('Please run `/nw-iterate RMM-255` on PR #1278.'), link(1278)));
  assert.equal(t.pr, null);
  assert.equal(parseTranscript(lines(link(1278), send('Please review PR #1300.'))).pr.number, 1278);
  assert.equal(parseTranscript(lines({ type: 'user', message: { content: 'iterate PR #1278' } }, send('/nw-iterate 1278'))).prRef, null);
  // A peer reporting back on its own PR keeps it.
  assert.equal(parseTranscript(lines(link(1337), send('MERGE-READY: PR #1337 at dfc745061. CI 5/5 green.'))).pr.number, 1337);
  assert.equal(parseTranscript(lines(link(1337), send('CLAIMED: PR #1337 is now owned by this /nw-iterate session.'))).pr.number, 1337);
  // Or saying where the work resumes: that's not a hand-off either.
  assert.equal(parseTranscript(lines(link(454), send('PR open: #454. The review loop resumes in a fresh `/acme-iterate ACME-406`.'))).pr.number, 454);
  assert.equal(parseTranscript(lines(link(454), send('Stopping at Step 5.6; resume with /acme-iterate 454 in a fresh session.'))).pr.number, 454);
});

test('sidechain lines and a torn first line are ignored', () => {
  const t = parseTranscript('{"type":"assi\n' + lines(
    { ...assistant('2026-09-28T01:00:00Z', [{ type: 'text', text: 'sub' }]), isSidechain: true },
    assistant('2026-09-28T01:00:00Z', [{ type: 'text', text: 'main' }]),
  ));
  assert.equal(t.lastText, 'main');
  assert.equal(t.pending, null);
});

test('permission pending summarises by description, else the command', () => {
  const t = parseTranscript(lines(assistant('x', [{ type: 'tool_use', id: 'c', name: 'Bash', input: { command: 'rm -rf build' } }])));
  assert.equal(summarize({ status: 'blocked', pending: t.pending }), 'Bash: rm -rf build');
});

test('blocked with nothing in the transcript reads the question off the screen', () => {
  const screen = '⏺ I stopped.\n ☐ Report role\n\n│ Is that the intended final behavior?\n\n❯ 1. Yes\n  2. No\n';
  assert.equal(summarize({ status: 'blocked', pending: null, screen }), 'Is that the intended final behavior?');
  assert.equal(summarize({ status: 'blocked', pending: null, screen: 'Allow this?\n 1. Yes' }), 'Allow this?');
});

test('done rows summarise with the first non-blank line of the last message', () => {
  assert.equal(summarize({ status: 'done', lastText: '\n#1201 is merged.\nmore' }), '#1201 is merged.');
  assert.equal(summarize({ status: 'done', lastText: '## **PR #12** is `green`\nmore' }), 'PR #12 is green');
  assert.equal(summarize({ status: 'done', lastText: '```\nlog\n```' }), 'log');
  assert.equal(summarize({ status: 'done', lastText: 'opened [fe #454](https://x/454)' }), 'opened fe #454');
  assert.equal(summarize({ status: 'done', lastText: '| a | b |\n- first point' }), 'first point');
});

test('first prompt skips hook noise, meta lines and image placeholders', () => {
  const text = [
    { type: 'attachment' },
    { type: 'user', isMeta: true, message: { content: 'caveat' } },
    { type: 'user', message: { content: '<local-command-stdout>x</local-command-stdout>' } },
    { type: 'user', message: { content: [{ type: 'text', text: '[Image #1]fix the\n  row layout' }, { type: 'image' }] } },
  ].map((e) => JSON.stringify(e)).join('\n');
  assert.equal(firstPromptIn(text), 'fix the row layout');
  const clear = JSON.stringify({ type: 'user', message: { content: '<command-name>/clear</command-name><command-args></command-args>' } });
  const cmd = `${clear}\n${JSON.stringify({ type: 'user', message: { content: '<command-name>/next</command-name><command-args>ACME-61</command-args>' } })}`;
  assert.equal(firstPromptIn(cmd), '/next ACME-61');
});

test('assignment: ticket, then worktree branch, then title, then first prompt', () => {
  assert.equal(assignment({ customTitle: 'Dashboard polish', ticket: 'ACME-61' }), 'Dashboard polish');
  assert.equal(assignment({ ticket: 'ACME-61', title: 'x' }), 'ACME-61');
  assert.equal(assignment({ customTitle: 'acme-60', ticket: 'ACME-61' }), 'ACME-61');
  assert.equal(assignment({ customTitle: 'acme-61', ticket: 'ACME-61' }), 'acme-61');
  assert.equal(assignment({ cwd: '/p/acme-worktrees/acme-88-tos', title: 'x' }), 'acme-88-tos');
  assert.equal(assignment({ cwd: '/p/acme', title: 'Claude Code', firstPrompt: 'look at the UX' }), 'look at the UX');
  assert.equal(assignment({ cwd: '/p/acme', title: 'ACME-61 ticket wave', firstPrompt: 'go' }), 'ACME-61 ticket wave');
});

test('slug matches the label hook: dashes, cut at a word inside 32', () => {
  assert.equal(slug('War Room: rename & slugs!'), 'war-room-rename-slugs');
  assert.equal(slug('triage dashboard follow up tasks and more'), 'triage-dashboard-follow-up-tasks');
  assert.equal(slug('2026-04-05-stream-deck-plugin-build'), 'stream-deck-plugin-build');
});

test('cache is urgent only for big contexts inside the warn window', () => {
  const now = Date.parse('2026-09-29T12:00:00Z');
  const at = '2026-09-29T11:05:00Z'; // expires in 5m
  assert.equal(cacheInfo(at, 150000, now).urgent, true);
  assert.equal(cacheInfo(at, 20000, now).urgent, false);
  assert.equal(cacheInfo('2026-09-29T10:00:00Z', 150000, now).cold, true);
});

test('rank: tier, then cache urgency, then oldest wait', () => {
  const r = (pane, status, since, urgent = false) => ({ pane, status, since, cache: { urgent } });
  const out = rank([
    r('working', 'working', 1),
    r('done-new', 'done', 300),
    r('done-old', 'done', 100),
    r('done-hot', 'done', 500, true),
    r('blocked', 'blocked', 900),
    r('idle', 'idle', 1),
  ]).map((x) => x.pane);
  assert.deepEqual(out, ['blocked', 'done-hot', 'done-old', 'done-new', 'idle', 'working']);
});

test('a pane Herdr lost the session for is matched by directory and title', () => {
  const { matchSession } = require('./triage');
  const live = [{ sessionId: 'a', cwd: '/r' }, { sessionId: 'b', cwd: '/r' }, { sessionId: 'c', cwd: '/other' }];
  const titleOf = (id) => ({ a: 'Autoscale', b: 'Header' })[id];
  assert.strictEqual(matchSession({ cwd: '/r', terminal_title_stripped: 'Autoscale' }, live, titleOf), 'a');
  assert.strictEqual(matchSession({ cwd: '/r', terminal_title_stripped: '' }, live, titleOf), null);
  assert.strictEqual(matchSession({ cwd: '/other', terminal_title_stripped: '' }, live, titleOf), 'c');
  assert.strictEqual(matchSession({ cwd: '/r', terminal_title_stripped: 'Nope' }, live, titleOf), null);
});

test('turns count main-thread assistant lines, as the statusline does', () => {
  const text = lines(
    assistant('t', [{ type: 'text', text: 'a' }]),
    { ...assistant('t', [{ type: 'text', text: 'sub' }]), isSidechain: true },
    result('x'),
    assistant('t', [{ type: 'tool_use', id: 'y', name: 'Bash', input: {} }]),
  );
  assert.equal(countTurns(text), 2);
  assert.equal(countTurns(''), 0);
});

const withOffsets = (...es) => es.map((e, i) => ({ offset: i * 100, text: JSON.stringify(e) }));
const say = (content, extra = {}) => ({ type: 'assistant', message: { content }, ...extra });
const hear = (content, extra = {}) => ({ type: 'user', message: { content }, ...extra });

test('history: prompts, replies, and one line per tool call carrying its result', () => {
  const out = parseTurns(withOffsets(
    hear('fix the build'),
    say([{ type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'yarn build', description: 'Build it' } }]),
    hear([{ type: 'tool_result', tool_use_id: 't1', content: 'ok', is_error: false }]),
    say([{ type: 'tool_use', id: 't2', name: 'Read', input: { file_path: '/a/b/server.js' } }]),
    hear('<command-name>/compact</command-name>'),
    hear('<command-message>handoffs</command-message>\n<command-name>/handoffs</command-name>\n<command-args>continue rmm61-pass16-rerun</command-args>'),
    hear('<bash-input> git status</bash-input>'),
    hear('<bash-stdout>clean</bash-stdout><bash-stderr></bash-stderr>'),
    hear('meta', { isMeta: true }),
    say([{ type: 'text', text: 'subagent chatter' }], { isSidechain: true }),
  ));
  assert.deepEqual(out.map((e) => [e.kind, e.text || e.line]), [
    ['user', 'fix the build'], ['assistant', 'Looking.'], ['tool', 'Build it'], ['tool', 'server.js'], ['command', '/compact'],
    ['command', '/handoffs continue rmm61-pass16-rerun'],
    ['user', '! git status'],
  ]);
  assert.equal(out[2].result, 'ok');
  assert.equal(out[3].result, null); // still running, or its result is in a later page
});

test('history: a prompt typed mid-turn shows when absorbed, and as queued while it waits', () => {
  const q = (operation, content) => ({ type: 'queue-operation', operation, ...(content == null ? {} : { content }) });
  const out = parseTurns(withOffsets(
    hear('start'),
    q('enqueue', 'also this'),
    q('enqueue', '<task-notification>done</task-notification>'),
    q('remove', 'also this'),
    { type: 'attachment', attachment: { type: 'queued_command', prompt: 'also this' } },
    { type: 'attachment', attachment: { type: 'queued_command', prompt: '<task-notification>done</task-notification>' } },
    q('dequeue'),
    q('enqueue', [{ type: 'text', text: '[Image #1] and this' }, { type: 'image' }]),
  ));
  assert.deepEqual(out.map((e) => [e.kind, e.text]), [['user', 'start'], ['user', 'also this'], ['queued', '[Image #1] and this']]);
});

test('history pages back by byte offset without splitting lines', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hist-')), 't.jsonl');
  const big = 'x'.repeat(4000);
  fs.writeFileSync(file, Array.from({ length: 200 }, (_, i) => JSON.stringify(hear(`p${i} ${big}`))).join('\n') + '\n');
  const newest = history(file);
  assert.equal(newest.entries.length, 60);
  assert.ok(newest.entries.at(-1).text.startsWith('p199 '));
  assert.ok(newest.more);
  const older = history(file, { before: newest.start });
  assert.ok(older.entries.at(-1).text.startsWith('p139 '));
  const again = history(file, { from: newest.start });
  assert.deepEqual(again.entries.map((e) => e.key), newest.entries.map((e) => e.key));
  assert.equal(again.reset, false);
  // A page opened before a megabyte or more of image reads moves to the newest.
  fs.appendFileSync(file, Array.from({ length: 300 }, (_, i) => JSON.stringify(hear(`q${i} ${big}`))).join('\n') + '\n');
  const moved = history(file, { from: newest.start });
  assert.ok(moved.reset);
  assert.ok(moved.entries.at(-1).text.startsWith('q299 '));
});

test('the newest page keeps a prompt longer than the page', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hist-')), 't.jsonl');
  // A pasted image's base64 rides in its prompt's line.
  fs.writeFileSync(file, [hear('first'), hear(`image ${'x'.repeat(700 * 1024)}`), hear('last')].map((o) => JSON.stringify(o)).join('\n') + '\n');
  const newest = history(file);
  assert.deepEqual(newest.entries.map((e) => e.text.slice(0, 5)), ['first', 'image', 'last']);
  assert.equal(newest.more, false);
});

test('a page reset past a pasted image still holds a page of entries', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'hist-')), 't.jsonl');
  const lines = (os2) => os2.map((o) => JSON.stringify(o)).join('\n') + '\n';
  fs.writeFileSync(file, lines(Array.from({ length: 100 }, (_, i) => hear(`p${i}`))));
  const opened = history(file);
  // The send's base64, then the session reading the image back: past the forward cap.
  fs.appendFileSync(file, lines([hear(`image ${'x'.repeat(600 * 1024)}`), hear(`read ${'x'.repeat(600 * 1024)}`), hear('reply')]));
  const moved = history(file, { from: opened.start });
  assert.ok(moved.reset);
  assert.equal(moved.entries.length, 60);
  assert.equal(moved.entries.at(-1).text, 'reply');
});

test('a blocked screen yields its menu: cursor, descriptions, options past a separator', () => {
  const screen = [
    '  1. A reply list item, not a menu',
    '  2. Another',
    '←  ☒ Fixes  ☐ P14-22  ✔ Submit  →',
    '',
    '│ P14-22 isn\'t addressed, and the notice',
    '│ path changed. What should happen to it?',
    '',
    '  1. Waive, split out (Recommended)',
    '     Record it in the PR\'s Decisions section',
    '     and leave it to a follow-up.',
    '❯ 2. Fix in this PR',
    '     Add the freeze.',
    '  3. Type something.',
    '──────────',
    '  4. Chat about this',
    '',
    'Enter to select · Tab/Arrow keys to navigate · Esc to cancel',
  ].join('\n');
  assert.deepStrictEqual(menuFromScreen(screen), {
    question: 'P14-22 isn\'t addressed, and the notice path changed. What should happen to it?',
    tabs: [{ label: 'Fixes', done: true }, { label: 'P14-22', done: false }],
    clipped: false,
    submit: true,
    listSubmit: null,
    preview: false,
    shown: null,
    options: [
      { n: 1, label: 'Waive, split out (Recommended)', description: 'Record it in the PR\'s Decisions section and leave it to a follow-up.', cursor: false, checked: null },
      { n: 2, label: 'Fix in this PR', description: 'Add the freeze.', cursor: true, checked: null },
      { n: 3, label: 'Type something.', description: null, cursor: false, checked: null },
      { n: 4, label: 'Chat about this', description: null, cursor: false, checked: null },
    ],
  });
  assert.equal(menuFromScreen(' 1. a list\n 2. with no cursor\n'), null);
  // Seen live: a first launch in a folder. Its options carry no digits.
  const trust = [
    'you@host walter-trust-probe % claude',
    '───────────',
    ' Accessing workspace:',
    '',
    ' /private/tmp/walter-trust-probe',
    '',
    ' Quick safety check: Is this a project you created or one you trust?',
    '',
    ' ❯ No, exit',
    '   Yes, I trust this folder',
    '',
    ' Enter to confirm · Esc to cancel',
  ].join('\n');
  assert.equal(menuFromScreen(trust), null);
  assert.deepStrictEqual(trustFromScreen(trust), { folder: '/private/tmp/walter-trust-probe', keys: ['down', 'enter'] });
  assert.deepStrictEqual(trustFromScreen(trust.replace(' ❯ No', '   No').replace('   Yes', ' ❯ Yes'))?.keys, ['enter']);
  assert.equal(trustFromScreen(screen), null);
  // Seen live: an open AskUserQuestion, with neither it nor the reply above it in the transcript yet.
  const asked = [
    '❯ Reply with the sentence and then',
    '  ask me a question.',
    '',
    '⏺ Bash(git status)',
    '  ⎿  clean',
    '',
    '⏺ PROBE-TEXT is the latest',
    '  info, wrapped.',
    '',
    '⏺ And a second paragraph.',
    '',
    '────────────────────────────',
    ' ☐ Probe',
    '',
    'Pick one?',
    '',
    '❯ 1. A',
    '     Option A',
    '  2. B',
    '────────────────────────────',
    '  3. Chat about this',
    '',
    'Enter to select · ↑/↓ to navigate · Esc to cancel',
  ].join('\n');
  assert.equal(tailFromScreen(asked), 'PROBE-TEXT is the latest\ninfo, wrapped.\n\nAnd a second paragraph.');
  assert.equal(tailFromScreen(trust), null);
  assert.equal(tailFromScreen(asked.replace(/⏺ Bash[^\n]*\n[^\n]*\n\n/, '')), 'PROBE-TEXT is the latest\ninfo, wrapped.\n\nAnd a second paragraph.');
  assert.equal(tailFromScreen(asked.replace(/⏺ (PROBE|And)[^\n]*\n(  info[^\n]*\n)?/g, '')), null);
  // Its start ran off the pane's top: what's left, marked cut.
  const cut = asked.slice(asked.indexOf('  info, wrapped.'));
  assert.equal(tailFromScreen(cut), '…info, wrapped.\n\nAnd a second paragraph.');
  // Folded tool calls and a subagent's finish end the reply above them (acme-534, 10-23).
  const folded = ['⏺ Agent "Gather PR 492 review context" finished · 1m 35s', '', '  Ran 4 shell commands', '',
    '⏺ Checking whether inventory dates are date-only or timestamps. That decides whether the bot\'s UTC', '  finding is real.', '',
    '  Ran 3 shell commands', '⏺ The dates are date-only.', '', asked.slice(asked.indexOf('────'))].join('\n');
  assert.equal(tailFromScreen(folded), 'The dates are date-only.');
  // A table drawn in box characters keeps its lines in a fence (UGC refine, 11-18).
  const table = ['⏺ Two tickets:', '', '  ┌───┬──────┐', '  │ # │ Size │', '  ├───┼──────┤', '  │ 1 │ S    │', '  └───┴──────┘', '',
    '  Then the why.', '', asked.slice(asked.indexOf('────'))].join('\n');
  assert.equal(tailFromScreen(table), 'Two tickets:\n\n```\n┌───┬──────┐\n│ # │ Size │\n├───┼──────┤\n│ 1 │ S    │\n└───┴──────┘\n```\n\nThen the why.');
  assert.equal(menuFromScreen(null), null);
});

test('menuFromScreen keeps the preview box\'s text, a fence drawn as its bare code (seen live 11-05)', () => {
  const screen = [
    '│ Preview re-test: what do you see in Walter for this one? Each option has a preview with a command in',
    '│ it.',
    '',
    '❯ 1. TO RUN + previews            ┌──────────────────────────────────────────┐',
    '  2. TO RUN only                  │ gh auth status --hostname github.com     │',
    '  3. Neither                      └──────────────────────────────────────────┘',
    '',
    '                                  Notes: press n to add notes',
    '',
    'Enter to select · ↑/↓ to navigate · n to add notes · Esc to cancel',
  ].join('\n');
  const m = menuFromScreen(screen);
  assert.equal(m.shown, 'gh auth status --hostname github.com');
  assert.deepStrictEqual(m.options.map((o) => o.label), ['TO RUN + previews', 'TO RUN only', 'Neither']);
});

test('menuFromScreen reads a question with previews: the box and notes hint cut off, flagged for arrows', () => {
  // Seen live: picking here by digit sent nothing; its footer says Enter selects.
  const screen = [
    'How should it fit?',
    '',
    '❯ 1. Trailing spacer          ┌──────────────────────┐',
    '     (Recommended)            │ …the session finished │',
    '  2. Move to header           │ refactor and tests    │',
    '  3. Smaller overlay          │        [↑ mine] [↓]   │',
    '  4. Fixed reserved strip     │                       │',
    '                              │ long last line case:  │',
    '                              │        [↑ mine] [↓]   │',
    '                              └──────────────────────┘',
    '',
    '                              Notes: press n to add notes',
    '',
    '──────────────────────────────────────────────',
    '  Chat about this',
    '',
    'Enter to select · ↑/↓ to navigate · n to add notes · Esc to cancel',
  ].join('\n');
  const m = menuFromScreen(screen);
  assert.equal(m.preview, true);
  assert.equal(m.shown, '…the session finished\nrefactor and tests\n       [↑ mine] [↓]\n\nlong last line case:\n       [↑ mine] [↓]');
  assert.equal(m.question, 'How should it fit?');
  assert.deepStrictEqual(m.options.map((o) => [o.n, o.label, o.description, o.cursor]), [
    [1, 'Trailing spacer', '(Recommended)', true],
    [2, 'Move to header', null, false],
    [3, 'Smaller overlay', null, false],
    [4, 'Fixed reserved strip', null, false],
  ]);
});

test('menuFromScreen reads the /model picker, its ▔ edge not part of the question', () => {
  const screen = [
    '❯ /model',
    '▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔▔',
    '   Select model',
    '   Switch between Claude models.',
    '     1.  Opus 5.5               For complex work and everyday tasks',
    '   ❯ 2.  Haiku 5.5 ✔            Fastest for quick answers',
    '   ↓ 10. Opus 4.8               Best for everyday, complex tasks',
    '   Enter to set as default · s to use this session only · Esc to cancel',
  ].join('\n');
  const m = menuFromScreen(screen);
  assert.equal(m.question, 'Select model Switch between Claude models.');
  assert.deepEqual(m.options.map((o) => [o.n, o.cursor]), [[1, false], [2, true]]);
});

test('a multi-select menu counts without ❯ on an option: boxes, Next, footer', () => {
  const screen = [
    'Which follow-ups should I take?',
    '',
    '  1. [ ] #6 delete stale copy',
    '         Map kind D to FieldValue.delete().',
    '  2. [✔] #5 rules test (Recommended)',
    '  3. [ ] Type something',
    '     Next',
    '──────────',
    '  4. Chat about this',
    'Enter to select · Tab/Arrow keys to navigate · Esc to cancel',
  ].join('\n');
  const m = menuFromScreen(screen);
  assert.equal(m.question, 'Which follow-ups should I take?');
  assert.deepStrictEqual(m.options.map((o) => [o.n, o.label, o.checked]),
    [[1, '#6 delete stale copy', false], [2, '#5 rules test (Recommended)', true], [3, 'Type something', false], [4, 'Chat about this', null]]);
  assert.equal(m.options[0].description, 'Map kind D to FieldValue.delete().');
});

test('a menu cut off at the top of a short pane still parses, with no question', () => {
  const screen = '         test.\n  2. [ ] #5 rules test\n  3. [ ] Type something\n     Next\nEnter to select · Esc to cancel';
  const m = menuFromScreen(screen);
  assert.equal(m.question, null);
  assert.deepStrictEqual(m.options.map((o) => o.n), [2, 3]);
  assert.equal(menuFromScreen('Some reply text.\n  2. a list item\n  3. another\n'), null);
});

test('an orchestrated session: its PR from the prompt, its first prompt from the message', () => {
  const user = (c) => ({ type: 'user', message: { content: c } });
  const msg = 'Another Claude session sent a message:\n<cross-session-message from="uds:/x.sock" from-name="acme61-orch" from-mode="prompting">\nPlease run `/acme-iterate 1247` (ACME-268).\n</cross-session-message>';
  const text = lines(user('<task-notification> <task-id>b1</task-id></task-notification>'), user(msg));
  assert.equal(parseTranscript(text).prRef, 1247);
  assert.equal(firstPromptIn(text), '@acme61-orch: Please run `/acme-iterate 1247` (ACME-268).');
  assert.equal(parseTranscript(lines(user('look at PR #1250 then'))).prRef, 1250);
  assert.equal(parseTranscript(lines(user('no pr here, 2026 items'))).prRef, null);
});

test('nameFromPrompt: the start command names the spawn', () => {
  assert.equal(nameFromPrompt('/handoffs continue acme61-pass14-fix-round (orchestrate all other Acme sessions)'), 'acme61-pass14-fix-round');
  assert.equal(nameFromPrompt('/acme-iterate ACME-266'), 'acme-266');
  assert.equal(nameFromPrompt('/iterate #1249'), 'iterate-1249');
  assert.equal(nameFromPrompt('/iterate 1249', new Set(), (n) => (n === 1249 ? 'ACME-271' : null)), 'acme-271');
  assert.equal(nameFromPrompt('/iterate https://github.com/acme/app/pull/1249'), 'iterate-1249');
  assert.equal(nameFromPrompt('/orchestrate https://acme.atlassian.net/browse/ACME-585'), 'orchestrate-acme-585');
  assert.equal(nameFromPrompt('/orchestrate ACME-585 cap 3'), 'orchestrate-acme-585');
  assert.equal(nameFromPrompt('/next'), null);
  assert.equal(nameFromPrompt('Read the plan at /x/y.md and continue.'), null);
  assert.equal(nameFromPrompt('/acme-iterate ACME-266', new Set(['acme-266', 'acme-266-2'])), 'acme-266-3');
});

test('MCP servers fold the deferred-tool deltas, sidechains aside, and resume where the last scan stopped', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-')), 't.jsonl');
  const delta = (o, extra = {}) => JSON.stringify({ ...extra, attachment: { type: 'deferred_tools_delta', addedNames: [], removedNames: [], readdedNames: [], failedMcpServers: [], pendingMcpServers: [], ...o } });
  fs.writeFileSync(file, [
    delta({ addedNames: ['Monitor', 'mcp__whoop__get_today', 'mcp__whoop__get_trend', 'mcp__claude_ai_Slack__slack_send_message'] }),
    delta({ addedNames: ['mcp__ghost__x'] }, { isSidechain: true }),
    JSON.stringify({ type: 'user', message: { content: 'é '.repeat(10) } }),
  ].join('\n') + '\n');
  assert.deepStrictEqual(mcpServers(file), { servers: [{ name: 'claude_ai_Slack', tools: 1 }, { name: 'whoop', tools: 2 }], failed: [], needsAuth: [], pending: [] });
  fs.appendFileSync(file, delta({ removedNames: ['mcp__claude_ai_Slack__slack_send_message'], failedMcpServers: ['posthog'] }) + '\n' + delta({ addedNames: ['mcp__half__y'] }));
  assert.deepStrictEqual(mcpServers(file), { servers: [{ name: 'whoop', tools: 2 }], failed: [{ name: 'posthog' }], needsAuth: [], pending: [] });
  // The half-written line finishes, then a failure as Claude Code writes one now.
  fs.appendFileSync(file, '\n' + delta({ failedMcpServers: [{ name: 'crisp', errorCode: 'CERT_HAS_EXPIRED', error: 'certificate has expired' }], needsAuthMcpServers: ['sentry'] }) + '\n');
  assert.deepStrictEqual(mcpServers(file), { servers: [{ name: 'half', tools: 1 }, { name: 'whoop', tools: 2 }], failed: [{ name: 'crisp', error: 'certificate has expired' }], needsAuth: ['sentry'], pending: [] });
});

test("an orchestrator's reply names the sessions to clear and the ones it waits on, by peer name", () => {
  const row = (name, peer, status = 'done', extra = {}) => ({ pane: `w4:${name}`, name, peer, status, fresh: false, ...extra });
  const rows = [
    row('orch', 'acme-aa'), row('acme4', 'acme-8e'), row('acme3', 'acme-d6'), row('acme9', 'acme-5d'),
    row('acme6', 'acme-c9', 'working'), row('acme5', 'acme-dc', 'working'), row('acme1', 'acme-16', 'idle', { fresh: true }),
    row('skills', 'claude-skills-8e'),
  ];
  const text = 'All merged. You can now clear acme-8e, d6, 5d and 16. Waiting on 4: L5-r1 and L5-r2 (c9), and L5-r3 and L6-r1 (dc).';
  const got = namedPeers(text, rows, 'w4:orch');
  assert.deepEqual(got.clear.map((r) => r.name), ['acme4', 'acme3', 'acme9']); // acme1 is already fresh
  assert.deepEqual(got.waiting.map((r) => r.name), ['acme6', 'acme5']);
  // A suffix two projects share resolves to the project the reply last named in full.
  assert.deepEqual(namedPeers('Clear claude-skills-ef, then 8e.', [...rows, row('skills2', 'claude-skills-ef')], 'w4:orch').clear.map((r) => r.name), ['skills2', 'skills']);
  assert.equal(namedPeers("Don't clear acme-8e yet.", rows, 'w4:orch'), null);
  assert.equal(namedPeers('acme-8e is still running.', rows, 'w4:orch'), null);
});

test("a one-question multi-select still has its Submit step, which nothing on the question names", () => {
  const screen = [
    '←  ☒ Fixes  ✔ Submit  →',
    '',
    'Which fixes should I apply to #1272?',
    '',
    '❯ 1. [✔] hoist getConfig (Recommended)',
    '  2. [✔] drop dead phone dedupe',
    '  3. [ ] None — leave as-is',
    '',
    '  Submit',
    '',
    'Enter to select · Tab/Arrow keys to navigate · Esc to cancel',
  ].join('\n');
  const m = menuFromScreen(screen);
  assert.equal(m.submit, true);
  assert.deepEqual(m.tabs, [{ label: 'Fixes', done: true }]);
  assert.equal(menuFromScreen(screen.replace('←  ☒ Fixes  ✔ Submit  →\n', '')).submit, false);
});

test('a heading that says close, over a code block of peers, names them all; "keep these open" names none', () => {
  const row = (name, peer, status = 'done') => ({ pane: `w4:${name}`, name, peer, status, fresh: false });
  const rows = [row('orch', 'ACME-61'), row('acme7', 'acme-a7'), row('acme4', 'acme-8e'), row('acme6', 'acme-c9', 'idle'),
    row('skills2', 'claude-skills-ef'), row('fe', 'northwind-api-f8')];
  const text = [
    'Sessions to close, by name and session ref:', '', '```', 'acme-a7   [fa068c]', 'acme-8e   [d75459]', 'acme-c9   [d39ff1]', '```', '',
    'Keep these open, since they aren\'t part of ACME-61: `claude-skills-ef [6180b5]` and `northwind-api-f8 [49bbfc]`.', '',
    'All three are safe to close.', '', '`/clear` here when you\'re ready.',
  ].join('\n');
  assert.deepEqual(namedPeers(text, rows, 'w4:orch').clear.map((r) => r.name), ['acme7', 'acme4', 'acme6']);
  const bullets = 'Safe to clear:\n- acme-a7 — merged.\n- acme-8e — merged.\n\nKeep claude-skills-ef.';
  assert.deepEqual(namedPeers(bullets, rows, 'w4:orch').clear.map((r) => r.name), ['acme7', 'acme4']);
});

test('subagents: running until the parent hears back, by the way each was launched', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sub-'));
  const file = path.join(root, 's.jsonl');
  const dir = path.join(root, 's', 'subagents');
  fs.mkdirSync(dir, { recursive: true });
  const agent = (id, toolUseId, requestShape) => {
    fs.writeFileSync(path.join(dir, `agent-${id}.jsonl`), '{}\n');
    fs.writeFileSync(path.join(dir, `agent-${id}.meta.json`), JSON.stringify({ agentType: 'Explore', description: id, toolUseId, requestShape, model: 'haiku' }));
  };
  agent('fg', 'toolu_fg', 'foreground');
  agent('bg', 'toolu_bg', 'background');
  agent('bgdone', 'toolu_bgdone', 'background');
  // A background launch gets its tool_result at once; only the notification ends it.
  fs.writeFileSync(file, [
    JSON.stringify(hear([{ type: 'tool_result', tool_use_id: 'toolu_bg', content: 'launched' }])),
    JSON.stringify({ type: 'queue-operation', operation: 'enqueue', content: '<task-notification><tool-use-id>toolu_bgdone</tool-use-id></task-notification>' }),
  ].join('\n') + '\n');
  const state = () => Object.fromEntries(subagents(file).map((a) => [a.id, a.running]));
  assert.deepEqual(state(), { fg: true, bg: true, bgdone: false });
  fs.appendFileSync(file, JSON.stringify(hear([{ type: 'tool_result', tool_use_id: 'toolu_fg', content: 'found it' }])) + '\n');
  assert.deepEqual(state(), { fg: false, bg: true, bgdone: false });
  assert.deepEqual(subagents(file, Date.now() + 16 * 60 * 1000).map((a) => a.running), [false, false, false]);
});

test('mcpSources: scope by directory, local over project over user', () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-home-'));
  const repo = path.join(home, 'src', 'be');
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({
    mcpServers: { atlassian: {}, shared: {} },
    projects: { [repo]: { mcpServers: { productmcp: {}, shared: {} } }, [path.join(home, 'src', 'fe')]: { mcpServers: { pencil: {} } } },
  }));
  fs.writeFileSync(path.join(repo, '.mcp.json'), JSON.stringify({ mcpServers: { 'postmark-sandbox': {}, sentry: {} } }));
  const src = mcpSources(path.join(repo, 'sub'), home);
  assert.deepStrictEqual(Object.fromEntries(src), { atlassian: 'user', shared: 'local', 'postmark-sandbox': 'project', sentry: 'project', productmcp: 'local' });
  const m = withSources({ servers: [{ name: 'atlassian', tools: 3 }, { name: 'claude_ai_Slack', tools: 1 }], failed: [{ name: 'sentry' }], needsAuth: [], pending: [] }, src);
  assert.deepStrictEqual(m.servers.map((s) => s.source), ['user', 'claude.ai']);
  assert.deepStrictEqual(m.missing.map((s) => s.name), ['postmark-sandbox', 'productmcp', 'shared']);
});

test('parseTranscript: background tasks until notified, and every PR linked', () => {
  const lines = [
    { type: 'assistant', timestamp: 't1', message: { content: [
      { type: 'tool_use', id: 'toolu_a', name: 'Bash', input: { command: 'ci-wait 1', description: 'Wait for CI', run_in_background: true } },
      { type: 'tool_use', id: 'toolu_b', name: 'Monitor', input: { description: 'Watch deploy' } },
      { type: 'tool_use', id: 'toolu_c', name: 'Bash', input: { command: 'ls' } },
    ] } },
    { type: 'user', message: { content: '<task-notification><tool-use-id>toolu_a</tool-use-id><status>completed</status></task-notification>' } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_d', name: 'Bash', input: { command: 'cd ../fe && gh pr create --fill' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_d', content: 'https://github.com/o/fe/pull/416\n' }] } },
    { type: 'pr-link', prNumber: 327, prUrl: 'https://github.com/o/be/pull/327', prRepository: 'o/be' },
    { type: 'pr-link', prNumber: 416, prUrl: 'https://github.com/o/fe/pull/416', prRepository: 'o/fe' },
    { type: 'pr-link', prNumber: 327, prUrl: 'https://github.com/o/be/pull/327', prRepository: 'o/be' },
  ];
  const t = parseTranscript(lines.map((l) => JSON.stringify(l)).join('\n'));
  assert.deepEqual(t.background, [{ tool: 'Monitor', what: 'Watch deploy', at: 't1' }]);
  assert.deepEqual(t.prs.map((p) => [p.number, p.repo]), [[416, 'o/fe'], [327, 'o/be']]);
  assert.equal(t.pr.number, 327);
});

test('parseTranscript: a PR iterate-tail ship opened is the session\'s PR (no pr-link is written for it)', () => {
  const lines = [
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_s', name: 'Bash', input: { command: 'cd ../wt && ~/.claude/bin/iterate-tail ship --message-file m --title T --body-file b' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_s', content: 'committed: 3 files\nSHIPPED o/fe#816 https://github.com/o/fe/pull/816 commit=a8683ec4 verify=pass draft=y\n' }] } },
  ];
  const t = parseTranscript(lines.map((l) => JSON.stringify(l)).join('\n'));
  assert.deepEqual(t.pr, { number: 816, url: 'https://github.com/o/fe/pull/816', repo: 'o/fe' });
});

test('resumable: stopped, named conversations not since resumed, newest first', () => {
  const now = Date.parse('2026-10-12T15:00:00Z');
  const e = (at, action, session, title = 'Fix login', cwd = '/r') => ({ at: `2026-10-${at}Z`, action, session, title, cwd, name: session });
  const log = [
    e('08T12:00:00', 'stop', 'old'), // past the window
    e('12T10:00:00', 'stop', 'a'),
    e('12T10:01:00', 'stop', 'blank', 'Claude Code'),
    e('12T10:02:00', 'stop', 'b'),
    e('12T10:03:00', 'stop', 'c'),
    e('12T10:04:00', 'clear', 'c'), // resumed, then cleared: settled
    e('12T10:05:00', 'stop', 'd', 'Elsewhere', '/nowhere'),
    e('12T10:06:00', 'clear', 'e'),
    e('12T10:07:00', 'stop', 'live'),
  ];
  const out = resumable(log, ['live'], [{ label: 'r', cwds: ['/r'] }], now);
  assert.deepStrictEqual(out.map((x) => x.session), ['b', 'a']);
  assert.strictEqual(out[0].space, 'r');
});

test('jiraMoves: a move left to you, not one made', () => {
  assert.deepStrictEqual(jiraMoves("After merging, I'd move RMM-221 to Code Complete. It shouldn't go to Done"),
    [{ key: 'RMM-221', status: 'Code Complete' }]);
  assert.deepStrictEqual(jiraMoves("haven't started CI waiting, and haven't moved RMM-267 to In Progress. I've told"),
    [{ key: 'RMM-267', status: 'In Progress' }]);
  assert.deepStrictEqual(jiraMoves('I moved RMM-12 to Done.'), []);
  assert.deepStrictEqual(jiraMoves('Want me to move **PM-9** to **QA**?'), [{ key: 'PM-9', status: 'QA' }]);
  assert.deepStrictEqual(jiraMoves(null), []);
});

test('plainScreen reads an ANSI screen as Herdr reads it plain', () => {
  const ansi = '\x1b[0m\x1b[38;2;177;185;249m❯ \x1b[0m1. Hold   \r\n❯ \r\n';
  assert.equal(plainScreen(ansi), '❯ 1. Hold\n❯\n');
  assert.equal(plainScreen(null), null);
});

test('suggestionFromScreen takes the dim text in the last prompt box, not a placeholder or typed text', () => {
  const rule = '\x1b[0m\x1b[38;2;136;136;136m────────\x1b[0m\r\n';
  const box = (line) => `\x1b[38;5;246m\x1b[48;5;237m❯ \x1b[38;5;231man earlier prompt\x1b[39m\r\n${rule}${line}\r\n${rule}  status line\r\n`;
  assert.equal(suggestionFromScreen(box('❯ \x1b[0m\x1b[2mrun the tests\x1b[0m')), 'run the tests');
  // The cursor's inverse cell on its first letter, and a 38;2 colour whose numbers include a 2.
  assert.equal(suggestionFromScreen(box('❯ \x1b[7mr\x1b[0m\x1b[38;2;2;2;2m\x1b[2mun them\x1b[0m')), 'run them');
  assert.equal(suggestionFromScreen(box('❯ \x1b[0m\x1b[2mTry "edit install.sh to..."\x1b[0m')), null);
  assert.equal(suggestionFromScreen(box('❯ typed by hand')), null);
  assert.equal(suggestionFromScreen(box('❯ ')), null);
  assert.equal(suggestionFromScreen(box('❯ \x1b[2mcommit this and\x1b[0m\r\n  \x1b[2mopen the PR\x1b[0m')), 'commit this and open the PR');
  assert.equal(suggestionFromScreen(null), null);
});

test('boxFromScreen reads what sits unsent in the last prompt box', () => {
  const rule = '────────\n';
  const box = (line) => `❯ an earlier prompt\n${rule}${line}\n${rule}  status line\n`;
  assert.equal(boxFromScreen(box('❯ [Image #1] [Image #2]')), '[Image #1] [Image #2]');
  assert.equal(boxFromScreen(box('❯ \x1b[2mlook at\x1b[0m\n  [Image #3]')), 'look at [Image #3]');
  assert.equal(boxFromScreen(box('❯ ')), '');
  assert.equal(boxFromScreen('no box here'), null);
  assert.equal(boxFromScreen(null), null);
});

test('modelLabel shortens a model id as the statusline does', () => {
  assert.equal(modelLabel('claude-opus-5-5'), 'O5.5');
  assert.equal(modelLabel('claude-sonnet-5-5[1m]'), 'S5.5');
  assert.equal(modelLabel('claude-haiku-4-5-20251001'), 'H4.5');
  assert.equal(modelLabel('claude-fable-5'), 'F5');
  assert.equal(modelLabel(null), null);
});

test('a reply queued mid-turn moves queueAt, which nothing else moves', () => {
  const q = (operation, timestamp) => ({ type: 'queue-operation', operation, timestamp, content: 'merge 1315' });
  assert.equal(parseTranscript(lines(assistant('2026-10-13T15:16:00Z', [{ type: 'text', text: 'hi' }]))).queueAt, null);
  assert.equal(parseTranscript(lines(q('enqueue', '2026-10-13T15:16:48Z'))).queueAt, '2026-10-13T15:16:48Z');
  assert.equal(parseTranscript(lines(q('enqueue', '2026-10-13T15:16:48Z'), q('remove', '2026-10-13T15:17:17Z'))).queueAt, '2026-10-13T15:17:17Z');
});

test('a finished pane stays done through Herdr re-detecting its agent, and only then', () => {
  const run = (polls, hold = null) => polls.map(([status, extra = {}], i) => {
    const prev = i ? polls[i - 1].out : 'done';
    const r = redetected(hold, { status, prev, focused: false, session: 's1', now: 1000 * i, ...extra });
    hold = r.hold; polls[i].out = r.status; return r.status;
  });
  // done -> unknown -> idle, as on 10-13 at 11:33:46: held, and stays held while idle.
  assert.deepEqual(run([['unknown'], ['idle'], ['idle', { now: 60000 }], ['idle', { now: 3600000 }]]), ['done', 'done', 'done', 'done']);
  // Held until a turn starts, a question shows, or you move to the pane.
  assert.deepEqual(run([['unknown'], ['idle'], ['working'], ['idle']]), ['done', 'done', 'working', 'idle']);
  assert.deepEqual(run([['unknown'], ['idle'], ['blocked']]), ['done', 'done', 'blocked']);
  assert.deepEqual(run([['unknown'], ['idle'], ['idle', { focused: true }], ['idle']]), ['done', 'done', 'idle', 'idle']);
  // Claude Code exited: unknown past the window is unknown.
  assert.deepEqual(run([['unknown'], ['unknown', { now: 16000 }]]), ['done', 'unknown']);
  // Restarted in the pane: a new session is not a finished one.
  assert.deepEqual(run([['unknown'], ['idle', { session: 's2' }]]), ['done', 'idle']);
  // The converse: visiting a done pane moves it straight to idle, no blip, nothing held.
  assert.deepEqual(run([['idle', { focused: true }], ['idle']]), ['idle', 'idle']);
  // An idle pane that blips stays as Herdr says.
  assert.deepEqual(redetected(null, { status: 'unknown', prev: 'idle', focused: false, session: 's1', now: 0 }), { status: 'unknown', hold: null });
});

test('a multi-select keeps its in-list Submit, and a question cut by the screen top says so', () => {
  const screen = [
    '│ should be fixed before it\'s ready to merge (round 3 of 3)?',
    '',
    '❯ 1. [✔] Small fixes (Recommended)',
    '         Reset counters.',
    '  2. [ ] ConnectedAccounts test',
    '  3. [ ] Type something',
    '     Submit',
    '──────────',
    '  4. Chat about this',
    '',
    'Enter to select · Tab/Arrow keys to navigate · Esc to cancel',
  ].join('\n');
  const m = menuFromScreen(screen);
  assert.equal(m.clipped, true);
  assert.deepStrictEqual(m.listSubmit, { label: 'Submit', after: 3, cursor: false });
  assert.deepStrictEqual(m.options.map((o) => o.n), [1, 2, 3, 4]);
  const onIt = menuFromScreen(['──────────', '│ Pick some?', '', ...screen.split('\n').slice(2)].join('\n').replace('❯ 1.', '  1.').replace('     Submit', '   ❯ Submit'));
  assert.equal(onIt.clipped, false);
  assert.equal(onIt.listSubmit.cursor, true);
});

test('parseTranscript keeps the last branch and directory the session ran on, and the PRs it handed off', () => {
  const at = (gitBranch, cwd) => ({ type: 'user', message: { content: 'go' }, gitBranch, cwd });
  const hand = assistant('2026-10-16T01:00:00Z', [{ type: 'tool_use', id: 's', name: 'SendMessage', input: { message: '/nw-iterate 1278' } }]);
  const t = parseTranscript(lines(at('main', '/r'), at('RMM-61-the vendor', '/r-wt'), hand));
  assert.equal(t.branch, 'RMM-61-the vendor');
  assert.equal(t.gitCwd, '/r-wt');
  assert.deepEqual(t.handed, [1278]);
});

test('a named clear: a bare suffix in prose names nobody, a PR number names its peer, and an open PR is held', () => {
  const row = (name, peer, pr, extra = {}) => ({ pane: `w4:${name}`, name, peer, status: 'done', fresh: false, pr: pr && { number: pr, prState: 'MERGED' }, ...extra });
  const rows = [row('orch', 'ACME-61'), row('acme4', 'acme-8e', 1293), row('acme5', 'acme-be', 1294), row('acme6', 'acme-c9', 1295, { pr: { number: 1295, prState: 'OPEN' } })];
  // "be" is a word here, not acme-be.
  assert.deepEqual(namedPeers('Clear acme-8e. It should be fine to close.', rows, 'w4:orch').clear.map((r) => r.name), ['acme4']);
  assert.deepEqual(namedPeers('#1293 and #1294 merged, so clear them: #1293, #1294.', rows, 'w4:orch').clear.map((r) => r.name), ['acme4', 'acme5']);
  const held = namedPeers('Clear acme-8e and acme-c9.', rows, 'w4:orch');
  assert.deepEqual(held.clear.map((r) => r.name), ['acme4']);
  assert.deepEqual(held.held.map((r) => [r.name, r.pr]), [['acme6', 1295]]);
});

test('subagent PRs: a gh pr create a subagent ran is the session\'s PR when it linked none', () => {
  const lines = [
    { timestamp: '2026-10-19T01:00:00Z', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'gh pr create --fill' } }] } },
    { timestamp: '2026-10-19T01:00:05Z', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'https://github.com/acme/web/pull/454\n' }] } },
    { timestamp: '2026-10-19T01:01:00Z', message: { content: [{ type: 'tool_use', id: 't2', name: 'Bash', input: { command: 'gh pr view 12' } }] } },
    { timestamp: '2026-10-19T01:01:05Z', message: { content: [{ type: 'tool_result', tool_use_id: 't2', content: 'https://github.com/acme/web/pull/12' }] } },
  ].map((l) => JSON.stringify(l)).join('\n');
  const subs = prsCreatedIn(lines);
  assert.deepEqual(subs.map((p) => p.number), [454]);
  assert.equal(withSubagentPrs({ pr: null, prs: [] }, subs).pr.url, 'https://github.com/acme/web/pull/454');
  const own = { number: 9, url: 'https://github.com/acme/web/pull/9', repo: 'acme/web' };
  assert.equal(withSubagentPrs({ pr: own, prs: [own] }, subs).pr, own);
  assert.equal(withSubagentPrs({ pr: own, prs: [own] }, subs).prs.length, 2);
  assert.equal(withSubagentPrs({ pr: null, prs: [], handed: [454] }, subs).pr, null);
});
