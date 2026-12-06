'use strict';
// What Walter's own logs (sends.jsonl, clicks.jsonl) may keep of text you
// typed: anything shaped like a secret is blanked first. Pasted text is never
// logged at all (sends.js); this covers the typed rest, like a
// `! export API_KEY=…` or a link with its token in the first 40 characters.
const SECRET = [
  /(?<![?&\w])([A-Za-z_][A-Za-z0-9_]*)=("[^"]*"|'[^']*'|\S+)/g, // NAME=value: the name stays; a URL's query is the third's
  /\b(?:gh[pousr]_|github_pat_|sk-|xox[abpr]-|AKIA|ASIA|AIza|eyJ)[A-Za-z0-9_\-./+=]{8,}/g,
  /(?:[?&](?:token|key|secret|sig|signature|password|access_token|code)=)[^&\s]+/gi,
  /[A-Za-z0-9+/_\-]{32,}={0,2}/g, // long and random-looking
];
const FILE_PATH = /^(?:~|\.{0,2})?\/\S+$/;

/** @param {string} text */
function redact(text) {
  if (typeof text !== 'string') return text;
  return text
    .replace(SECRET[2], (m) => `${m.slice(0, m.indexOf('=') + 1)}•••`)
    .replace(SECRET[0], (m, name, v) => (/^\$|^["']\$/.test(v) || FILE_PATH.test(v) ? m : `${name}=•••`))
    .replace(SECRET[1], '•••')
    .replace(SECRET[3], (m) => (m.includes('/') && !/[+=]/.test(m) ? m : '•••')); // a path is long but not random
}

module.exports = { redact };
