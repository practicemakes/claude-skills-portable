import { useEffect, useState } from 'react';

// A phone, or any touch screen (a tablet, in either orientation): the one-
// screen layout styles.css switches to. Width alone can't tell a tablet from a
// small desk window, which keeps the split. Some choices aren't style alone —
// the list gives way to the open session, the reply box waits for a tap.
export const QUERY = '(max-width: 760px), (pointer: coarse)';
// A phone by width: its return key is the newline. A tablet's is often a
// hardware keyboard's, so there ↩ sends as on a desk.
const PHONE = '(max-width: 760px)';
const phone = (narrow) => narrow && window.matchMedia(PHONE).matches;

// What sends from a prompt box (reply, + session, review comment): ⌘/Ctrl+↩
// always, and plain ↩ too, as in Slack, unless this browser chose ⌘↩ only
// (More → ⌘↩ sends) or it's a phone. ⇧↩ is a newline, and ↩ while an IME is
// composing confirms the character.
export const enterSends = () => localStorage.getItem('walter.send') !== 'cmd';
export const sends = (e, narrow) => e.key === 'Enter' && !e.isComposing
  && (e.metaKey || e.ctrlKey || (!phone(narrow) && !e.shiftKey && !e.altKey && enterSends()));
// None on a phone: its keyboard has no ⌘, and the button is how it sends.
export const sendHint = (narrow, verb = 'sends') => (phone(narrow) ? ''
  : enterSends() ? `↩ ${verb}, ⇧↩ new line` : `⌘↩ ${verb}`);
// The hint as a placeholder's tail, or nothing on a phone.
export const hintTail = (narrow, verb) => { const h = sendHint(narrow, verb); return h && ` — ${h}`; };

export function useNarrow() {
  const [narrow, setNarrow] = useState(() => window.matchMedia(QUERY).matches);
  useEffect(() => {
    const m = window.matchMedia(QUERY);
    const on = () => setNarrow(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return narrow;
}

// A tablet's keyboard bar, held at the height it opened with. Chrome on an
// iPad with a hardware keyboard sizes the page to the pill on focus (598 of
// 704), then shrinks it 52 more on the first keystroke for a bar it never
// draws, and the reply and its buttons ride up off the pill. So the first
// keystroke after a focus holds the page's height there, until the box loses
// focus or the page grows past it (the keyboard went away).
// A tablet's only: on a phone the on-screen keyboard has already scrolled the
// page up to the box, and holding the height on top of that lifted the reply
// and its buttons to the top with a blank half-screen under them (10-26).
export function holdKeyboardHeight() {
  if (!window.matchMedia('(pointer: coarse)').matches || Math.min(screen.width, screen.height) < 600) return;
  const root = document.documentElement.style;
  let held = 0;
  const release = () => { held = 0; root.removeProperty('--held-h'); };
  document.addEventListener('beforeinput', () => {
    if (held) return;
    held = window.innerHeight;
    root.setProperty('--held-h', `${held}px`);
  });
  document.addEventListener('focusout', release);
  window.addEventListener('resize', () => { if (held && window.innerHeight > held) release(); });
}
