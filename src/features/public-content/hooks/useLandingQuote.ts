import { useRef, useState, type FormEvent } from "react";
import { submitPublicLead } from "../data/publicLeadApi";
import { buildHomeWhatsAppUrl, type ContractKind } from "../domain/homeContent";
import { trackPublicConversion } from "../domain/publicAnalytics";
import {
  buildAgeSummary,
  buildQuoteWhatsAppMessage,
  describeQuoteAges,
  normalizeQuoteCity,
  normalizeQuoteName,
  normalizeQuotePhone,
  parseQuoteAges,
} from "../domain/publicQuote";

export const LANDING_MAX_FORM_LIVES = 10;
export const LANDING_LARGE_GROUP = "mais";

type LandingQuoteValues = {
  contractType: ContractKind;
  lives: string;
  ages: string;
  name: string;
  phone: string;
  city: string;
};

type LandingQuoteError = { field: string; message: string } | null;

const initialValues: LandingQuoteValues = {
  contractType: "PF",
  lives: "1",
  ages: "",
  name: "",
  phone: "",
  city: "",
};

const ANALYTICS_PAGE = "lp";

/** Controlador do formulário em dois passos da /lp; usa o mesmo contrato da home. */
export function useLandingQuote() {
  const [values, setValues] = useState(initialValues);
  const [step, setStep] = useState<1 | 2>(1);
  const [error, setError] = useState<LandingQuoteError>(null);
  const [submitting, setSubmitting] = useState(false);
  const [sentMessageUrl, setSentMessageUrl] = useState<string | null>(null);
  const submittingRef = useRef(false);

  const largeGroup = values.lives === LANDING_LARGE_GROUP;
  const lives = Number.parseInt(values.lives, 10) || 0;

  const update = <K extends keyof LandingQuoteValues>(
    key: K,
    value: LandingQuoteValues[K],
  ) => {
    setValues((current) => ({ ...current, [key]: value }));
    setError(null);
  };

  const validateProfile = (): number[] | null => {
    const ages = parseQuoteAges(values.ages);
    const fail = (message: string) => {
      setError({ field: "lp-ages", message });
      return null;
    };
    if (ages === null) return fail("Confira as idades: use números de 0 a 120.");
    if (ages.length === 0)
      return fail(
        lives === 1
          ? "Informe a idade de quem vai usar o plano."
          : `Informe a idade de cada uma das ${lives} pessoas.`,
      );
    if (ages.length !== lives)
      return fail(
        `Você escolheu ${lives} ${lives === 1 ? "pessoa" : "pessoas"} e informou ${ages.length} ${ages.length === 1 ? "idade" : "idades"}. Informe uma idade para cada pessoa.`,
      );
    return ages;
  };

  const continueToContact = () => {
    if (largeGroup || !validateProfile()) return;
    trackPublicConversion("public_quote_started", {
      page: ANALYTICS_PAGE,
      contract_type: values.contractType,
      lives,
    });
    setStep(2);
  };

  const backToProfile = () => {
    setError(null);
    setStep(1);
  };

  const onSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (step === 1) {
      continueToContact();
      return;
    }
    if (submittingRef.current) return;
    const ages = validateProfile();
    if (!ages) {
      setStep(1);
      return;
    }
    const name = normalizeQuoteName(values.name);
    const phone = normalizeQuotePhone(values.phone);
    const city = normalizeQuoteCity(values.city);
    if (name.length < 3)
      return setError({ field: "lp-name", message: "Informe seu nome para a Luíza saber com quem vai falar." });
    if (phone.length < 10)
      return setError({ field: "lp-phone", message: "Informe um WhatsApp com DDD, por exemplo (21) 99999-9999." });
    if (city.length < 2)
      return setError({ field: "lp-city", message: "Informe sua cidade para buscarmos a rede perto de você." });

    const website = new FormData(event.currentTarget).get("website");
    submittingRef.current = true;
    setSubmitting(true);
    setError(null);
    try {
      await submitPublicLead({
        name,
        phone,
        city,
        contractType: values.contractType,
        totalLives: ages.length,
        ageSummary: buildAgeSummary(ages),
        website: typeof website === "string" ? website : "",
      });
      const url = buildHomeWhatsAppUrl(
        buildQuoteWhatsAppMessage({
          name,
          city,
          contractType: values.contractType,
          agesText: describeQuoteAges(ages),
        }),
      );
      trackPublicConversion("public_quote_submitted", {
        page: ANALYTICS_PAGE,
        contract_type: values.contractType,
        lives: ages.length,
      });
      setSentMessageUrl(url);
      setValues(initialValues);
      setStep(1);
    } catch {
      setError({
        field: "lp-form",
        message:
          "Não conseguimos enviar seus dados agora. Tente de novo em instantes ou chame a Luíza no WhatsApp.",
      });
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return {
    values,
    step,
    lives,
    largeGroup,
    error,
    submitting,
    sentMessageUrl,
    update,
    backToProfile,
    restart: () => setSentMessageUrl(null),
    onSubmit,
  };
}
