import assert from "node:assert/strict";
import { test } from "vitest";
import { validatePublicLeadPayload } from "../../../../../supabase/functions/_shared/public-lead-validation";
import {
  ageRangeKey,
  buildAgeSummary,
  buildQuoteWhatsAppMessage,
  describeQuoteAges,
  normalizeQuoteCity,
  normalizeQuotePhone,
  parseQuoteAges,
} from "../publicQuote";

test("city suggestions with an em dash are normalized to what the server accepts", () => {
  assert.equal(normalizeQuoteCity("Niterói — RJ"), "Niterói - RJ");
  assert.equal(normalizeQuoteCity("  São  Gonçalo – RJ "), "São Gonçalo - RJ");
  assert.equal(normalizeQuoteCity("Rio de Janeiro"), "Rio de Janeiro");
});

test("phones keep 10 or 11 national digits, dropping the country code", () => {
  assert.equal(normalizeQuotePhone("(21) 99999-9999"), "21999999999");
  assert.equal(normalizeQuotePhone("+55 21 99999-9999"), "21999999999");
  assert.equal(normalizeQuotePhone("21 3333-4444"), "2133334444");
});

test("free-text ages are read in any common format and rejected when impossible", () => {
  assert.deepEqual(parseQuoteAges("34, 32 e 5"), [34, 32, 5]);
  assert.deepEqual(parseQuoteAges("34 32"), [34, 32]);
  assert.deepEqual(parseQuoteAges(""), []);
  assert.equal(parseQuoteAges("34 e 130"), null);
});

test("ages map to the ANS ranges used by the CRM", () => {
  assert.equal(ageRangeKey(0), "00-18");
  assert.equal(ageRangeKey(18), "00-18");
  assert.equal(ageRangeKey(19), "19-23");
  assert.equal(ageRangeKey(58), "54-58");
  assert.equal(ageRangeKey(59), "59+");
  assert.equal(ageRangeKey(90), "59+");
});

test("age summaries produce payloads accepted by public-lead-submit", () => {
  const base = {
    name: "Ana Maria",
    phone: "21999999999",
    city: normalizeQuoteCity("Niterói — RJ"),
    contractType: "PF",
    website: "",
  };
  const single = validatePublicLeadPayload({
    ...base,
    totalLives: 1,
    ageSummary: buildAgeSummary([34]),
  });
  assert.deepEqual(single?.ageSummary, { type: "single", age: 34 });

  const family = validatePublicLeadPayload({
    ...base,
    totalLives: 3,
    ageSummary: buildAgeSummary([34, 32, 5]),
  });
  assert.equal(family?.totalLives, 3);
  assert.equal(family?.ageSummary.type, "ranges");
});

test("the WhatsApp continuation describes the request in plain language", () => {
  assert.equal(describeQuoteAges([1]), "uma pessoa com 1 ano");
  assert.equal(describeQuoteAges([34, 32, 5]), "3 pessoas, com 34, 32 e 5 anos");
  assert.equal(
    buildQuoteWhatsAppMessage({
      name: "Ana",
      city: "Niterói - RJ",
      contractType: "MEI",
      agesText: "uma pessoa com 34 anos",
    }),
    [
      "Olá! Acabei de preencher a cotação no site da Kifer.",
      "Meu nome é Ana.",
      "Minha cidade é Niterói - RJ.",
      "Quero cotar como MEI.",
      "O plano será para uma pessoa com 34 anos.",
    ].join("\n"),
  );
});
