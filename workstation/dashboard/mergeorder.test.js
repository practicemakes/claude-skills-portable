'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { mergeOrder, placeLabel } = require('./mergeorder');

const pr = (number, o = {}) => ({ number, headRefName: `b${number}`, baseRefName: 'main', ...o });

test('PRs with no stack or dependency have no order, whatever files they share', () => {
  assert.equal(mergeOrder([pr(1), pr(2), pr(3)]).size, 0);
});

test('a stacked PR goes after the one it stacks on, whichever opened first', () => {
  const o = mergeOrder([pr(5, { baseRefName: 'b9' }), pr(9)]);
  assert.deepEqual(o.get(5), { at: 1, of: 2, after: [{ number: 9, why: 'stacked on #9' }], chain: [9, 5] });
  assert.deepEqual(o.get(9).after, []);
});

test("a fleet file's dependency orders PRs that share nothing", () => {
  const o = mergeOrder([pr(1), pr(2)], new Map([[1, [{ number: 2, why: 'after ACME-2: uses its API' }]]]));
  assert.deepEqual(o.get(1).chain, [2, 1]);
  assert.equal(o.get(1).after[0].why, 'after ACME-2: uses its API');
});

test('a chain names only the PRs each one must follow; free ones go opened-first', () => {
  const deps = new Map([[3, [{ number: 1, why: 'x' }]], [2, [{ number: 1, why: 'y' }]]]);
  const o = mergeOrder([pr(3), pr(2), pr(1)], deps);
  assert.deepEqual(o.get(1).chain, [1, 2, 3]);
  assert.deepEqual(o.get(3).after.map((b) => b.number), [1]);
});

test('a draft is out of the order', () => {
  assert.equal(mergeOrder([pr(5, { baseRefName: 'b9' }), pr(9, { isDraft: true })]).size, 0);
});

test('a dependency on a PR not in the list, or a loop of them, never hangs or places', () => {
  assert.equal(mergeOrder([pr(1)], new Map([[1, [{ number: 7, why: 'gone' }]]])).size, 0);
  const loop = mergeOrder([pr(1), pr(2)], new Map([[1, [{ number: 2, why: 'a' }]], [2, [{ number: 1, why: 'b' }]]]));
  assert.deepEqual(loop.get(1).chain, [1, 2]);
});

test('the label names the nearest PR it waits on', () => {
  const o = mergeOrder([pr(1), pr(2, { baseRefName: 'b1' }), pr(3, { baseRefName: 'b2' })]);
  assert.equal(placeLabel(o.get(1)), '1st of 3');
  assert.equal(placeLabel(o.get(3)), '3rd · after #2');
});
