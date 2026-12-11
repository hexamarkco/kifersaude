import type { CSSProperties } from "react";
import { Image } from "../../../../design-system";
import { getPartnerLogoLayout, PARTNER_LOGO_BOX, type Partner, type PartnerLogoBox } from "../../domain/homePartners";

/** Logo recortada e normalizada: todas as operadoras com o mesmo peso visual. */
export default function PartnerLogo({
  partner,
  alt,
  box = PARTNER_LOGO_BOX,
}: {
  partner: Partner;
  alt: string;
  box?: PartnerLogoBox;
}) {
  const frame = getPartnerLogoLayout(partner, box);
  const style = {
    "--logo-width": `${frame.width}px`,
    "--logo-height": `${frame.height}px`,
    "--logo-image-width": `${frame.imageWidth}px`,
    "--logo-image-height": `${frame.imageHeight}px`,
    "--logo-left": `${frame.left}px`,
    "--logo-top": `${frame.top}px`,
  } as CSSProperties;
  return (
    <span className={`logo-crop${partner.variant ? ` logo-${partner.variant}` : ""}`} style={style}>
      <Image
        src={partner.src}
        alt={alt}
        width={partner.size[0]}
        height={partner.size[1]}
        loading="lazy"
        draggable={false}
      />
    </span>
  );
}
