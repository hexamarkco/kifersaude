import assert from "node:assert/strict";
import { act } from "react";
import { render } from "@testing-library/react";
import { test } from "vitest";
import PublicHomeHeader from "../PublicHomeHeader";

function setupHeader() {
  const previousMatchMedia = Object.getOwnPropertyDescriptor(
    window,
    "matchMedia",
  );
  let desktopChanged: (() => void) | undefined;
  const media = {
    matches: false,
    addEventListener: (_type: string, listener: () => void) => {
      desktopChanged = listener;
    },
    removeEventListener: () => {
      desktopChanged = undefined;
    },
  };
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => media,
  });
  const view = render(<PublicHomeHeader current="planos" />);
  const trigger = view.container.querySelector<HTMLButtonElement>(
    '[aria-label="Abrir menu"]',
  );
  assert.ok(trigger);
  return {
    ...view,
    trigger,
    resizeToDesktop: () => {
      media.matches = true;
      desktopChanged?.();
    },
    unmount: () => {
      view.unmount();
      if (previousMatchMedia)
        Object.defineProperty(window, "matchMedia", previousMatchMedia);
      else Reflect.deleteProperty(window, "matchMedia");
    },
  };
}

test("uses the official KS signature and links to the site pages", () => {
  const view = setupHeader();
  try {
    const brand = view.container.querySelector(
      '[aria-label="Kifer Saúde, início"]',
    );
    assert.equal(brand?.getAttribute("href"), "/");
    const wordmark = brand?.querySelector('[role="img"]');
    assert.equal(wordmark?.getAttribute("aria-label"), "Kifer Saúde");
    assert.equal(wordmark?.textContent, "KiferSaúde");
    assert.ok(wordmark?.querySelector("svg.kds-public-brand-mark"));
    const links = [...view.container.querySelectorAll<HTMLAnchorElement>("nav a")];
    assert.deepEqual(
      links.map((link) => [link.textContent, link.getAttribute("href")]),
      [
        ["Planos", "/planos"],
        ["Sobre a Luíza", "/sobre"],
        ["Conteúdo", "/blog"],
        ["Dúvidas", "/duvidas"],
      ],
    );
    assert.equal(links[0].getAttribute("aria-current"), "page");
    assert.equal(
      view.container.querySelector(".kds-button-primary")?.getAttribute("href"),
      "/cotacao",
    );
  } finally {
    view.unmount();
  }
});

test("mobile menu traps keyboard focus and restores focus and scrolling on Escape", async () => {
  const view = setupHeader();
  const previousOverflow = document.body.style.overflow;
  try {
    act(() => {
      view.trigger.focus();
      view.trigger.click();
    });
    await act(async () => {
      await new Promise(requestAnimationFrame);
    });
    const dialog = document.body.querySelector('[role="dialog"]');
    assert.ok(dialog);
    assert.equal(dialog.id, view.trigger.getAttribute("aria-controls"));
    assert.equal(view.trigger.getAttribute("aria-expanded"), "true");
    assert.equal(document.body.style.overflow, "hidden");
    const controls = [
      ...dialog.querySelectorAll<HTMLElement>("button, a[href]"),
    ];
    const first = controls[0];
    const last = controls[controls.length - 1];
    assert.equal(document.activeElement, first);
    act(() =>
      document.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          shiftKey: true,
          bubbles: true,
        }),
      ),
    );
    assert.equal(document.activeElement, last);
    act(() =>
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
      ),
    );
    assert.equal(document.activeElement, first);
    act(() =>
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      ),
    );
    assert.equal(document.body.querySelector('[role="dialog"]'), null);
    assert.equal(view.trigger.getAttribute("aria-expanded"), "false");
    assert.equal(document.activeElement, view.trigger);
    assert.equal(document.body.style.overflow, previousOverflow);
  } finally {
    view.unmount();
  }
});

test("mobile navigation and resizing close the menu", () => {
  const view = setupHeader();
  try {
    act(() => view.trigger.click());
    const mobileLinks = [
      ...document.body.querySelectorAll<HTMLAnchorElement>(
        '[aria-label="Navegação móvel"] a',
      ),
    ].map((link) => link.getAttribute("href"));
    assert.deepEqual(mobileLinks, ["/", "/planos", "/sobre", "/blog", "/duvidas"]);
    act(() =>
      document.body
        .querySelector<HTMLAnchorElement>('[aria-label="Navegação móvel"] a[href="/duvidas"]')
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true })),
    );
    assert.equal(document.body.querySelector('[role="dialog"]'), null);
    act(() => view.trigger.click());
    act(() => view.resizeToDesktop());
    assert.equal(document.body.querySelector('[role="dialog"]'), null);
    assert.equal(document.body.style.overflow, "");
  } finally {
    view.unmount();
  }
});
