import { useLayoutEffect, type RefObject } from "react";

/** Blocos que entram com movimento ao chegar na tela (site institucional e /lp). */
export const MOTION_TARGETS = [
  // Aberturas
  ".hero-copy", ".hero-photo", ".site-intro .wrap > *", ".site-home-hero-grid > div > *",
  ".lp-hero-copy > *", ".lp-hero-photo",
  // Títulos e textos de seção
  ".section-head", ".site-home-head", ".site-home-paths-title", ".lp-section-head",
  ".lp-wrap > h2", ".lp-analysis > *:not(ul)", ".lp-authority-copy > *", ".lp-cards li",
  // Cartões e listas
  ".site-home-path", ".site-operator", ".site-plan-body > *", ".home-blog-card",
  ".site-home-questions li", ".site-home-contact", ".site-teaser-grid > div:not(.site-teaser-photo)",
  ".faq-grid > div:first-child", ".faq-item", ".step", ".clarity .wrap > div", ".about-grid > div",
  ".quote-grid > div", ".quote-card", ".contact-banner", ".site-operators-cta", ".footer-grid > *",
  ".lp-analysis li", ".lp-steps li", ".lp-faq details", ".lp-form", ".lp-closing-row > div",
  ".lp-partners .lp-muted", ".lp-marquee",
  // Fotos
  ".site-home-photo", ".site-teaser-photo", ".site-plan-photo", ".about-photo", ".quote-photo",
  ".lp-authority-photo", ".lp-closing-row > img",
].join(", ");

const PHOTO_TARGETS =
  ".hero-photo, .site-home-photo, .site-teaser-photo, .site-plan-photo, .about-photo, .quote-photo, .lp-hero-photo, .lp-authority-photo, .lp-closing-row > img";

const EASE_OUT = "cubic-bezier(.16,1,.3,1)";

/** Só o alvo mais externo anima, para um bloco não somar o movimento do bloco de dentro. */
export function findMotionTargets(root: ParentNode): HTMLElement[] {
  const all = [...root.querySelectorAll<HTMLElement>(MOTION_TARGETS)];
  return all.filter((element) => !all.some((other) => other !== element && other.contains(element)));
}

function keyframesFor(element: HTMLElement): Keyframe[] {
  if (element.matches(PHOTO_TARGETS))
    return [
      { opacity: 0, transform: "scale(1.06)", clipPath: "inset(6% 6% 6% 6% round 16px)" },
      { opacity: 1, transform: "scale(1)", clipPath: "inset(0% 0% 0% 0% round 16px)" },
    ];
  return [
    { opacity: 0, transform: "translateY(28px)" },
    { opacity: 1, transform: "translateY(0)" },
  ];
}

