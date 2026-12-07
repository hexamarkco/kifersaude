import PublicSeo from "../../components/public/PublicSeo";
import { HomeFaq, HomeWhatsApp } from "./components/home/HomeContact";
import PublicSiteLayout from "./components/site/PublicSiteLayout";
import { homeFaqs } from "./domain/homeContent";

/** /duvidas: respostas de consulta, sem empurrar a cotação. */
export default function FaqScreen() {
  return (
    <>
      <PublicSeo
        title="Dúvidas sobre plano de saúde"
        description="Carência, MEI, adesão ou empresarial, cobertura no Rio de Janeiro: respostas diretas da Kifer Saúde sobre como contratar um plano de saúde."
        canonicalPath="/duvidas"
        breadcrumbs={[{ name: "Dúvidas", path: "/duvidas" }]}
        faqItems={homeFaqs}
      />
      <PublicSiteLayout current="duvidas">
        <HomeFaq />
        <HomeWhatsApp />
      </PublicSiteLayout>
    </>
  );
}
