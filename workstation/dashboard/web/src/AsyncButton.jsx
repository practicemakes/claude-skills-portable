import { useState } from 'react';

// A button whose onClick returns a promise: disabled until it settles, so a
// slow Herdr call can't be fired twice by an impatient second click.
/** @param {{ onClick: (e?: any) => any, disabled?: boolean, pendingLabel?: string, className?: string, children?: any, [k: string]: any }} props */
export default function AsyncButton({ onClick, disabled, pendingLabel, className = '', children, ...rest }) {
  const [pending, setPending] = useState(false);
  const click = async (e) => {
    if (pending) return;
    setPending(true);
    try { await onClick(e); } finally { setPending(false); }
  };
  return (
    <button {...rest} className={`${className}${pending ? ' pending' : ''}`.trim()}
      disabled={disabled || pending} aria-busy={pending} onClick={click}>
      {pending && pendingLabel ? pendingLabel : children}
    </button>
  );
}
