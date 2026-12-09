import { useId, useState, type CSSProperties } from "react";
import { Pause, Play } from "lucide-react";
import { IconButton, Image, Text } from "../../../../design-system";
import { getPartnerLogoLayout, homePartners } from "../../domain/homePartners";

type Partner = (typeof homePartners)[number];

// Cada operadora aparece em uma linha só; a de baixo fica deslocada meio espaço,
// formando um desenho em triângulo com a de cima.
const TOP_LABELS = ["Amil", "Bradesco Saúde", "SulAmérica Saúde", "Porto Saúde", "Unimed do Brasil", "Hapvida"];
const topRow = homePartners.filter((partner) => TOP_LABELS.includes(partner.label));
const bottomRow = homePartners.filter((partner) => !TOP_LABELS.includes(partner.label));
// Segundos por logo: as duas linhas andam na mesma velocidade, mesmo com quantidades diferentes.
const SECONDS_PER_LOGO = 4.5;

function PartnerLogo({ partner, hidden }: { partner: Partner; hidden: boolean }) {
  const frame = getPartnerLogoLayout(partner);
  const style = {
    "--logo-width": `${frame.width}px`,
    "--logo-height": `${frame.height}px`,
    "--logo-image-width": `${frame.imageWidth}px`,
    "--logo-image-height": `${frame.imageHeight}px`,
    "--logo-left": `${frame.left}px`,
    "--logo-top": `${frame.top}px`,
    ...(partner.variant === "notredame"
      ? { maskImage: `url(${partner.src})`, WebkitMaskImage: `url(${partner.src})` }
      : {}),
  } as CSSProperties;
  return (
    <li className="lp-marquee-item">
      <span
        className={`logo-crop${partner.variant ? ` logo-${partner.variant}` : ""}`}
        style={style}
      >
        <Image
          src={partner.src}
          alt={hidden ? "" : partner.label}
          width={partner.size[0]}
          height={partner.size[1]}
          loading="lazy"
          draggable={false}
        />
      </span>
    </li>
  );
}

function MarqueeRow({ partners, reverse }: { partners: readonly Partner[]; reverse?: boolean }) {
  // Repetir a linha garante que ela cubra telas largas antes de o laço recomeçar.
  const loop = [...partners, ...partners];
  const style = { "--marquee-duration": `${loop.length * SECONDS_PER_LOGO}s` } as CSSProperties;
  return (
    <div className={`lp-marquee-row${reverse ? " is-reverse" : ""}`} style={style}>
      <div className="lp-marquee-track">
        <ul className="lp-marquee-group">
          {loop.map((partner, index) => (
            <PartnerLogo key={`${partner.label}-${index}`} partner={partner} hidden={index >= partners.length} />
          ))}
        </ul>
        <ul className="lp-marquee-group" aria-hidden="true">
          {loop.map((partner, index) => (
            <PartnerLogo key={`${partner.label}-${index}`} partner={partner} hidden />
          ))}
        </ul>
      </div>
    </div>
  );
}

/** Operadoras em duas faixas que correm em sentidos opostos; o visitante pode pausar. */
export default function LandingPartnerRows() {
  const [paused, setPaused] = useState(false);
  const id = useId();
  return (
    <section className="lp-partners" aria-label="Operadoras comparadas">
      <div className="lp-wrap">
        <Text className="lp-muted">Comparo opções das principais operadoras do Rio</Text>
      </div>
      <div id={id} className={`lp-marquee${paused ? " is-paused" : ""}`}>
        <MarqueeRow partners={topRow} />
        <MarqueeRow partners={bottomRow} reverse />
      </div>
      <div className="lp-marquee-controls">
        <IconButton
          variant="ghost"
          size="sm"
          className="lp-marquee-toggle"
          aria-label={paused ? "Retomar movimento das operadoras" : "Pausar movimento das operadoras"}
          aria-controls={id}
          aria-pressed={paused}
          onClick={() => setPaused((current) => !current)}
        >
          {paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
        </IconButton>
      </div>
    </section>
  );
}
