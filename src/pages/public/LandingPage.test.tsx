import { act } from "react";
import { Simulate } from "react-dom/test-utils";
import { render } from "@testing-library/react";
import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { validatePublicLeadPayload } from "../../../supabase/functions/_shared/public-lead-validation";
import LandingPage from "./LandingPage";

const api = vi.hoisted(() => ({
  submissions: [] as unknown[],
  fail: false,
}));
vi.mock("../../features/public-content/data/publicLeadApi", () => ({
  submitPublicLead: async (payload: unknown) => {
    api.submissions.push(payload);
    if (api.fail) throw new Error("Falha simulada");
  },
  loadPublicHomeMetrics: async () => [],
}));

function setup() {
  api.submissions = [];
  api.fail = false;
  const previousOpen = window.open;
  const opened: string[] = [];
  window.open = (url) => {
    opened.push(String(url));
    return null;
  };
  const view = render(<LandingPage />);
  return {
    ...view,
    opened,
    submit: () =>
      act(async () => Simulate.submit(view.container.querySelector("#cotacao form")!)),
    unmount() {
      view.unmount();
      window.open = previousOpen;
    },
  };
}

function field(container: HTMLElement, id: string, value: string) {
  const control = container.querySelector<HTMLElement>(`#${id}`)!;
  const input =
    control instanceof HTMLButtonElement
      ? container.querySelector("#cotacao select")!
      : (control as HTMLInputElement);
  act(() => {
    Object.getOwnPropertyDescriptor(
      input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    Simulate.change(input, {
      target: Object.assign(document.createElement("input"), { value }),
    });
  });
}

test("a /lp grava o lead em dois passos com o mesmo contrato aceito pelo servidor", async () => {
  const view = setup();
  try {
    act(() =>
      view.container
        .querySelector<HTMLInputElement>('input[name="lp-contract-type"][value="MEI"]')!
        .click(),
    );
    field(view.container, "lp-lives", "3");
    field(view.container, "lp-ages", "34, 32 e 5");
    await view.submit();
    assert.equal(api.submissions.length, 0, "o primeiro passo não envia nada");

    field(view.container, "lp-name", "Contato de teste");
    field(view.container, "lp-phone", "(21) 99999-9999");
    field(view.container, "lp-city", "Niterói — RJ");
    await view.submit();

    assert.equal(api.submissions.length, 1);
    const payload = api.submissions[0] as Record<string, unknown>;
    assert.equal(payload.contractType, "MEI");
    assert.equal(payload.totalLives, 3);
    assert.equal(payload.city, "Niterói - RJ");
    assert.ok(validatePublicLeadPayload(payload), "payload aceito pelo public-lead-submit");
    assert.equal(view.opened.length, 0, "não abre o WhatsApp sozinho");
    const continuation = view.container.querySelector<HTMLAnchorElement>(
      '.lp-form-sent a[href^="https://wa.me/5521997462039?text="]',
    );
    assert.ok(view.container.textContent?.includes("Recebi seus dados!"));
    assert.ok(decodeURIComponent(continuation!.href).includes("Quero cotar como MEI."));
  } finally {
    view.unmount();
  }
});

test("idades que não batem com o número de pessoas impedem o avanço", async () => {
  const view = setup();
  try {
    field(view.container, "lp-lives", "2");
    field(view.container, "lp-ages", "34");
    await view.submit();
    assert.ok(view.container.querySelector("#lp-ages"), "continua no primeiro passo");
    assert.ok(view.container.textContent?.includes("Informe uma idade para cada pessoa."));
  } finally {
    view.unmount();
  }
});

test("falha no envio mantém os dados e oferece o WhatsApp", async () => {
  const view = setup();
  try {
    field(view.container, "lp-ages", "40");
    await view.submit();
    field(view.container, "lp-name", "Contato de teste");
    field(view.container, "lp-phone", "(21) 99999-9999");
    field(view.container, "lp-city", "Rio de Janeiro");
    api.fail = true;
    await view.submit();
    assert.ok(view.container.textContent?.includes("Não conseguimos enviar seus dados agora."));
    assert.equal(view.container.querySelector<HTMLInputElement>("#lp-name")?.value, "Contato de teste");
  } finally {
    view.unmount();
  }
});

test("a /lp não exibe provas sem dado real nem registro SUSEP", () => {
  const view = setup();
  try {
    const text = view.container.textContent ?? "";
    assert.ok(!text.includes("["));
    assert.ok(!/SUSEP/i.test(text));
    assert.ok(!text.includes("Quem já escolheu com a Luíza"));
  } finally {
    view.unmount();
  }
});
