// The web's command finder (web/src/commands.js), on what live questions held (11-04).
const test = require('node:test');
const assert = require('node:assert');
const { commandsIn, scriptsIn, toRun, runnableBlock } = require('./web/src/commands.js');

test('scriptsIn takes a finished reply\'s script run and leaves its other commands', () => {
  const reply = 'I checked with `git log -3`.\n\nRun in a companion shell: bash /tmp/alex-invite-status/run.sh\n\nAsk: run it and say "done"';
  assert.deepEqual(scriptsIn(reply), ['bash /tmp/alex-invite-status/run.sh']);
  assert.deepEqual(scriptsIn('```\nbash /tmp/x/run.sh\n```'), ['bash /tmp/x/run.sh']);
  assert.deepEqual(scriptsIn('Ran `yarn test`; all green.'), []);
  assert.deepEqual(scriptsIn(null), []);
});

test('commandsIn takes a script run named in prose, unquoted, and leaves a mention of bash', () => {
  const q = 'ACME-905 pre-merge check: did you run the read-only prod count (bash /tmp/ACME-905-uid-count/run.sh)? It counts profiles.';
  assert.deepEqual(commandsIn(q), ['bash /tmp/ACME-905-uid-count/run.sh']);
  assert.deepEqual(commandsIn('run `bash /tmp/x/run.sh` (bash /tmp/x/run.sh)'), ['bash /tmp/x/run.sh']);
  assert.deepEqual(commandsIn('the hook runs in bash and calls sh on it', 'see /tmp/x/run.sh'), []);
});

test('commandsIn takes a question\'s inline commands, as the screen drew them (backticks kept)', () => {
  const q = 'Live test 1 (no need to run anything): to log the CLI in, run `gh auth login --web` in the shell, then pick an option. Plain-text form of the same: run gh auth status afterwards.';
  assert.deepEqual(commandsIn(q, 'Copy then `gh auth status` to confirm', 'Or type ! git status in the reply box'), ['gh auth login --web', 'gh auth status']);
});

test('commandsIn takes a preview\'s fenced blocks whole, once each, and leaves code that is not a command', () => {
  const a = '```\ngh auth login --hostname github.com --web\n```\nthen:\n```\ngh auth status\n```';
  const b = '```\necho "$GH_TOKEN" | gh auth login --with-token\n```';
  const code = '```js\nconst x = 1;\n```\nand `git` and `--apply` and `/handoffs continue x`';
  assert.deepEqual(commandsIn(a, b, code, a), ['gh auth login --hostname github.com --web', 'gh auth status', 'echo "$GH_TOKEN" | gh auth login --with-token']);
});

test('a `! cmd` is run without its !, and a block labelled as another language is not run', () => {
  assert.deepEqual(commandsIn('then `! gh auth login`'), ['! gh auth login']);
  assert.equal(toRun('! gh auth login'), 'gh auth login');
  assert.equal(runnableBlock('python', 'gh auth status'), false);
  assert.equal(runnableBlock('bash', 'gh auth status\ngh pr list'), true);
});

test('refence fences a screen tail\'s bare command paragraph, and leaves prose with a flag in it', async () => {
  const { refence } = await import('./web/src/commands.js');
  const tail = 'Landlords and tenants send separately: --live sends to landlords, --live-tenants sends to tenants.\n\nThis run updates the landlord template and sends nothing:\n\nbash /tmp/rmm294-template2/run.sh';
  const out = refence(tail);
  assert.ok(out.endsWith('\n\n```\nbash /tmp/rmm294-template2/run.sh\n```'));
  assert.ok(out.startsWith('Landlords and tenants send separately: --live'));
  assert.deepEqual(commandsIn(out), ['bash /tmp/rmm294-template2/run.sh']);
  assert.deepEqual(commandsIn('then run `bash /tmp/x/run.sh`'), ['bash /tmp/x/run.sh']);
  assert.equal(refence('git is fine here.'), 'git is fine here.');
});
