import assert from "node:assert/strict";
import { test } from "vitest";
import { getPartnerLogoLayout, homePartners, PARTNER_LOGO_BOX } from "../homePartners";

test("logos das operadoras ficam com peso visual parecido e dentro da caixa", () => {
  for (const partner of homePartners) {
    const { width, height } = getPartnerLogoLayout(partner);
    const tolerance = 1.3; // ajuste óptico de cada marca
    assert.ok(width <= PARTNER_LOGO_BOX.maxWidth * tolerance, `${partner.label} largura ${width}`);
    assert.ok(height <= PARTNER_LOGO_BOX.maxHeight * tolerance, `${partner.label} altura ${height}`);
    const area = width * height;
    assert.ok(area <= PARTNER_LOGO_BOX.area * tolerance ** 2, `${partner.label} área ${area}`);
    assert.ok(area >= PARTNER_LOGO_BOX.area * 0.5, `${partner.label} área pequena demais ${area}`);
  }
});