/** A missed observer/unsupported animation always leaves the resting content visible. */
export function createHomeMotionController(scope: HTMLElement) {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const visited = new WeakSet<HTMLElement>();
  /** Blocos escondidos de antemão: sem isso, o bloco aparece, some e volta (pisca). */
  const pending = new Set<HTMLElement>();
  const show = (target: HTMLElement) => {
    if (pending.delete(target)) target.style.removeProperty("opacity");
  };
  const showAll = () => [...pending].forEach(show);
  const running = new Map<Animation, HTMLElement>();
  const stopWithin = (container: Element) => {
    for (const [animation, target] of running) {
      if (container.contains(target) || target.contains(container)) {
        animation.cancel();
        running.delete(animation);
      }
    }
  };
  const stop = () => stopWithin(scope);
  const onPreference = () => {
    if (reduced.matches) {
      stop();
      showAll();
    }
  };
  const onVisibility = () => {
    if (document.hidden) stop();
  };
  const onFocus = (event: FocusEvent) => {
    if (!(event.target instanceof Element)) return;
    const container = event.target.closest("section") ?? event.target;
    for (const target of pending)
      if (container.contains(target) || target.contains(container)) show(target);
    stopWithin(container);
  };
  reduced.addEventListener("change", onPreference);
  document.addEventListener("visibilitychange", onVisibility);
  scope.addEventListener("focusin", onFocus);

  /** Anima um lote de blocos que chegaram juntos à tela, um depois do outro. */
  const reveal = (targets: readonly HTMLElement[]) => {
    let order = 0;
    for (const target of targets) {
      if (visited.has(target)) continue;
      visited.add(target);
      show(target);
      if (reduced.matches || document.hidden || target.contains(document.activeElement)) continue;
      if (typeof target.animate !== "function") continue;
      try {
        const photo = target.matches(PHOTO_TARGETS);
        const animation = target.animate(keyframesFor(target), {
          duration: photo ? 1100 : 760,
          delay: Math.min(order, 8) * 80,
          easing: EASE_OUT,
          fill: "backwards",
        });
        order += 1;
        running.set(animation, target);
        const finish = () => {
          running.delete(animation);
          animation.cancel();
        };
        animation.addEventListener("finish", finish, { once: true });
        animation.addEventListener("cancel", () => running.delete(animation), { once: true });
      } catch {
        /* Optional decoration never blocks navigation or content. */
      }
    }
  };

  /** Esconde antes de pintar os blocos que ainda vão entrar na tela. */
  const prepare = (targets: readonly HTMLElement[]) => {
    if (reduced.matches || typeof scope.animate !== "function") return;
    for (const target of targets) {
      if (visited.has(target) || target.contains(document.activeElement)) continue;
      pending.add(target);
      target.style.opacity = "0";
    }
  };

  return {
    reveal,
    prepare,
    enter(section: HTMLElement) {
      reveal(findMotionTargets(section));
    },
    dispose() {
      stop();
      showAll();
      reduced.removeEventListener("change", onPreference);
      document.removeEventListener("visibilitychange", onVisibility);
      scope.removeEventListener("focusin", onFocus);
    },
  };
}

export function useHomeMotion(anchor: RefObject<HTMLElement>) {
  // Antes da pintura: os blocos já nascem escondidos e só aparecem animando.
  useLayoutEffect(() => {
    const scope = anchor.current?.closest<HTMLElement>(".kifer-landing");
    if (!scope || typeof window.matchMedia !== "function") return;
    const controller = createHomeMotionController(scope);
    let observer: IntersectionObserver | undefined;
    try {
      if (typeof IntersectionObserver === "function") {
        observer = new IntersectionObserver(
          (entries) => {
            const arrived = entries
              .filter((entry) => entry.isIntersecting)
              .map((entry) => entry.target as HTMLElement);
            arrived.forEach((target) => observer?.unobserve(target));
            controller.reveal(arrived);
          },
          { threshold: 0, rootMargin: "0px 0px -8% 0px" },
        );
        const targets = findMotionTargets(scope);
        controller.prepare(targets);
        targets.forEach((target) => observer?.observe(target));
      }
    } catch {
      observer?.disconnect();
    }

    const header = scope.querySelector<HTMLElement>(".header");
    const links = [
      ...scope.querySelectorAll<HTMLAnchorElement>(".header nav a"),
    ].map((link) => ({
      link,
      section: document.getElementById(link.hash.slice(1)),
    }));
    let frame = 0;
    const update = () => {
      frame = 0;
      const scrollable = document.documentElement.scrollHeight - innerHeight;
      header?.style.setProperty(
        "--page-progress",
        String(
          scrollable > 0 ? Math.min(1, Math.max(0, scrollY / scrollable)) : 0,
        ),
      );
      header?.classList.toggle("is-scrolled", scrollY > 24);
      let current: HTMLAnchorElement | undefined;
      for (const item of links)
        if (
          item.section &&
          item.section.getBoundingClientRect().top < innerHeight * 0.45
        )
          current = item.link;
      for (const { link } of links) {
        if (link === current) link.setAttribute("aria-current", "location");
        else link.removeAttribute("aria-current");
      }
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const resize =
      typeof ResizeObserver === "function"
        ? new ResizeObserver(schedule)
        : undefined;
    resize?.observe(scope);
    update();
    return () => {
      observer?.disconnect();
      resize?.disconnect();
      controller.dispose();
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, [anchor]);
}
