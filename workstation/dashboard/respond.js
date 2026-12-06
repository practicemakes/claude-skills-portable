'use strict';
// Reply and body helpers shared by the server and its route modules.

function send(res, code, body, type = 'application/json') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(type === 'application/json' ? JSON.stringify(body) : body);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let buf = '';
    // Above a full reply once JSON-escaped (a newline is two characters there).
    req.on('data', (c) => { buf += c; if (buf.length > 4 * 1024 * 1024) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(buf || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}


module.exports = { send, readJson };
