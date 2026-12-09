import { MessageCircle } from "lucide-react";
import {
  Alert,
  Button,
  Field,
  Heading,
  Image,
  Input,
  LinkButton,
  Radio,
  RadioGroup,
  Select,
  Text,
  TextLink,
} from "../../../../design-system";
import { formatPhoneInput } from "../../../../lib/inputFormatters";
import { buildHomeWhatsAppUrl, type ContractKind } from "../../domain/homeContent";
import { landingContractOptions, landingPhotos } from "../../domain/landingContent";
import { trackPublicConversion } from "../../domain/publicAnalytics";
import {
  LANDING_LARGE_GROUP,
  LANDING_MAX_FORM_LIVES,
  type useLandingQuote,
} from "../../hooks/useLandingQuote";
import HomeCityAutocomplete from "../home/HomeCityAutocomplete";

type LandingQuote = ReturnType<typeof useLandingQuote>;

const livesOptions = [
  { value: "1", label: "Só eu" },
  ...Array.from({ length: LANDING_MAX_FORM_LIVES - 1 }, (_, index) => ({
    value: String(index + 2),
    label: `${index + 2} pessoas`,
  })),
  { value: LANDING_LARGE_GROUP, label: `Mais de ${LANDING_MAX_FORM_LIVES} pessoas` },
];

const trackWhatsApp = (placement: string) =>
  trackPublicConversion("public_whatsapp_click", { page: "lp", placement });

export default function LandingQuoteForm({ quote }: { quote: LandingQuote }) {
  const { values, step, lives, largeGroup, error, submitting, sentMessageUrl } = quote;
  const fieldError = (field: string) => (error?.field === field ? error.message : undefined);

  if (sentMessageUrl) {
    return (
      <div className="lp-form lp-form-sent" role="status">
        <Image
          className="lp-form-sent-photo"
          src={landingPhotos.hero}
          alt="Luíza Kifer"
          width={1122}
          height={1402}
        />
        <Heading family="display" level={2} size="md">
          Recebi seus dados!
        </Heading>
        <Text>
          Vou te chamar no WhatsApp para entender o que é importante na
          cobertura. Se quiser adiantar, me mande uma mensagem agora com o
          resumo do seu pedido.
        </Text>
        <LinkButton
          href={sentMessageUrl}
          target="_blank"
          rel="noopener noreferrer"
          size="lg"
          className="lp-button"
          onClick={() => trackWhatsApp("confirmacao")}
        >
          <MessageCircle aria-hidden="true" />
          Abrir conversa com a Luíza
        </LinkButton>
        <Button variant="ghost" onClick={quote.restart}>
          Fazer outro pedido de cotação
        </Button>
      </div>
    );
  }

  return (
    <form
      className="lp-form"
      onSubmit={quote.onSubmit}
      aria-labelledby="lp-form-title"
      aria-busy={submitting}
      noValidate
    >
      <div>
        <Heading family="display" level={2} size="md" id="lp-form-title">
          Sua cotação em 2 passos
        </Heading>
        <Text className="lp-muted">Passo {step} de 2 · menos de 1 minuto</Text>
      </div>
      <div className="lp-progress" aria-hidden="true">
        <span data-step={step} />
      </div>

      {step === 1 ? (
        <fieldset key="passo-1" className="lp-fields" disabled={submitting}>
          <legend className="sr-only">Quem vai usar o plano</legend>
          <fieldset className="lp-kind-fieldset">
            <legend className="lp-label">O plano é para quem?</legend>
            <RadioGroup
              className="lp-kinds"
              name="lp-contract-type"
              aria-label="O plano é para quem?"
              value={values.contractType}
              onValueChange={(value) => quote.update("contractType", value as ContractKind)}
              orientation="horizontal"
            >
              {landingContractOptions.map(({ kind, label, description }) => (
                <Radio
                  key={kind}
                  value={kind}
                  label={
                    <span className="lp-kind">
                      <strong>{label}</strong>
                      <span>{description}</span>
                    </span>
                  }
                />
              ))}
            </RadioGroup>
          </fieldset>
          <Field label="Quantas pessoas vão participar?" required>
            <Select
              id="lp-lives"
              size="lg"
              value={values.lives}
              onChange={(event) => quote.update("lives", event.target.value)}
              options={livesOptions}
            />
          </Field>
          {largeGroup ? (
            <Alert tone="info" className="lp-large-group">
              Para grupos maiores, a Luíza monta a cotação com a lista de
              idades pelo WhatsApp.{" "}
              <TextLink
                href={buildHomeWhatsAppUrl(
                  "Olá, Luíza! Quero uma cotação de plano de saúde para mais de 10 pessoas.",
                )}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => trackWhatsApp("grupo-grande")}
              >
                Enviar a lista no WhatsApp
              </TextLink>
            </Alert>
          ) : (
            <>
              <Field
                label={lives === 1 ? "Sua idade" : "Idade de cada pessoa"}
                hint={lives === 1 ? undefined : "Separe por vírgula. Ex.: 34, 32 e 5"}
                error={fieldError("lp-ages")}
                required
              >
                <Input
                  id="lp-ages"
                  size="lg"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder={lives === 1 ? "Ex.: 34" : "Ex.: 34, 32 e 5"}
                  value={values.ages}
                  onChange={(event) => quote.update("ages", event.target.value)}
                />
              </Field>
              <Button type="submit" size="lg" fullWidth className="lp-button">
                Continuar
              </Button>
            </>
          )}
        </fieldset>
      ) : (
        <fieldset key="passo-2" className="lp-fields" disabled={submitting}>
          <legend className="sr-only">Seus dados de contato</legend>
          <Field label="Seu nome" error={fieldError("lp-name")} required>
            <Input
              id="lp-name"
              size="lg"
              autoComplete="name"
              placeholder="Como posso te chamar"
              value={values.name}
              onChange={(event) => quote.update("name", event.target.value)}
            />
          </Field>
          <Field label="WhatsApp" error={fieldError("lp-phone")} required>
            <Input
              id="lp-phone"
              size="lg"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              placeholder="(21) 9 0000-0000"
              value={values.phone}
              onChange={(event) => quote.update("phone", formatPhoneInput(event.target.value))}
            />
          </Field>
          <Field label="Cidade" error={fieldError("lp-city")} required>
            <HomeCityAutocomplete
              id="lp-city"
              value={values.city}
              onChange={(city) => quote.update("city", city)}
              disabled={submitting}
            />
          </Field>
          <div className="lp-honeypot" aria-hidden="true">
            <Input name="website" tabIndex={-1} autoComplete="off" defaultValue="" />
          </div>
          <Button type="submit" size="lg" fullWidth loading={submitting} className="lp-button">
            Receber minha cotação
          </Button>
          <Button type="button" variant="ghost" fullWidth onClick={quote.backToProfile}>
            Voltar
          </Button>
        </fieldset>
      )}

      {error?.field === "lp-form" && <Alert tone="danger">{error.message}</Alert>}
      <Text size="xs" className="lp-muted">
        Seus dados são usados só para preparar a cotação.{" "}
        <TextLink href="/politica-de-privacidade">Política de privacidade</TextLink>.
      </Text>
    </form>
  );
}
