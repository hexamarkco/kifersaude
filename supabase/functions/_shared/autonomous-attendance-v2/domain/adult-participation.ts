import { confirmed, validValue, type Beneficiary, type Interpretation, type Observation, type V2Message, type V2State } from './state.ts';

export function hasUnaccompaniedChildUnder12(state: V2State): boolean {
  const lives = confirmed(state, 'beneficiaries');
  return !!lives && lives.length === confirmed(state, 'beneficiaryCount')
    && lives.every(({ age }) => age !== null && age < 18)
    && lives.some(({ age }) => age !== null && age < 12);
}

/** The only commercial rule applied automatically is the confirmed RJ rule. */
export function needsAdultParticipant(state: V2State): boolean {
  return confirmed(state, 'state') === 'RJ' && hasUnaccompaniedChildUnder12(state);
}

const normalize = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().trim().replace(/[.!]+$/, '').trim();

function directParticipationAnswer(text: string): 'yes' | 'no' | null {
  const answer = normalize(text);
  if (/^(?:sim|quero|pode (?:me incluir|incluir (?:eu|me))|(?:eu )?(?:tambem )?(?:entro|vou entrar|quero entrar)(?: (?:junto|com (?:ele|ela|eles|elas)))?)(?:[,. ]+(?:tenho )?\d{2,3}(?: anos)?)?$/.test(answer)) return 'yes';
  const refused = /^(?:nao(?:[,. ]+(?:eu )?(?:nao )?)?(?:quero(?: entrar| participar| incluir (?:um )?adulto)?|vou(?: entrar)?|entro)?|prefiro nao(?: entrar)?)(?: junto| com (?:ele|ela|eles|elas))?(?:[,. ]+obrigad[oa])?$/.test(answer);
  const childOnly = /^(?:nao[,. ]+)?(?:so|apenas|somente) (?:(?:para|pra|pro|pra o|pra a) )?(?:meu filho|minha filha|ele|ela|a crianca)(?:[,. ]+obrigad[oa])?$/.test(answer);
  const nobody = /^(?:nao[, .]+)?(?:nao (?:quero|vou) (?:incluir|colocar) (?:mais )?ninguem|ninguem (?:vai entrar|entra|vai participar)|nao (?:vai entrar|entra) ninguem|ninguem|sem adulto)(?:[,. ]+obrigad[oa])?$/.test(answer);
  if (refused || childOnly || nobody) return 'no';
  return null;
}

/** Apply the customer's answer only after the adult invitation was actually sent. */
export function resolveAdultParticipation(
  interpretation: Interpretation, previous: V2State, fresh: readonly V2Message[], lastAi?: V2Message,
): Interpretation {
  const observations = interpretation.observations.filter((item) => item.field !== 'adultParticipation');
  if (!needsAdultParticipant(previous) || previous.lastQuestion !== 'adultParticipation'
    || !(previous.asked.adultParticipation ?? 0) || !lastAi?.content.includes('?')) {
    return { ...interpretation, observations };
  }

  let response: { message: V2Message; choice: 'yes' | 'no' } | undefined;
  for (const message of fresh) {
    if (Date.parse(message.messageAt) < Date.parse(lastAi.messageAt)) continue;
    const direct = directParticipationAnswer(message.content);
    const semantic = interpretation.observations.find((item) => item.field === 'adultParticipation'
      && item.messageId === message.id && item.status === 'confirmed');
    // An irreversible loss needs an explicit contextual refusal, not a general model inference.
    const choice = direct ?? (semantic?.value === 'yes' ? 'yes' : null);
    if (choice) response = { message, choice };
  }
  if (!response) return { ...interpretation, observations };

  const { message, choice } = response;
  const evidence = { messageId: message.id, quote: message.content.trim(), status: 'confirmed' as const, correction: true };
  const participation: Observation = { ...evidence, field: 'adultParticipation', value: choice };
  if (choice === 'no') return { ...interpretation, observations: [...observations, participation] };

  const children = confirmed(previous, 'beneficiaries') ?? [];
  const adultObservation = observations.findLast((item) => item.field === 'beneficiaries'
    && item.status === 'confirmed' && validValue('beneficiaries', item.value));
  const adults = ((adultObservation?.value ?? []) as Beneficiary[]).filter((life) =>
    !children.some((child) => child.id === life.id) && life.age !== null && life.age >= 18);
  const acceptsPersonally = directParticipationAnswer(message.content) === 'yes';
  const volunteeredAge = acceptsPersonally
    ? fresh.slice(fresh.indexOf(message) + 1).find((row) => /^tenho \d{2,3}(?: anos)?$/.test(normalize(row.content))) : undefined;
  const ageEvidence = volunteeredAge ?? message;
  const statedAge = acceptsPersonally ? normalize(ageEvidence.content).match(/(?:\btenho |[, ]+)(\d{2,3})(?: anos)?$/)?.[1] : undefined;
  const age = statedAge && Number(statedAge) >= 18 && Number(statedAge) <= 120 ? Number(statedAge) : null;
  const additions = adults.length ? adults : [{ id: `adult:${message.id}`, label: 'Adulto titular', age }];

  return { ...interpretation, observations: [
    ...observations.filter((item) => item.field !== 'beneficiaries' && item.field !== 'beneficiaryCount'),
    participation,
    { ...evidence, field: 'beneficiaryCount', value: children.length + additions.length },
    { ...(adults.length && adultObservation ? adultObservation : evidence),
      ...(adults.length === 0 && age !== null ? { messageId: ageEvidence.id, quote: ageEvidence.content.trim() } : {}),
      field: 'beneficiaries', value: additions, correction: true, removedBeneficiaryIds: undefined },
  ] };
}

/** A bare age after this specific follow-up belongs to the newly included adult. */
export function resolveInvitedAdultAge(
  interpretation: Interpretation, previous: V2State, fresh: readonly V2Message[], lastAi?: V2Message,
): Interpretation {
  if (confirmed(previous, 'adultParticipation') !== 'yes' || previous.lastQuestion !== 'beneficiaries'
    || !lastAi || !/\b(?:idade|quantos anos)\b/i.test(lastAi.content)) return interpretation;
  const pending = confirmed(previous, 'beneficiaries')?.filter(({ age }) => age === null);
  if (pending?.length !== 1 || !pending[0].id.startsWith('adult:')) return interpretation;
  for (const message of fresh) {
    if (Date.parse(message.messageAt) < Date.parse(lastAi.messageAt)) continue;
    const match = /^(?:tenho )?(\d{2,3})(?: anos)?$/.exec(normalize(message.content));
    const age = Number(match?.[1]);
    if (!match || age < 0 || age > 120) continue;
    return { ...interpretation, observations: [
      ...interpretation.observations.filter((item) => item.messageId !== message.id
        || (item.field !== 'beneficiaries' && item.field !== 'beneficiaryCount')),
      { field: 'beneficiaries', value: [{ ...pending[0], age }], status: 'confirmed', correction: false,
        messageId: message.id, quote: message.content.trim() },
    ] };
  }
  return interpretation;
}
