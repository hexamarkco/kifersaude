import type { ReactNode } from "react";
import { Heading, Text } from "../../../../design-system";

/** Abertura curta das páginas internas: diz onde a pessoa está e o que vai encontrar. */
export default function PublicPageIntro({
  eyebrow,
  title,
  children,
}: {
  eyebrow: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="site-intro" aria-labelledby="site-intro-title">
      <div className="wrap">
        <Text className="eyebrow">{eyebrow}</Text>
        <Heading family="display" level={1} id="site-intro-title">
          {title}
        </Heading>
        <Text className="lead">{children}</Text>
      </div>
    </section>
  );
}
