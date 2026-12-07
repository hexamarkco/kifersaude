import type { ContractKind } from "./homeContent";

/** Operadora exibida na página de planos; a lista vem da feature operator-landings. */
export type PlanOperatorLink = {
  name: string;
  path: string;
  logoPath: string | null;
};

/** Conteúdo de consulta da página /planos, por perfil de contratação. */
export const planProfiles: readonly {
  kind: ContractKind;
  label: string;
  title: string;
  summary: string;
  whoFor: string;
  checks: readonly string[];
  quoteLabel: string;
}[] = [
  {
    kind: "PF",
    label: "Pessoa física",
    title: "Plano para você e sua família",
    summary:
      "Contratação no seu CPF, para você sozinho ou junto com quem mora com você.",
    whoFor:
      "Para quem não tem CNPJ ou prefere um plano em nome próprio. Quando há vínculo com uma entidade de classe, também avaliamos planos por adesão.",
    checks: [
      "Hospitais, laboratórios e médicos perto de casa e do trabalho",
      "Carência para consultas, exames, internação e parto",
      "Coparticipação: quanto se paga a cada uso",
      "Como o valor muda com a faixa de idade",
    ],
    quoteLabel: "Pedir cotação para pessoa física",
  },
  {
    kind: "MEI",
    label: "MEI",
    title: "Plano empresarial no seu CNPJ",
    summary:
      "Com CNPJ ativo e enquadramento aceito pela operadora, o MEI pode avaliar planos empresariais.",
    whoFor:
      "Para quem tem MEI e quer comparar o plano empresarial com as opções individuais antes de decidir.",
    checks: [
      "Requisitos do CNPJ e tempo de abertura exigidos pela operadora",
      "Quem pode entrar no plano junto com você",
      "Diferença de preço e de regras em relação ao plano individual",
      "Documentos necessários para a proposta",
    ],
    quoteLabel: "Pedir cotação para MEI",
  },
  {
    kind: "CNPJ",
    label: "Pequenas empresas",
    title: "Benefício de saúde para a sua equipe",
    summary:
      "Plano empresarial para sócios e funcionários, no tamanho do time e do orçamento da empresa.",
    whoFor:
      "Para pequenas empresas que querem oferecer plano de saúde e precisam comparar operadoras com calma.",
    checks: [
      "Número mínimo de pessoas exigido por cada produto",
      "Rede de atendimento perto de onde a equipe mora e trabalha",
      "Coparticipação e impacto no custo mensal da empresa",
      "Inclusão de novos funcionários e dependentes depois da contratação",
    ],
    quoteLabel: "Pedir cotação para empresa",
  },
];

/** Atalhos da home para as páginas de consulta do site. */
export const homePaths: readonly {
  id: string;
  title: string;
  text: string;
  href: string;
}[] = [
  {
    id: "pessoa-fisica",
    title: "Para você e sua família",
    text: "Plano no seu CPF, com rede perto de casa e do trabalho.",
    href: "/planos#pessoa-fisica",
  },
  {
    id: "mei",
    title: "Para quem tem MEI",
    text: "Quando o plano empresarial no CNPJ vale a pena.",
    href: "/planos#mei",
  },
  {
    id: "empresas",
    title: "Para pequenas empresas",
    text: "Benefício de saúde para sócios e funcionários.",
    href: "/planos#empresas",
  },
  {
    id: "operadoras",
    title: "Operadoras",
    text: "O que considerar em cada operadora antes de contratar.",
    href: "/planos#operadoras",
  },
];
