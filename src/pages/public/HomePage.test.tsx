import { render } from "@testing-library/react";
import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import HomePage from "./HomePage";

vi.mock("../../features/public-content/data/publicLeadApi", () => ({
  submitPublicLead: async () => {},
  loadPublicHomeMetrics: async () => [],
}));
vi.mock("../../features/public-content/data/publicBlogRepository", () => ({
  listPublishedArticles: async () => [],
}));

function CurrentLocation() {
  const location = useLocation();
  return <output data-testid="location">{`${location.pathname}${location.search}${location.hash}`}</output>;
}

function setup(path = "/") {
  const previousMedia = window.matchMedia;
  window.matchMedia = () =>
    ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }) as unknown as MediaQueryList;
  const view = render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/" element={<HomePage />} />
        <Route path="*" element={<CurrentLocation />} />
      </Routes>
    </MemoryRouter>,
  );
  return {
    ...view,
    unmount() {
      view.unmount();
      window.matchMedia = previousMedia;
    },
  };
}

test("a home é porta de entrada: sem formulário, com caminhos para as páginas do site", () => {
  const view = setup();
  try {
    assert.equal(view.container.querySelector("#cotacao form"), null);
    assert.equal(view.container.querySelector("#duvidas"), null);
    const hrefs = [...view.container.querySelectorAll<HTMLAnchorElement>("main a")].map(
      (link) => link.getAttribute("href"),
    );
    assert.ok(hrefs.includes("/cotacao"), "abertura leva à página de cotação");
    assert.ok(hrefs.includes("/sobre"), "apresentação leva à página da Luíza");
    assert.ok(hrefs.includes("/planos#mei"), "perfis levam à página de planos");
    assert.ok(!hrefs.some((href) => href?.startsWith("#cotacao")));
  } finally {
    view.unmount();
  }
});

test("âncoras antigas da home levam às novas páginas", () => {
  const cases = [
    ["/?operadora=amil#cotacao", "/cotacao?operadora=amil"],
    ["/#duvidas", "/duvidas"],
    ["/#como-funciona", "/sobre#como-funciona"],
    ["/#para-quem", "/planos"],
  ];
  for (const [from, to] of cases) {
    const view = setup(from);
    try {
      assert.equal(view.container.querySelector("[data-testid=\"location\"]")?.textContent, to);
    } finally {
      view.unmount();
    }
  }
});
