import {
  ArrowRight,
  ArrowUpRight,
  Briefcase,
  Building2,
  Mail,
  MessageCircle,
  Phone,
  ShieldCheck,
  User,
  type LucideIcon,
} from "lucide-react";
import { siteConfig } from "../../../../config/site";
import {
  Heading,
  Image,
  LinkButton,
  Text,
  TextLink,
} from "../../../../design-system";
import {
  QUOTE_PATH,
  buildHomeWhatsAppUrl,
  homeFaqs,
  homePhotos,
} from "../../domain/homeContent";
import { homePaths, type PlanOperatorLink } from "../../domain/sitePages";
import SiteOperatorGrid from "./SiteOperatorGrid";

const pathIcons: Record<string, LucideIcon> = {
  "pessoa-fisica": User,
  mei: Briefcase,
  empresas: Building2,
  operadoras: ShieldCheck,
};

/** Abertura da home: diz o que a Kifer faz e mostra por onde seguir. */
export function HomeOverview() {
  return (
    <section className="site-home-hero" aria-labelledby="home-title">
      <div className="wrap">
        <div className="site-home-hero-grid">
          <div>
            <Text className="eyebrow">Kifer Saúde · Rio de Janeiro</Text>
            <Heading family="display" level={1} id="home-title">
              Consultoria em planos de saúde para pessoas, famílias e
              empresas.
            </Heading>
            <Text className="lead">
              A Luíza Kifer compara operadoras, explica rede, carência e custos
              de cada opção e acompanha a contratação até o plano ativo.
            </Text>
            <div className="site-home-actions">
              <LinkButton size="lg" className="button" href={QUOTE_PATH}>
                Pedir cotação
                <ArrowUpRight aria-hidden="true" />
              </LinkButton>
              <LinkButton
                size="lg"
                variant="secondary"
                className="button quiet"
                href="/planos"
              >
                Ver os planos
              </LinkButton>
            </div>
          </div>
          <div className="site-home-photo">
            <Image
              src={homePhotos.luizaHero}
              alt="Luíza Kifer em seu escritório"
              width="1448"
              height="1086"
              loading="eager"
            />
          </div>
        </div>

        <nav className="site-home-paths" aria-labelledby="home-paths-title">
          <Heading
            family="display"
            level={2}
            id="home-paths-title"
            className="site-home-paths-title"
          >
            Por onde começar
          </Heading>
          <ul>
            {homePaths.map((path) => {
              const Icon = pathIcons[path.id] ?? ArrowRight;
              return (
                <li key={path.id}>
                  <TextLink href={path.href} className="site-home-path">
                    <span className="site-home-path-top">
                      <Icon aria-hidden="true" className="site-home-path-icon" />
                      <ArrowRight aria-hidden="true" className="site-home-path-arrow" />
                    </span>
                    <span className="site-home-path-title">{path.title}</span>
                    <span className="site-home-path-text">{path.text}</span>
                  </TextLink>
                </li>
              );
            })}
          </ul>
        </nav>
      </div>
    </section>
  );
}

/** Operadoras em grade fixa, cada uma levando à sua página. */
export function HomeOperators({
  operators,
}: {
  operators: readonly PlanOperatorLink[];
}) {
  if (operators.length === 0) return null;
  return (
    <section
      className="section site-operators site-home-operators"
      aria-labelledby="home-operators-title"
    >
      <div className="wrap">
        <div className="site-home-head">
          <Heading family="display" level={2} id="home-operators-title">
            Operadoras que comparamos
          </Heading>
          <TextLink className="text-link" href="/planos#operadoras">
            Como escolher entre elas
            <ArrowUpRight aria-hidden="true" />
          </TextLink>
        </div>
        <SiteOperatorGrid operators={operators} />
      </div>
    </section>
  );
}

/** Dúvidas mais comuns e canais de atendimento, sem faixa de venda. */
export function HomeHelp() {
  return (
    <section className="section site-home-help" aria-labelledby="home-help-title">
      <div className="wrap site-home-help-grid">
        <div>
          <div className="site-home-head">
            <Heading family="display" level={2} id="home-help-title">
              Dúvidas frequentes
            </Heading>
            <TextLink className="text-link" href="/duvidas">
              Ver todas as respostas
              <ArrowUpRight aria-hidden="true" />
            </TextLink>
          </div>
          <ul className="site-home-questions">
            {homeFaqs.slice(0, 4).map((item) => (
              <li key={item.question}>
                <TextLink href="/duvidas">
                  {item.question}
                  <ArrowRight aria-hidden="true" />
                </TextLink>
              </li>
            ))}
          </ul>
        </div>
        <aside className="site-home-contact" aria-labelledby="home-contact-title">
          <Heading family="display" level={2} id="home-contact-title">
            Atendimento
          </Heading>
          <Text>
            Fale direto com a Luíza pelo canal que preferir. Atendimento no
            Rio de Janeiro.
          </Text>
          <ul>
            <li>
              <MessageCircle aria-hidden="true" />
              <TextLink
                href={buildHomeWhatsAppUrl()}
                target="_blank"
                rel="noopener noreferrer"
              >
                Conversar no WhatsApp
              </TextLink>
            </li>
            <li>
              <Phone aria-hidden="true" />
              <TextLink href={siteConfig.telephoneHref}>
                {siteConfig.telephone}
              </TextLink>
            </li>
            <li>
              <Mail aria-hidden="true" />
              <TextLink href={`mailto:${siteConfig.email}`}>
                {siteConfig.email}
              </TextLink>
            </li>
          </ul>
        </aside>
      </div>
    </section>
  );
}
