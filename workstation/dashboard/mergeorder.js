'use strict';
// The order a repo's open PRs must merge in: only what's certain. A stacked
// PR, based on another's branch, goes after the one it stacks on, and so does
// a PR a fleet file says depends on another (fleetfile.js), the one kind PR
// data can't show. Otherwise the one opened first goes first.
// Shared files make no order. Guessed from them (sweeps first, one author's
// PRs tied through any common file, another's named as a likely conflict) the
// order was sometimes wrong: most PRs through one file merge cleanly. A repo
// where they collide gets a lander (landers.js), which checks the PR at the
// front of its queue against main instead of predicting.
// A draft is left out: it can't merge, and would hold its chain.

const ORDINALS = ['1st', '2nd', '3rd'];
const ordinal = (n) => ORDINALS[n - 1] || `${n}th`;

/**
 * @typedef {{ number: number, headRefName: string, baseRefName: string, isDraft?: boolean }} OpenPr
 * @typedef {{ number: number, why: string }} Before
 * @typedef {{ at: number, of: number, after: Before[], chain: number[] }} Place
 */

/**
 * @param {OpenPr[]} all
 * @param {Map<number, Before[]>} [deps] PR number -> the PRs a fleet file says it merges after (fleetfile.js)
 * @returns {Map<number, Place>} PR number -> its place, only for PRs in an order of 2+.
 */
function mergeOrder(all, deps = new Map()) {
  const prs = all.filter((p) => !p.isDraft);
  const byHead = new Map(prs.map((p) => [p.headRefName, p]));
  const byNumber = new Map(prs.map((p) => [p.number, p]));
  /** @type {Map<number, Map<number, string>>} number -> the PRs it must follow, and why */
  const before = new Map(prs.map((p) => [p.number, new Map()]));
  /** @type {Map<number, Set<number>>} both directions, for finding each order's PRs */
  const ties = new Map(prs.map((p) => [p.number, new Set()]));
  const edge = (p, q, why) => {
    if (q === p || before.get(p.number).has(q.number)) return;
    before.get(p.number).set(q.number, why); ties.get(p.number).add(q.number); ties.get(q.number).add(p.number);
  };
  for (const p of prs) {
    // A stack's base is in the list only while its PR is open.
    const s = byHead.get(p.baseRefName);
    if (s) edge(p, s, `stacked on #${s.number}`);
    for (const d of deps.get(p.number) || []) { const q = byNumber.get(d.number); if (q) edge(p, q, d.why); }
  }
  const out = new Map();
  const seen = new Set();
  for (const start of prs) {
    if (seen.has(start.number) || !ties.get(start.number).size) continue;
    const set = [];
    for (const stack = [start.number]; stack.length;) {
      const n = /** @type {number} */ (stack.pop());
      if (seen.has(n)) continue;
      seen.add(n); set.push(/** @type {OpenPr} */ (byNumber.get(n)));
      stack.push(...ties.get(n));
    }
    // Kahn's, opened-first among the PRs free to go. A stack loop can't happen
    // on GitHub, a fleet file's can: don't hang on it.
    const order = [];
    const left = new Set(set);
    const first = (a, b) => a.number - b.number;
    while (left.size) {
      const free = [...left].filter((p) => [...before.get(p.number).keys()].every((n) => !left.has(byNumber.get(n)))).sort(first);
      const next = free[0] || [...left].sort(first)[0];
      order.push(next); left.delete(next);
    }
    const chain = order.map((p) => p.number);
    order.forEach((p, i) => {
      const after = order.slice(0, i).filter((q) => before.get(p.number).has(q.number))
        .map((q) => ({ number: q.number, why: /** @type {string} */ (before.get(p.number).get(q.number)) }));
      out.set(p.number, { at: i, of: order.length, after, chain });
    });
  }
  return out;
}

// Only the nearest PR it waits on: the ones before that are before it too.
/** @param {Place} place */
const placeLabel = (place) => (place.after.length ? `${ordinal(place.at + 1)} · after #${place.after[place.after.length - 1].number}` : `${ordinal(place.at + 1)} of ${place.of}`);

module.exports = { mergeOrder, placeLabel };
