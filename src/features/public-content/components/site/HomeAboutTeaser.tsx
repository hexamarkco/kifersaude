import { ArrowUpRight } from "lucide-react";
import { Heading, Image, Text, TextLink } from "../../../../design-system";
import { homePhotos } from "../../domain/homeContent";

/** Apresentação curta na home; a história completa fica em /sobre. */
export default function HomeAboutTeaser() {
  return (
    <section className="section site-teaser" aria-labelledby="teaser-title">
      <div className="wrap site-teaser-grid">
        <div className="site-teaser-photo">
          <Image
            src={homePhotos.luizaAbout}
            alt="Luíza Kifer à mesa de trabalho"
            width="1448"
            height="1086"
            loading="lazy"
          />
        </div>
        <div>
          <Text className="eyebrow">Quem cuida da sua cotação</Text>
          <Heading family="display" level={2} id="teaser-title">
            Prazer, eu sou a Luíza Kifer.
          </Heading>
          <Text className="lead">
            Comparo operadoras, explico as regras de cada plano e acompanho
            você até o plano ativo. Uma escolha importante merece um
            atendimento próximo.
          </Text>
          <TextLink className="text-link" href="/sobre">
            Conheça a Luíza e como ela trabalha
            <ArrowUpRight aria-hidden="true" />
          </TextLink>
        </div>
      </div>
    </section>
  );
}
