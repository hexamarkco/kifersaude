import { ArrowUpRight } from "lucide-react";
import { Image, TextLink } from "../../../../design-system";
import type { PlanOperatorLink } from "../../domain/sitePages";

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
  );
}
