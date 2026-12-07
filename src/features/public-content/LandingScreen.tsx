import { Check, Instagram, MessageCircle } from "lucide-react";
import PublicSeo from "../../components/public/PublicSeo";
import { siteConfig } from "../../config/site";
import {
  Heading,
  Image,
  LinkButton,
  PublicShell,
  Text,
  TextLink,
} from "../../design-system";
import HomeBrand from "./components/home/HomeBrand";
import LandingQuoteForm from "./components/landing/LandingQuoteForm";
import { buildHomeWhatsAppUrl } from "./domain/homeContent";
import { homePartners } from "./domain/homePartners";
import {
  formatLivesServed,
  landingAnalysis,
  landingAudiences,
  landingFaqs,
  landingPhotos,
  landingProof,
  landingSteps,
  landingTestimonials,
} from "./domain/landingContent";
import { trackPublicConversion } from "./domain/publicAnalytics";
import { useLandingQuote } from "./hooks/useLandingQuote";

const whatsappUrl = buildHomeWhatsAppUrl(
  "Olá, Luíza! Vim pelo site e quero uma cotação de plano de saúde.",
);
const trackWhatsApp = (placement: string) =>
  trackPublicConversion("public_whatsapp_click", { page: "lp", placement });

const featuredPartners = homePartners.slice(0, 5);

function heroProof(): { value: string; label: string }[] {
  const items: { value: string; label: string }[] = [];
  if (landingProof.livesServed)
    items.push({ value: formatLivesServed(landingProof.livesServed), label: "vidas atendidas" });
  if (landingProof.yearsInMarket)
    items.push({ value: `${landingProof.yearsInMarket} anos`, label: "no mercado de saúde" });
  if (landingProof.google)
    items.push({
      value: `${landingProof.google.rating.toLocaleString("pt-BR")} ★`,
      label: "nota no Google",
    });
  return items;
}

const heroFallback = [
  "Cotação gratuita e sem compromisso",
  "Atendimento pessoal pelo WhatsApp",
  "Acompanhamento até a ativação",
];

