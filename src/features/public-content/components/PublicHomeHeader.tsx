import { useEffect, useId, useState } from "react";
import { ArrowRight, ArrowUpRight, Menu, MessageCircle } from "lucide-react";
import PublicBrandMark from "../../../components/public/PublicBrandMark";
import { siteConfig } from "../../../config/site";
import {
  DialogTitle,
  Drawer,
  DrawerBody,
  DrawerFooter,
  DrawerHeader,
  IconButton,
  LinkButton,
  TextLink,
} from "../../../design-system";
import {
  QUOTE_PATH,
  buildHomeWhatsAppUrl,
  publicNavigation,
  type PublicPage,
} from "../domain/homeContent";
import HomeBrand from "./home/HomeBrand";

type PublicHomeHeaderProps = {
  current?: PublicPage;
};

/** Cabeçalho do site institucional: cada item leva a uma página própria. */
export default function PublicHomeHeader({ current }: PublicHomeHeaderProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuId = useId();

  useEffect(() => {
    const desktop = window.matchMedia?.("(min-width: 851px)");
    if (!desktop) return;
    const closeOnDesktop = () => {
      if (desktop.matches) setMenuOpen(false);
    };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, []);

  const links = publicNavigation.map(({ page, href, label }) => (
    <TextLink
      key={page}
      href={href}
      aria-current={current === page ? "page" : undefined}
      onClick={() => setMenuOpen(false)}
    >
      {label}
    </TextLink>
  ));

  return (
    <>
      <header className="header" id="topo">
        <div className="wrap">
          <TextLink
            href="/"
            aria-label="Kifer Saúde, início"
            aria-current={current === "inicio" ? "page" : undefined}
            className="header-brand"
          >
            <HomeBrand />
          </TextLink>

          <nav aria-label="Navegação principal">{links}</nav>

          <div className="header-actions">
            <LinkButton
              href={QUOTE_PATH}
              variant="primary"
              size="lg"
              className="button"
              aria-current={current === "cotacao" ? "page" : undefined}
            >
              Quero uma cotação
              <ArrowUpRight aria-hidden="true" />
            </LinkButton>
            <div className="header-toggle">
              <IconButton
                type="button"
                variant="ghost"
                size="lg"
                aria-label="Abrir menu"
                aria-expanded={menuOpen}
                aria-controls={menuId}
                aria-haspopup="dialog"
                onClick={() => setMenuOpen(true)}
              >
                <Menu aria-hidden="true" className="kds-control-icon" />
              </IconButton>
            </div>
          </div>
        </div>
      </header>

      <Drawer
        id={menuId}
        open={menuOpen}
        onOpenChange={setMenuOpen}
        side="right"
        size="sm"
        className="home-mobile-drawer"
      >
        <DrawerHeader onClose={() => setMenuOpen(false)}>
          <DialogTitle className="home-drawer-title">
            <PublicBrandMark className="home-drawer-mark" />
            <span className="home-drawer-name">
              Kifer <small>Saúde</small>
            </span>
            <span className="sr-only">, menu</span>
          </DialogTitle>
        </DrawerHeader>
        <DrawerBody>
          <nav aria-label="Navegação móvel" className="home-drawer-nav">
            {[{ page: "inicio" as const, href: "/", label: "Início" }, ...publicNavigation].map(
              ({ page, href, label }) => (
                <TextLink
                  key={page}
                  href={href}
                  aria-current={current === page ? "page" : undefined}
                  onClick={() => setMenuOpen(false)}
                >
                  {label}
                  <ArrowRight aria-hidden="true" />
                </TextLink>
              ),
            )}
          </nav>
          <div className="home-drawer-contact">
            <span className="home-drawer-contact-label">Atendimento</span>
            <TextLink href={siteConfig.telephoneHref}>{siteConfig.telephone}</TextLink>
            <TextLink href={`mailto:${siteConfig.email}`}>{siteConfig.email}</TextLink>
          </div>
        </DrawerBody>
        <DrawerFooter className="home-drawer-footer">
          <LinkButton
            href={QUOTE_PATH}
            variant="primary"
            size="lg"
            onClick={() => setMenuOpen(false)}
          >
            Quero uma cotação
            <ArrowUpRight aria-hidden="true" />
          </LinkButton>
          <LinkButton
            href={buildHomeWhatsAppUrl()}
            target="_blank"
            rel="noopener noreferrer"
            variant="secondary"
            size="lg"
          >
            <MessageCircle aria-hidden="true" />
            Conversar no WhatsApp
          </LinkButton>
        </DrawerFooter>
      </Drawer>
    </>
  );
}
