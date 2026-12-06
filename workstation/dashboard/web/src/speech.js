// Read a reply aloud with the browser's own speech (no server, no model call).
// A reply is markdown written to be read: speakable() turns it into what a
// listener can follow — code and paths shortened, tables read row by row.

/** @param {string} text @returns {string} */
export function speakable(text) {
  return text
    .replace(/^```[^\n]*\n([\s\S]*?)^```/gm, (_, body) => {
      const n = body.split('\n').filter(Boolean).length;
      return `(a code block, ${n} line${n === 1 ? '' : 's'}.)\n`;
    })
    .split('\n')
    .filter((l) => !/^\s*\|?\s*:?-{3,}/.test(l)) // a table's |---| rule
    .map((l) => (/^\s*\|/.test(l) ? `${l.split('|').map((c) => c.trim()).filter(Boolean).join(', ')}.` : l))
    .join('\n')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'a link')
    // A path reads as its last part: workstation/dashboard/web/src/Row.jsx → Row.jsx.
    .replace(/(?:~|\.{1,2})?\/?(?:[\w.@-]+\/)+([\w.@-]+)/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, '')
    .replace(/(\*\*|__|\*|~~)(?=\S)([^\n]*?\S)\1/g, '$2')
    .replace(/^\s*>\s?/gm, '')
    .replace(/:(\d+)\b/g, ' line $1')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

// Chrome stops a long utterance after ~15s, so a reply is queued in pieces:
// a line each, and a long line split at its sentences.
const MAX = 220;
function chunks(text) {
  const out = [];
  for (const line of text.split('\n')) {
    let cur = '';
    for (const s of line.match(/[^.!?;]+[.!?;]*\s*/g) || [line]) {
      if (cur && (cur + s).length > MAX) { out.push(cur.trim()); cur = ''; }
      cur += s;
    }
    if (cur.trim()) out.push(cur.trim());
  }
  return out;
}

function voice() {
  const vs = speechSynthesis.getVoices().filter((v) => v.lang.startsWith(navigator.language.slice(0, 2) || 'en'));
  return vs.find((v) => /premium|enhanced|natural/i.test(v.name)) || vs.find((v) => v.localService) || vs[0];
}

export const canSpeak = () => typeof window !== 'undefined' && 'speechSynthesis' in window;

/** @param {string} markdown @param {() => void} onEnd */
export function speak(markdown, onEnd) {
  speechSynthesis.cancel();
  const parts = chunks(speakable(markdown));
  if (!parts.length) { onEnd(); return; }
  const v = voice();
  parts.forEach((p, i) => {
    const u = new SpeechSynthesisUtterance(p);
    if (v) u.voice = v;
    u.rate = 1.05;
    if (i === parts.length - 1) { u.onend = onEnd; u.onerror = onEnd; }
    speechSynthesis.speak(u);
  });
}

export const hush = () => { if (canSpeak()) speechSynthesis.cancel(); };
