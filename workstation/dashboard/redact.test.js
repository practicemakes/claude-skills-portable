'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { redact } = require('./redact');

test('redact: blanks secret-shaped text, keeps the rest', () => {
  assert.equal(redact('! export API_KEY=abc123def456'), '! export API_KEY=•••');
  assert.equal(redact('! FOO="a b c" make'), '! FOO=••• make');
  assert.equal(redact('PATH=$HOME/bin:$PATH x'), 'PATH=$HOME/bin:$PATH x');
  assert.equal(redact('use ghp_abcdefghijklmnop1234 now'), 'use ••• now');
  assert.equal(redact('https://x.io/a?token=s3cr3t&page=2'), 'https://x.io/a?token=•••&page=2');
  assert.equal(redact('key dGhpcyBpcyBhIHZlcnkgbG9uZyBzZWNyZXQgdmFsdWU='), 'key •••');
  assert.equal(redact('/Users/you/IdeaProjects/claude-skills/workstation/dashboard'), '/Users/you/IdeaProjects/claude-skills/workstation/dashboard');
  assert.equal(redact('gh pr merge 453 --squash'), 'gh pr merge 453 --squash');
});
