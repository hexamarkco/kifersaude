import { useId, useState, type CSSProperties } from "react";
import { Pause, Play } from "lucide-react";
import { IconButton, Image, Text } from "../../../../design-system";
import { getPartnerLogoLayout, homePartners } from "../../domain/homePartners";

type Partner = (typeof homePartners)[number];

// A faixa de baixo começa em outra operadora para as duas linhas não ficarem alinhadas.
const topRow = homePartners;
const bottomRow = [...homePartners.slice(5), ...homePartners.slice(0, 5)];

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
  return (
    <div className={`lp-marquee-row${reverse ? " is-reverse" : ""}`}>
      <div className="lp-marquee-track">
        <ul className="lp-marquee-group">
          {partners.map((partner) => (
            <PartnerLogo key={partner.label} partner={partner} hidden={false} />
          ))}
        </ul>
        <ul className="lp-marquee-group" aria-hidden="true">
          {partners.map((partner) => (
            <PartnerLogo key={partner.label} partner={partner} hidden />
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
