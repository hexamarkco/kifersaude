import PublicSeo from "../../components/public/PublicSeo";
import { HomeWhatsApp } from "./components/home/HomeContact";
import { HomeAbout, HomeClarity, HomeProcess } from "./components/home/HomeJourney";
import PublicPageIntro from "./components/site/PublicPageIntro";
import PublicSiteLayout from "./components/site/PublicSiteLayout";
import { homePhotos } from "./domain/homeContent";

/** /sobre: quem é a Luíza e como funciona o atendimento da Kifer. */
export default function AboutScreen() {
  return (
    <>
      <PublicSeo
        title="Sobre Luíza Kifer"
        description="Conheça a Luíza Kifer e a Kifer Saúde: atendimento próximo para comparar planos de saúde no Rio de Janeiro, do primeiro contato até o plano ativo."
        canonicalPath="/sobre"
        breadcrumbs={[{ name: "Sobre a Luíza", path: "/sobre" }]}
        imagePath={homePhotos.luizaAbout}
        imageAlt="Luíza Kifer à mesa de trabalho"
      />
      <PublicSiteLayout current="sobre">
        <PublicPageIntro eyebrow="Sobre a Luíza" title="Quem está por trás da Kifer Saúde">
          A Kifer Saúde é o trabalho da Luíza Kifer: ajudar pessoas, famílias e
          empresas do Rio de Janeiro a escolher um plano de saúde entendendo o
          que estão contratando.
        </PublicPageIntro>
        <HomeAbout />
        <HomeClarity />
        <HomeProcess />
        <HomeWhatsApp />
      </PublicSiteLayout>
    </>
  );
}