/** /lp: página de anúncio. Um objetivo só — o pedido de cotação com a Luíza. */
export default function LandingScreen() {
  const quote = useLandingQuote();
  const proof = heroProof();

  return (
    <>
      <PublicSeo
        title="Cotação de plano de saúde com Luíza Kifer"
        description="Fale com a Luíza Kifer e receba uma cotação de plano de saúde no Rio de Janeiro, com rede, carência e coparticipação explicadas no WhatsApp."
        canonicalPath="/lp"
        indexable={false}
        imagePath={landingPhotos.hero}
        imageAlt="Luíza Kifer, corretora de planos de saúde"
      />
      <PublicShell width="full" className="kifer-landing lp-page">
        <header className="lp-header">
          <div className="lp-wrap lp-header-row">
            <span className="lp-brand">
              <HomeBrand />
              <Text as="span" size="xs" className="lp-muted">
                por Luíza Kifer
              </Text>
            </span>
            <div className="lp-header-actions">
              <TextLink
                href={siteConfig.instagramUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="lp-desktop-only"
              >
                @souluizakifer
              </TextLink>
              <LinkButton
                href={whatsappUrl}
                target="_blank"
                rel="noopener noreferrer"
                variant="secondary"
                className="lp-desktop-only"
                onClick={() => trackWhatsApp("topo")}
              >
                <MessageCircle aria-hidden="true" />
                WhatsApp
              </LinkButton>
            </div>
          </div>
        </header>

        <main id="conteudo-principal">
          <section className="lp-wrap lp-hero" aria-labelledby="lp-title">
            <div className="lp-hero-photo">
              <Image
                src={landingPhotos.hero}
                alt="Luíza Kifer, corretora de planos de saúde"
                width={1122}
                height={1402}
                loading="eager"
              />
              <div className="lp-hero-card">
                <div>
                  <strong>Luíza Kifer</strong>
                  <span>Corretora de planos de saúde · Kifer Saúde</span>
                </div>
                <span className="lp-chip-success">Atendimento pessoal</span>
              </div>
            </div>
            <div className="lp-hero-copy">
              <Text className="lp-eyebrow-chip">
                Luíza Kifer · Planos de saúde no Rio de Janeiro
              </Text>
              <Heading family="display" level={1} id="lp-title">
                Antes de assinar um plano de saúde, fale com quem entende as regras.
              </Heading>
              <Text className="lp-lead">
                Eu sou a Luíza. Comparo operadoras, rede credenciada, carência e
                coparticipação e te explico tudo pessoalmente, no WhatsApp. Sem
                call center, sem letra miúda.
              </Text>
              <div className="lp-actions">
                <LinkButton href="#cotacao" size="lg" className="lp-button">
                  Quero minha cotação com a Luíza
                </LinkButton>
                <LinkButton
                  href={whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  size="lg"
                  variant="secondary"
                  className="lp-button"
                  onClick={() => trackWhatsApp("abertura")}
                >
                  Falar no WhatsApp
                </LinkButton>
              </div>
              {proof.length > 0 ? (
                <dl className="lp-proof">
                  {proof.map((item) => (
                    <div key={item.label}>
                      <dt>{item.value}</dt>
                      <dd>{item.label}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <ul className="lp-checks">
                  {heroFallback.map((text) => (
                    <li key={text}>
                      <Check aria-hidden="true" />
                      {text}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </section>

          <section className="lp-partners" aria-label="Operadoras comparadas">
            <div className="lp-wrap">
              <Text className="lp-muted">Comparo opções das principais operadoras do Rio</Text>
              <ul>
                {featuredPartners.map((partner) => (
                  <li key={partner.label}>
                    <Image
                      src={partner.src}
                      alt={partner.label}
                      width={partner.size[0]}
                      height={partner.size[1]}
                      loading="lazy"
                    />
                  </li>
                ))}
              </ul>
            </div>
          </section>

          <section id="cotacao" className="lp-wrap lp-section lp-quote" aria-label="Pedido de cotação">
            <LandingQuoteForm quote={quote} />
            <div className="lp-analysis">
              <Text className="lp-eyebrow">O que eu analiso por você</Text>
              <Heading family="display" level={2}>
                Preço é só uma parte. Eu olho o que pesa no dia a dia.
              </Heading>
              <ul>
                {landingAnalysis.map((item) => (
                  <li key={item.title}>
                    <strong>{item.title}</strong>
                    <span>{item.text}</span>
                  </li>
                ))}
              </ul>
            </div>
          </section>

          <section className="lp-authority" aria-labelledby="lp-authority-title">
            <div className="lp-wrap lp-section lp-authority-grid">
              <div className="lp-authority-photo">
                <Image
                  src={landingPhotos.authority}
                  alt="Luíza Kifer em seu escritório"
                  width={1448}
                  height={1086}
                  loading="lazy"
                />
                <TextLink
                  href={siteConfig.instagramUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="lp-instagram"
                >
                  <Instagram aria-hidden="true" />
                  @souluizakifer
                  {landingProof.instagramFollowers
                    ? ` · ${landingProof.instagramFollowers} seguidores`
                    : ""}
                </TextLink>
              </div>
              <div className="lp-authority-copy">
                <Text className="lp-eyebrow">Quem cuida da sua cotação</Text>
                <Heading family="display" level={2} id="lp-authority-title">
                  Luíza Kifer, a corretora que explica antes de vender.
                </Heading>
                <Text className="lp-lead">
                  Por trás de cada cotação tem uma pessoa, uma família ou uma
                  equipe. À frente da Kifer Saúde, a Luíza atende pessoas, MEIs
                  e empresas no Rio de Janeiro e região metropolitana, do
                  primeiro contato até o plano ativo.
                </Text>
                <blockquote>
                  “Meu trabalho é fazer você entender o que está contratando
                  antes de assinar.”
                </blockquote>
                <dl className="lp-credentials">
                  {landingProof.yearsInMarket ? (
                    <div>
                      <dt>Experiência</dt>
                      <dd>{landingProof.yearsInMarket} anos no mercado de saúde</dd>
                    </div>
                  ) : null}
                  <div>
                    <dt>Atendimento</dt>
                    <dd>Do primeiro contato à ativação</dd>
                  </div>
                  <div>
                    <dt>Onde atende</dt>
                    <dd>Rio de Janeiro e região</dd>
                  </div>
                  <div>
                    <dt>Como fala com você</dt>
                    <dd>Pessoalmente, pelo WhatsApp</dd>
                  </div>
                </dl>
                <LinkButton href="#cotacao" size="lg" className="lp-button lp-button-light">
                  Quero falar com a Luíza
                </LinkButton>
              </div>
            </div>
          </section>

          {landingTestimonials.length > 0 && (
            <section className="lp-wrap lp-section" aria-labelledby="lp-testimonials-title">
              <div className="lp-section-head">
                <Heading family="display" level={2} id="lp-testimonials-title">
                  Quem já escolheu com a Luíza
                </Heading>
                {landingProof.google && (
                  <Text className="lp-badge">
                    <strong>{landingProof.google.rating.toLocaleString("pt-BR")} ★</strong>{" "}
                    no Google · {landingProof.google.reviews} avaliações
                  </Text>
                )}
              </div>
              <ul className="lp-cards">
                {landingTestimonials.map((item) => (
                  <li key={item.author}>
                    <blockquote>“{item.quote}”</blockquote>
                    <Text size="sm" className="lp-muted">
                      {item.author} · {item.context}
                    </Text>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="lp-surface" aria-labelledby="lp-audience-title">
            <div className="lp-wrap lp-section">
              <Heading family="display" level={2} id="lp-audience-title">
                Para quem eu faço cotação
              </Heading>
              <ul className="lp-cards lp-audiences">
                {landingAudiences.map((item) => (
                  <li key={item.title}>
                    <Image
                      src={item.photo}
                      alt={item.alt}
                      width={item.width}
                      height={item.height}
                      loading="lazy"
                    />
                    <div>
                      <Heading family="display" level={3} size="sm">
                        {item.title}
                      </Heading>
                      <Text size="sm">{item.text}</Text>
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          </section>

          <section className="lp-wrap lp-section" aria-labelledby="lp-steps-title">
            <Heading family="display" level={2} id="lp-steps-title">
              Como eu trabalho
            </Heading>
            <ol className="lp-steps">
              {landingSteps.map((item, index) => (
                <li key={item.title}>
                  <strong>
                    {index + 1}. {item.title}
                  </strong>
                  <span>{item.text}</span>
                </li>
              ))}
            </ol>
          </section>

          <section className="lp-surface" aria-labelledby="lp-faq-title">
            <div className="lp-wrap lp-section lp-faq">
              <Heading family="display" level={2} id="lp-faq-title">
                Dúvidas frequentes
              </Heading>
              {landingFaqs.map((item, index) => (
                <details key={item.question} open={index === 0}>
                  <summary>{item.question}</summary>
                  <Text>{item.answer}</Text>
                </details>
              ))}
            </div>
          </section>

          <section className="lp-closing" aria-labelledby="lp-closing-title">
            <div className="lp-wrap lp-section lp-closing-row">
              <Image
                src={landingPhotos.closing}
                alt="Luíza Kifer"
                width={1448}
                height={1086}
                loading="lazy"
              />
              <div>
                <Heading family="display" level={2} id="lp-closing-title">
                  Fale direto comigo.
                </Heading>
                <Text>
                  Me conte o que você procura e eu preparo as opções com calma,
                  explicadas no WhatsApp.
                </Text>
                <Text className="lp-signature">Luíza Kifer · Kifer Saúde</Text>
              </div>
              <div className="lp-closing-actions">
                <LinkButton href="#cotacao" size="lg" className="lp-button lp-button-light lp-closing-quote">
                  Quero minha cotação
                </LinkButton>
                <LinkButton
                  href={whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  size="lg"
                  variant="ghost"
                  className="lp-button lp-button-outline-light"
                  onClick={() => trackWhatsApp("fechamento")}
                >
                  Chamar no WhatsApp
                </LinkButton>
              </div>
            </div>
          </section>
        </main>

        <footer className="lp-wrap lp-footer">
          <Text size="sm">
            {siteConfig.legalName} · CNPJ {siteConfig.cnpj} · Rio de Janeiro
          </Text>
          <Text size="sm">
            <TextLink href="/politica-de-privacidade">Política de privacidade</TextLink> ·{" "}
            {siteConfig.email}
          </Text>
        </footer>

        <div className="lp-mobile-bar">
          <LinkButton href="#cotacao" size="lg" className="lp-button">
            Quero minha cotação
          </LinkButton>
          <LinkButton
            href={whatsappUrl}
            target="_blank"
            rel="noopener noreferrer"
            size="lg"
            variant="success"
            className="lp-mobile-whatsapp"
            aria-label="Falar com a Luíza no WhatsApp"
            onClick={() => trackWhatsApp("barra-celular")}
          >
            <MessageCircle aria-hidden="true" />
          </LinkButton>
        </div>
      </PublicShell>
    </>
  );
}
