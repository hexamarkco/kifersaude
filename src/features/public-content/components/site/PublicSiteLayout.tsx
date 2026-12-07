import { useEffect, useRef, type ReactNode } from "react";
import { PublicShell, TextLink } from "../../../../design-system";
import type { PublicPage } from "../../domain/homeContent";
import { useHomeMotion } from "../../hooks/useHomeMotion";
import PublicHomeHeader from "../PublicHomeHeader";
import HomeFooter from "../home/HomeFooter";

/** Estrutura comum das páginas do site institucional (home, planos, sobre, dúvidas, cotação). */
export default function PublicSiteLayout({
  current,
  className,
  children,
}: {
  current: PublicPage;
  className?: string;
  children: ReactNode;
}) {
  const motionAnchor = useRef<HTMLElement>(null);
  useHomeMotion(motionAnchor);
  useEffect(() => {
    // As páginas montam depois do carregamento: leva a âncora (#mei, #operadoras…) ao lugar certo.
    const id = decodeURIComponent(window.location.hash.slice(1));
    if (!id) return;
    const frame = requestAnimationFrame(() =>
      document.getElementById(id)?.scrollIntoView({ block: "start" }),
    );
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <PublicShell
      width="full"
      className={className ? `kifer-landing ${className}` : "kifer-landing"}
    >
      <TextLink href="#conteudo-principal" className="home-skip-link">
        Pular para o conteúdo
      </TextLink>
      <PublicHomeHeader current={current} />
      <main id="conteudo-principal" ref={motionAnchor} tabIndex={-1}>
        {children}
      </main>
      <HomeFooter />
    </PublicShell>
  );
}
