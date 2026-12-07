import { useLocation } from "react-router-dom";
import PublicSeo from "../../components/public/PublicSeo";
import { HomeWhatsApp } from "./components/home/HomeContact";
import HomeQuoteForm from "./components/home/HomeQuoteForm";
import PublicSiteLayout from "./components/site/PublicSiteLayout";
import { readQuoteKind } from "./domain/homeContent";
import { useHomeQuote } from "./hooks/useHomeQuote";

/** /cotacao: o pedido de cotação do site, com o perfil escolhido em outra página já marcado. */
export default function QuoteScreen() {
  const { search } = useLocation();
  const quote = useHomeQuote(readQuoteKind(search) ?? "PF");
  return (
    <>
      <PublicSeo
        title="Pedir cotação de plano de saúde"
        description="Peça uma cotação gratuita de plano de saúde no Rio de Janeiro para pessoa física, MEI ou empresa. A Kifer compara as opções e explica cada detalhe."
        canonicalPath="/cotacao"
        breadcrumbs={[{ name: "Cotação", path: "/cotacao" }]}
      />
      <PublicSiteLayout current="cotacao" className="site-quote-page">
        <HomeQuoteForm quote={quote} headingLevel={1} />
        <HomeWhatsApp />
      </PublicSiteLayout>
    </>
  );
}
