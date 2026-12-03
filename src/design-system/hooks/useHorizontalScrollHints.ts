import { useLayoutEffect, type RefObject } from 'react';

/** Reports overflow without changing the scroller or adding focusable overlays. */
export function useHorizontalScrollHints(ref: RefObject<HTMLElement>, enabled = true) {
  useLayoutEffect(() => {
    const scroller = ref.current;
    if (!enabled || !scroller) return;

    const measure = () => {
      scroller.toggleAttribute('data-scroll-back', scroller.scrollLeft > 2);
      scroller.toggleAttribute('data-scroll-forward', scroller.scrollWidth - scroller.clientWidth - scroller.scrollLeft > 2);
    };
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    const watchContent = () => {
      observer?.disconnect();
      observer?.observe(scroller);
      for (const child of scroller.children) observer?.observe(child);
      measure();
    };
    const mutations = new MutationObserver(watchContent);
    mutations.observe(scroller, { childList: true });
    watchContent();
    scroller.addEventListener('scroll', measure, { passive: true });
    return () => {
      scroller.removeEventListener('scroll', measure);
      mutations.disconnect();
      observer?.disconnect();
      scroller.removeAttribute('data-scroll-back');
      scroller.removeAttribute('data-scroll-forward');
    };
  }, [enabled, ref]);
}
