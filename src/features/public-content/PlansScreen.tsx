import { ArrowUpRight, Check } from "lucide-react";
import PublicSeo from "../../components/public/PublicSeo";
import { Heading, Image, LinkButton, Text, TextLink } from "../../design-system";
import { HomeWhatsApp } from "./components/home/HomeContact";
import PublicPageIntro from "./components/site/PublicPageIntro";
import PublicSiteLayout from "./components/site/PublicSiteLayout";
import { audienceAnchor, buildQuotePath, homeAudiences } from "./domain/homeContent";
import { planProfiles, type PlanOperatorLink } from "./domain/sitePages";

/** /planos: consulta por perfil de contratação e por operadora. */
export default function PlansScreen({ operators }: { operators: readonly PlanOperatorLink[] }) {
  return (
    <>
      <PublicSeo
        title="Planos de saúde para pessoa física, MEI e empresas no RJ"
        description="Entenda as opções de plano de saúde para pessoa física, MEI e pequenas empresas no Rio de Janeiro e conheça as operadoras que a Kifer compara."
        canonicalPath="/planos"
        breadcrumbs={[{ name: "Planos", path: "/planos" }]}
      />
      <PublicSiteLayout current="planos">
        <PublicPageIntro eyebrow="Planos de saúde" title="Qual plano faz sentido para você?">
          O tipo de contratação muda preço, carência e regras. Veja o que
          considerar em cada perfil e quais operadoras entram na comparação.
        </PublicPageIntro>

        <section className="section site-plans" aria-label="Planos por perfil">
          <div className="wrap site-plans-list">
            {planProfiles.map((profile) => {
              const audience = homeAudiences.find((item) => item.kind === profile.kind);
              return (
                <article
                  className="site-plan"
                  id={audienceAnchor(profile.kind)}
                  key={profile.kind}
                  aria-labelledby={`plano-${profile.kind}`}
                >
                  {audience && (
                    <div className="site-plan-photo">
                      <Image
                        src={audience.photo}
                        alt={audience.alt}
                        width={audience.photoWidth}
                        height={audience.photoHeight}
                        loading="lazy"
                      />
                    </div>
                  )}
                  <div className="site-plan-body">
                    <Text className="eyebrow">{profile.label}</Text>
                    <Heading family="display" level={2} id={`plano-${profile.kind}`}>
                      {profile.title}
                    </Heading>
                    <Text className="lead">{profile.summary}</Text>
                    <Text className="site-plan-who">{profile.whoFor}</Text>
                    <Heading family="display" level={3} className="site-plan-checks-title">
                      O que a gente confere com você
                    </Heading>
                    <ul className="site-plan-checks">
                      {profile.checks.map((item) => (
                        <li key={item}>
                          <Check aria-hidden="true" />
                          {item}
                        </li>
                      ))}
                    </ul>
                    <TextLink className="text-link" href={buildQuotePath(profile.kind)}>
                      {profile.quoteLabel}
                      <ArrowUpRight aria-hidden="true" />
                    </TextLink>
                  </div>
                </article>
              );
            })}
          </div>
        </section>

        <section className="section site-operators" id="operadoras" aria-labelledby="operadoras-title">
          <div className="wrap">
            <div className="section-head">
              <div>
                <Text className="eyebrow">Operadoras</Text>
                <Heading family="display" level={2} id="operadoras-title">
                  Operadoras que entram na comparação
                </Heading>
              </div>
              <Text className="lead">
                Cada operadora tem rede, produtos e regras próprias. Abra a
                página de cada uma para ver o que considerar antes de contratar.
              </Text>
            </div>
            <ul className="site-operators-grid">
              {operators.map((operator) => (
                <li key={operator.path}>
                  <TextLink href={operator.path} className="site-operator">
                    <span className="site-operator-logo">
                      {operator.logoPath && (
                        <Image src={operator.logoPath} alt="" loading="lazy" />
                      )}
                    </span>
                    <span className="site-operator-name">
                      {operator.name}
                      <ArrowUpRight aria-hidden="true" />
                    </span>
                  </TextLink>
                </li>
              ))}
            </ul>
            <div className="site-operators-cta">
              <Text>Não sabe por onde começar? A comparação é gratuita.</Text>
              <LinkButton href={buildQuotePath()} size="lg" className="button">
                Pedir uma cotação
                <ArrowUpRight aria-hidden="true" />
              </LinkButton>
            </div>
          </div>
        </section>
        <HomeWhatsApp />
      </PublicSiteLayout>
    </>
  );
}
