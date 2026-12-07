import { useEffect, useId, useState } from "react";
import { ArrowUpRight, Menu } from "lucide-react";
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
          <DialogTitle>Menu</DialogTitle>
        </DrawerHeader>
        <DrawerBody>
          <nav
            aria-label="Navegação móvel"
            className="kds-public-mobile-navigation"
          >
            <TextLink
              href="/"
              aria-current={current === "inicio" ? "page" : undefined}
              onClick={() => setMenuOpen(false)}
            >
              Início
            </TextLink>
            {links}
          </nav>
        </DrawerBody>
        <DrawerFooter>
          <LinkButton
            href={QUOTE_PATH}
            variant="primary"
            size="lg"
            className="w-full"
            onClick={() => setMenuOpen(false)}
          >
            Quero uma cotação
          </LinkButton>
        </DrawerFooter>
      </Drawer>
    </>
  );
}
