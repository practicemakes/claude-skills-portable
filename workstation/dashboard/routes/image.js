'use strict';
// Files dropped or pasted into a reply: saved, and the path goes into the prompt.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { boxFromScreen } = require('../triage');
const { send } = require('../respond');

module.exports = (ctx) => {
  const { originOk, herdr } = ctx;

  // An image, text file or PDF dropped or pasted into a reply: saved here, and its
  // path goes into the prompt, which Claude Code reads as an image or reads as
  // a file. Raw bytes, same origin only.
  const IMAGES = path.join(os.homedir(), '.local', 'state', 'walter', 'images');
  const IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
    'text/markdown': 'md', 'text/plain': 'txt', 'application/json': 'json', 'text/x-log': 'log', 'application/pdf': 'pdf' };
  const MAX_IMAGE = 20 * 1024 * 1024;
  function imageRoute(req, res, url) {
    const origin = req.headers.origin;
    if (!originOk(origin)) return send(res, 403, { error: 'bad origin' });
    const ext = IMAGE_TYPES[(req.headers['content-type'] || '').split(';')[0]];
    if (!ext) return send(res, 415, { error: 'png, jpeg, gif, webp, md, txt, json, log or pdf only' });
    // The dropped file's own name, kept so a prompt reads `notes.md`, not a stamp.
    const name = path.basename(url.searchParams.get('name') || '').replace(/\.\w+$/, '').replace(/[^\w.-]+/g, '_').slice(0, 60);
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_IMAGE) { send(res, 413, { error: 'file over 20MB' }); req.destroy(); } else chunks.push(c);
    });
    req.on('end', () => {
      if (size > MAX_IMAGE) return;
      fs.mkdirSync(IMAGES, { recursive: true });
      const file = path.join(IMAGES, `${new Date().toISOString().replace(/[:.]/g, '-')}-${Math.random().toString(36).slice(2, 6)}${name ? `-${name}` : ''}.${ext}`);
      fs.writeFile(file, Buffer.concat(chunks), (e) => (e ? send(res, 500, { error: e.message }) : send(res, 200, { path: file })));
    });
  }

  // Claude Code turns a pasted image path into [Image #N] only once it has read
  // the file, and an Enter landing before that is lost: on 10-21 five sends from
  // the phone, each holding a 7.7MB iPhone PNG, sat in acme-607's box unsent
  // until nine images piled up. So after an attachment's send, watch the box:
  // Enter while it holds the chip, done once it's empty. A path still being read
  // shows as typed text, so it waits; an extra Enter on an empty box does nothing.
  async function settleAttachments(pane) {
    const pause = () => new Promise((r) => setTimeout(r, 500));
    for (let i = 0; i < 30; i++) {
      await pause();
      const box = boxFromScreen(await herdr(['agent', 'read', pane, '--source', 'visible', '--lines', '60']).catch(() => null));
      if (!box) return;
      if (/\[Image #\d+\]/.test(box) && !box.includes(IMAGES)) await herdr(['agent', 'send-keys', pane, 'enter']).catch(() => {});
    }
  }

  // Claude Code copies an image into the transcript when the prompt is sent, so
  // the file is only needed for that moment; a week covers a reply left unsent.
  const IMAGE_TTL = 7 * 24 * 60 * 60 * 1000;
  function pruneImages() {
    let names;
    try { names = fs.readdirSync(IMAGES); } catch { return; }
    const cutoff = Date.now() - IMAGE_TTL;
    for (const n of names) {
      const f = path.join(IMAGES, n);
      try { if (fs.statSync(f).mtimeMs < cutoff) fs.unlinkSync(f); } catch {}
    }
  }

  return { IMAGES, imageRoute, settleAttachments, pruneImages };
};
