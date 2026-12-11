import { ArrowUpRight } from "lucide-react";
import { Image, TextLink } from "../../../../design-system";
import { findPartnerByLogo, type PartnerLogoBox } from "../../domain/homePartners";
import type { PlanOperatorLink } from "../../domain/sitePages";
import PartnerLogo from "./PartnerLogo";

/** Caixa das logos nos cartões: menor que a faixa da /lp, mesmo peso visual entre elas. */
const CARD_LOGO_BOX: PartnerLogoBox = { area: 2600, maxWidth: 132, maxHeight: 40 };

function OperatorLogo({ logoPath }: { logoPath: string | null }) {
  const partner = findPartnerByLogo(logoPath);
  if (partner) return <PartnerLogo partner={partner} alt="" box={CARD_LOGO_BOX} />;
  return logoPath ? <Image src={logoPath} alt="" loading="lazy" /> : null;
}

/** Lista de operadoras com link para a página de cada uma (home e /planos). */
export default function SiteOperatorGrid({
  operators,
}: {
  operators: readonly PlanOperatorLink[];
}) {
  return (
    <ul className="site-operators-grid">
      {operators.map((operator) => (
        <li key={operator.path}>
          <TextLink href={operator.path} className="site-operator">
            <span className="site-operator-logo">
              <OperatorLogo logoPath={operator.logoPath} />
            </span>
            <span className="site-operator-name">
              {operator.name}
              <ArrowUpRight aria-hidden="true" />
            </span>
          </TextLink>
        </li>
      ))}
    </ul>
  );
}
