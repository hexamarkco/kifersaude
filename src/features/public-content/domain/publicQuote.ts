import type { PublicLeadSubmission } from "../data/publicLeadApi";
import { AGE_RANGES, type ContractKind } from "./homeContent";

/**
 * Regras do pedido de cotação público, compartilhadas pela home e pela /lp.
 * O contrato de `public-lead-submit` aceita somente letras, espaço, ponto,
 * apóstrofo e hífen em nome e cidade, telefone com 10 ou 11 dígitos e
 * idades distribuídas nas faixas da ANS.
 */

export const MAX_QUOTE_LIVES = 99;
const MAX_AGE = 120;

export const normalizeQuotePhone = (value: string): string => {
  const digits = value.replace(/\D/g, "");
  return digits.startsWith("55") && digits.length > 11
    ? digits.slice(2, 13)
    : digits.slice(0, 11);
};

/** A sugestão de cidade usa "Niterói — RJ"; o servidor só aceita hífen simples. */
export const normalizeQuoteCity = (value: string): string =>
  value
    .replace(/\s*[‒-―−]\s*/g, " - ")
    .replace(/\s+/g, " ")
    .trim();

export const normalizeQuoteName = (value: string): string =>
  value.replace(/\s+/g, " ").trim();

export const ageRangeKey = (age: number): string => {
  const range =
    AGE_RANGES.find((label) => {
      if (label === "59+") return age >= 59;
      const [min, max] = label.split(" - ").map(Number);
      return age >= min && age <= max;
    }) ?? "59+";
  return range.replace(/\s+/g, "");
};

/**
 * Lê idades digitadas livremente ("34, 32 e 5", "34 32 5").
 * Retorna `null` quando algum número é inválido para o servidor.
 */
export const parseQuoteAges = (value: string): number[] | null => {
  const tokens = value.match(/\d+/g) ?? [];
  if (tokens.length === 0) return [];
  const ages = tokens.map((token) => Number.parseInt(token, 10));
  return ages.every((age) => Number.isInteger(age) && age >= 0 && age <= MAX_AGE)
    ? ages
    : null;
};

export const buildAgeSummary = (
  ages: number[],
): PublicLeadSubmission["ageSummary"] => {
  if (ages.length === 1) return { type: "single", age: ages[0] };
  const counts = Object.fromEntries(
    AGE_RANGES.map((range) => [range.replace(/\s+/g, ""), 0]),
  );
  for (const age of ages) counts[ageRangeKey(age)] += 1;
  return { type: "ranges", counts };
};

export const describeQuoteAges = (ages: number[]): string => {
  if (ages.length === 1)
    return `uma pessoa com ${ages[0]} ${ages[0] === 1 ? "ano" : "anos"}`;
  const list = ages.map(String);
  const last = list.pop();
  return `${ages.length} pessoas, com ${list.join(", ")} e ${last} anos`;
};

export const describeContractKind = (kind: ContractKind): string =>
  kind === "PF"
    ? "como pessoa física"
    : kind === "MEI"
      ? "como MEI"
      : "para minha empresa";

export const buildQuoteWhatsAppMessage = ({
  name,
  city,
  contractType,
  agesText,
}: {
  name: string;
  city: string;
  contractType: ContractKind;
  agesText: string;
}): string =>
  [
    "Olá! Acabei de preencher a cotação no site da Kifer.",
    `Meu nome é ${name}.`,
    `Minha cidade é ${city}.`,
    `Quero cotar ${describeContractKind(contractType)}.`,
    `O plano será para ${agesText}.`,
  ].join("\n");
