import { useCallback, useEffect, useRef, useState } from 'react';

/** @typedef {{ label: string, track?: string, onClick: () => void }} MenuItem */

// A right-click on a row in the list: a small menu at the pointer of what the
// row offers there. A click away, Esc, a scroll or the window losing focus
// closes it. A touch screen has no right-click, so a press held still for half
// a second opens it there (longPress); what's here is also in the row's own
// controls (More… on a session, the doc's Pin).
// iOS Safari never turns a long press into contextmenu. One press at a time, so
// its state lives here, not in the row, whose handlers a re-render replaces mid-press.
let press = /** @type {{ timer: any, x: number, y: number } | null} */ (null);
const unpress = () => { if (press) clearTimeout(press.timer); press = null; };
/** @param {((e: any) => void) | undefined} onMenu */
export const longPress = (onMenu) => (onMenu ? {
  onPointerDown: (e) => {
    if (e.pointerType !== 'touch') return;
    unpress();
    const { clientX: x, clientY: y } = e;
    press = { x, y, timer: setTimeout(() => {
      press = null;
      onMenu({ clientX: x, clientY: y, preventDefault() {} });
      // The lift that follows would be a tap on the row: swallowed.
      const eat = (ev) => { ev.stopPropagation(); ev.preventDefault(); };
      window.addEventListener('click', eat, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', eat, { capture: true }), 600);
    }, 500) };
  },
  onPointerMove: (e) => { if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) unpress(); },
  onPointerUp: unpress, onPointerCancel: unpress,
} : {});

/** @returns {[any, (e: any, items: MenuItem[]) => void]} */
export function useContextMenu() {
  const [menu, setMenu] = useState(/** @type {{ x: number, y: number, items: MenuItem[] } | null} */ (null));
  const ref = useRef(null);
  const open = useCallback((e, items) => { e.preventDefault(); setMenu({ x: e.clientX, y: e.clientY, items }); }, []);
  useEffect(() => {
    if (!menu) return undefined;
    const shut = () => setMenu(null);
    const on = {
      pointerdown: (e) => { if (!ref.current?.contains(e.target)) shut(); },
      keydown: (e) => { if (e.key === 'Escape') { e.preventDefault(); shut(); } },
      scroll: shut, resize: shut, blur: shut,
    };
    for (const [t, f] of Object.entries(on)) window.addEventListener(t, f, true);
    return () => { for (const [t, f] of Object.entries(on)) window.removeEventListener(t, f, true); };
  }, [menu]);
  const el = menu && (
    <div ref={ref} className="ctx-menu" role="menu"
      style={{ left: Math.min(menu.x, window.innerWidth - 180), top: Math.min(menu.y, window.innerHeight - 36 * menu.items.length - 8) }}>
      {menu.items.map((it) => <button key={it.label} role="menuitem" data-track={it.track} onClick={() => { setMenu(null); it.onClick(); }}>{it.label}</button>)}
    </div>
  );
  return [el, open];
}
