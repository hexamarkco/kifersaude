import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import PublicSeo from "../../components/public/PublicSeo";
import HomeBlog from "./components/HomeBlog";
import HomeAudience from "./components/home/HomeAudience";
import { HomeWhatsApp } from "./components/home/HomeContact";
import { HomeHero } from "./components/home/HomeIntro";
import HomePartners from "./components/home/HomePartners";
import { HomeClarity } from "./components/home/HomeJourney";
import HomeAboutTeaser from "./components/site/HomeAboutTeaser";
import PublicSiteLayout from "./components/site/PublicSiteLayout";
import { homePhotos, resolveLegacyHomeAnchor } from "./domain/homeContent";

/** Porta de entrada do site: apresenta a Kifer e leva cada visitante à página certa. */
export default function HomeScreen() {
  const location = useLocation();
  const navigate = useNavigate();
  const legacyTarget = resolveLegacyHomeAnchor(location.hash, location.search);

  useEffect(() => {
    if (legacyTarget) navigate(legacyTarget, { replace: true });
  }, [legacyTarget, navigate]);

  return (
    <>
      <PublicSeo
        title="Plano de saúde no RJ para PF, MEI e empresas"
        description="Compare planos de saúde no Rio de Janeiro para pessoa física, MEI e empresas com a Luíza Kifer. Rede, carência e custos explicados antes de você decidir."
        canonicalPath="/"
        imagePath={homePhotos.luizaHero}
        imageAlt="Luíza Kifer no escritório da Kifer Saúde"
      />
      <PublicSiteLayout current="inicio">
        <HomeHero />
        <HomePartners />
        <HomeAudience />
        <HomeClarity />
        <HomeAboutTeaser />
        <HomeBlog />
        <HomeWhatsApp />
      </PublicSiteLayout>
    </>
  );
}
