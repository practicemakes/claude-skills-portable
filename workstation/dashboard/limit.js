'use strict';
// At most `n` calls of a kind run at once; the rest wait their turn in order.
// A fleet of panes fans out one herdr read and several gh lookups each, and on
// a loaded machine (11-18: several agents and an iOS build at once) a slow
// herdr let every poll stack another round of spawns on the last.
function limiter(n) {
  let active = 0;
  const waiting = [];
  const next = () => {
    if (active >= n || !waiting.length) return;
    active++;
    waiting.shift()();
  };
  const run = (fn) => new Promise((resolve, reject) => {
    waiting.push(() => Promise.resolve().then(fn).then(resolve, reject).finally(() => { active--; next(); }));
    next();
  });
  run.stats = () => ({ active, waiting: waiting.length });
  return run;
}

// One run of `fn` at a time: a caller that arrives while one is in flight
// shares its result instead of starting another.
function singleFlight(fn) {
  let inFlight = null;
  return () => {
    if (!inFlight) inFlight = Promise.resolve().then(fn).finally(() => { inFlight = null; });
    return inFlight;
  };
}

module.exports = { limiter, singleFlight };
