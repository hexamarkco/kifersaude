import { useEffect, useState, type RefObject } from "react";

/** Diz se o elemento está visível na tela; sem suporte a IntersectionObserver, responde "não". */
export function useElementOnScreen(ref: RefObject<Element | null>, threshold = 0.15) {
  const [onScreen, setOnScreen] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => setOnScreen(entry.isIntersecting),
      { threshold },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, threshold]);
  return onScreen;
}
