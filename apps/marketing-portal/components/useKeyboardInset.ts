import { useEffect } from 'react';

/**
 * iOS keeps position:fixed and sticky bars at the layout viewport, so the on-screen keyboard covers them.
 * While the keyboard is open this sets --bar-bottom on <html> to the keyboard's height; bars use
 * bottom-[var(--bar-bottom,var(--tabbar-h))]. With no keyboard the variable is removed and the tab bar offset applies.
 * shortcut: the 120 px floor treats anything smaller as browser chrome, not a keyboard.
 */
export function keyboardInset(innerHeight: number, vvHeight: number, vvTop: number): number {
  const kb = Math.round(innerHeight - vvHeight - vvTop);
  return kb > 120 ? kb : 0;
}

export function useKeyboardInset() {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    const sync = () => {
      const kb = keyboardInset(window.innerHeight, vv.height, vv.offsetTop);
      if (kb) root.style.setProperty('--bar-bottom', `${kb}px`);
      else root.style.removeProperty('--bar-bottom');
    };
    sync();
    vv.addEventListener('resize', sync);
    vv.addEventListener('scroll', sync);
    return () => {
      vv.removeEventListener('resize', sync);
      vv.removeEventListener('scroll', sync);
      root.style.removeProperty('--bar-bottom');
    };
  }, []);
}
