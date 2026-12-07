import { useEffect } from 'react';

/**
 * While `locked`, the page behind a modal does not scroll, so only the modal shows a scrollbar.
 * The page keeps its place. The room the page scrollbar took is added back as padding,
 * so nothing behind the modal moves.
 */
export function useScrollLock(locked: boolean) {
  useEffect(() => {
    if (!locked) return;
    const html = document.documentElement;
    const was = { overflow: html.style.overflow, gutter: html.style.scrollbarGutter, paddingRight: html.style.paddingRight };
    const width = html.clientWidth;
    html.style.overflow = 'hidden';
    html.style.scrollbarGutter = 'auto'; // else an empty strip stays beside the modal's own scrollbar
    const gained = html.clientWidth - width;
    if (gained > 0) html.style.paddingRight = `${gained}px`;
    return () => {
      html.style.overflow = was.overflow;
      html.style.scrollbarGutter = was.gutter;
      html.style.paddingRight = was.paddingRight;
    };
  }, [locked]);
}
