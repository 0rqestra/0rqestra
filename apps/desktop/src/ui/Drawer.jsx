import { useEffect, useRef } from 'react';
import { drawerEscape, focusBackTo } from './drawer.mjs';

// A side drawer takes focus when it opens, Escape leaves a text box in it and then closes it, and focus goes back to
// the button that opened it (drawer.mjs). Spread the result on the drawer's <aside>.
export function useDrawer(onClose) {
  const ref = useRef(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const opener = document.activeElement;
    ref.current?.focus({ preventScroll: true });
    return () => { focusBackTo(opener, document.activeElement, document.body)?.focus({ preventScroll: true }); };
  }, []);
  const onKeyDown = (e) => {
    const act = drawerEscape(e);
    if (!act) return;
    e.preventDefault();
    if (act === 'leave') e.currentTarget.focus({ preventScroll: true });
    else close.current?.();
  };
  return { ref, tabIndex: -1, onKeyDown };
}
