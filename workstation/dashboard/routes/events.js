'use strict';
// GET /api/events: tells open pages when a new build lands, so they reload.

const fs = require('node:fs');
const path = require('node:path');

module.exports = (ctx) => {
  const { DIST } = ctx;

  // Live reload: a build rewrites index.html with new hashed asset names, so its
  // hash is the build's id. Every open page holds this stream and reloads when
  // the id it hears differs from the first one — including after a reconnect,
  // so a page left open across a restart catches a build it missed.
  const buildId = () => { try { return require('node:crypto').createHash('sha1').update(fs.readFileSync(path.join(DIST, 'index.html'))).digest('hex').slice(0, 12); } catch { return ''; } };
  const listeners = new Set();
  let lastBuild = buildId();
  // watchFile, not watch: Vite empties dist and writes it again, which strands
  // an fs.watch handle on the old inode.
  fs.watchFile(path.join(DIST, 'index.html'), { interval: 1000 }, () => {
    const id = buildId();
    if (!id || id === lastBuild) return;
    lastBuild = id;
    for (const res of listeners) res.write(`data: ${id}\n\n`);
  }).unref();
  function eventsRoute(req, res) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.write(`retry: 2000\ndata: ${lastBuild}\n\n`);
    // A comment every 25s keeps idle proxies and phones from dropping the stream.
    const ping = setInterval(() => res.write(': ping\n\n'), 25000);
    listeners.add(res);
    req.on('close', () => { clearInterval(ping); listeners.delete(res); });
  }

  return { eventsRoute };
};
