import { useEffect, useState } from 'react';

// Copy on select, as in Herdr: a drag or double-click that leaves a selection
// puts it on the clipboard. Not in form fields, where selecting is for editing.
// localhost is a secure context and mouseup is a user gesture, so no prompt.

const selectionText = () => {
  const el = document.activeElement;
  if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) return '';
  return String(window.getSelection() || '');
};

// A click that ends a selection is not a click on the row.
export const selecting = () => selectionText().trim() !== '';

// A copy button's copy, toasted the same as a selection's.
export const copyText = (text) => navigator.clipboard.writeText(text)
  .then(() => { window.dispatchEvent(new CustomEvent('walter:copied', { detail: text.length })); });

export function useCopyOnSelect() {
  const [copied, setCopied] = useState(0);
  useEffect(() => {
    const onUp = () => {
      const text = selectionText();
      if (!text.trim()) return;
      navigator.clipboard.writeText(text).then(() => setCopied(text.length), () => {});
    };
    const onCopied = (e) => setCopied(e.detail);
    document.addEventListener('mouseup', onUp);
    window.addEventListener('walter:copied', onCopied);
    return () => { document.removeEventListener('mouseup', onUp); window.removeEventListener('walter:copied', onCopied); };
  }, []);
  useEffect(() => {
    if (!copied) return undefined;
    const id = setTimeout(() => setCopied(0), 1200);
    return () => clearTimeout(id);
  }, [copied]);
  return copied;
}
