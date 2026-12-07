import { homePhotos, type ContractKind } from "./homeContent";

/**
 * Provas de autoridade da /lp. Preencha somente com dados reais e verificáveis:
 * cada bloco aparece na página apenas quando o valor correspondente existir.
 * A Luíza entrega a produção por uma corretora parceira; não exibir registro
 * SUSEP como se fosse dela.
 */
export const landingProof: {
  yearsInMarket: number | null;
  livesServed: number | null;
  google: { rating: number; reviews: number } | null;
  instagramFollowers: string | null;
} = {
  yearsInMarket: null,
  livesServed: null,
  google: null,
  instagramFollowers: null,
};

export type LandingTestimonial = {
  quote: string;
  author: string;
  context: string;
};

/** Depoimentos reais e autorizados. A seção fica oculta enquanto a lista estiver vazia. */
export const landingTestimonials: readonly LandingTestimonial[] = [];

export const landingPhotos = {
  hero: homePhotos.luizaWhatsApp,
  authority: homePhotos.luizaAbout,
  closing: homePhotos.luizaHero,
} as const;

export const landingContractOptions: readonly {
  kind: ContractKind;
  label: string;
  description: string;
}[] = [
  { kind: "PF", label: "Família", description: "Pessoa física" },
  { kind: "MEI", label: "MEI", description: "Meu CNPJ" },
  { kind: "CNPJ", label: "Empresa", description: "Minha equipe" },
];

export const landingAnalysis = [
  {
    title: "Rede credenciada",
    text: "Hospitais, laboratórios e médicos perto de casa e do trabalho.",
  },
  {
    title: "Carência",
    text: "Quando você pode usar consultas, exames, internação e parto.",
  },
  {
    title: "Coparticipação",
    text: "Quanto você paga a cada uso e se compensa para o seu perfil.",
  },
  {
    title: "Reajuste",
    text: "Como o valor muda com o tempo e com a faixa de idade.",
  },
] as const;

export const landingAudiences = [
  {
    title: "Você e sua família",
    text: "Plano individual ou familiar, com rede perto de você.",
    photo: homePhotos.family,
    alt: "Imagem ilustrativa de uma família reunida no sofá",
    width: 1448,
    height: 1086,
  },
  {
    title: "MEI",
    text: "Plano empresarial no seu CNPJ, com requisitos conferidos.",
    photo: homePhotos.work,
    alt: "Imagem ilustrativa de uma profissional em seu escritório",
    width: 1448,
    height: 1086,
  },
  {
    title: "Pequenas empresas",
    text: "Benefício para o time, no tamanho do seu orçamento.",
    photo: homePhotos.business,
    alt: "Imagem ilustrativa de uma equipe conversando no escritório",
    width: 1122,
    height: 1402,
  },
] as const;

export const landingSteps = [
  {
    title: "Eu escuto você",
    text: "Quem vai participar, onde você se trata e o que não pode faltar.",
  },
  {
    title: "Comparo as opções",
    text: "Operadoras, rede, custos e regras lado a lado.",
  },
  {
    title: "Explico e você decide",
    text: "Sem pressa e sem pressão. Tire todas as dúvidas.",
  },
  {
    title: "Acompanho até a ativação",
    text: "Documentos, proposta e próximos passos com a operadora.",
  },
] as const;

export const landingFaqs = [
  {
    question: "A cotação tem custo?",
    answer: "Não. A cotação é gratuita e você só decide depois de entender as opções.",
  },
  {
    question: "O plano de saúde tem carência?",
    answer:
      "Varia conforme a operadora, o tipo de contratação e o produto. Antes de contratar, explico o que muda para consultas, exames, internações e urgência.",
  },
  {
    question: "MEI pode contratar plano empresarial?",
    answer:
      "Sim, com CNPJ ativo e enquadramento aceito pela operadora. Confiro os requisitos antes de apresentar a proposta.",
  },
  {
    question: "Qual a diferença entre adesão e empresarial?",
    answer:
      "O empresarial exige CNPJ. O por adesão exige vínculo com uma entidade de classe e pode ter regras diferentes de preço, carência e reajuste.",
  },
] as const;

export const formatLivesServed = (value: number): string =>
  `+${value.toLocaleString("pt-BR")}`;
