import { confirmed, FIELDS, hasDeclaredThirdPartyCompany, type Field, type Interpretation, type V2State } from './state.ts';
import { capitalState } from './location.ts';
import { hasUnaccompaniedChildUnder12, needsAdultParticipant } from './adult-participation.ts';

export type Decision = { action: 'ask' | 'clarify' | 'answer' | 'handoff' | 'complete'; field: Field | null;
  reason: string; missing: Field[]; handoffCode: 'QUALIFICACAO_COMPLETA' | 'PRECISA_HUMANO' | 'RECUSOU_COTACAO' | null };

export function handoffCodeForDecision(action: Decision['action'], reason: string): Decision['handoffCode'] {
  if (action === 'complete') return 'QUALIFICACAO_COMPLETA';
  if (action !== 'handoff') return null;
  return reason === 'customer_declined_quotation' || reason === 'adult_participation_declined' ? 'RECUSOU_COTACAO' : 'PRECISA_HUMANO';
}

/**
 * A named hospital, maternity hospital, clinic or lab is already a concrete
 * network target. In that case, the customer's residence city is still needed
 * for quotations, but a capital-city neighborhood is not a prerequisite.
 * Only confirmed client goals/preferences qualify; generic "hospitals nearby" do not.
 */
export function hasNamedCareFacility(state: V2State): boolean {
  const descriptions = [...(confirmed(state, 'preferences') ?? []), confirmed(state, 'goal') ?? ''];
  return descriptions.some((preference) => {
    const namedFacility = /(?:^|\s)(?:[Hh]ospital|[Mm]aternidade|[Ll]aborat[oó]rio|[Cc]l[ií]nica)\s+(?!(?:perto|pr[oó]xim[oa]|bom|boa|qualquer|credenciad[oa]|barat[oa])\b)[A-ZÀ-Ý][\p{L}-]{2,}/u;
    const namedPreference = /(?:^|\s)(?:[Ii]ncluir|[Ii]nclua|[Tt]er|[Tt]enha|[Aa]tenda|[Aa]tendimento\s+(?:no|na)|[Cc]ubra|[Rr]ede\s+(?:do|da))\s+(?:(?:o|a|no|na|do|da|um|uma)\s+)?[A-ZÀ-Ý][\p{L}-]{2,}\s+[A-ZÀ-Ý][\p{L}-]{2,}/u;
    return namedFacility.test(preference) || namedPreference.test(preference);
  });
}

export function requirements(state: V2State): Field[] {
  const required: Field[] = ['beneficiaryCount', 'beneficiaries', 'city'];
  const company = state.facts.companyPresence;
  const companyUnavailable = company && ['unknown', 'declined'].includes(company.status)
    && (state.asked.companyPresence ?? 0) > 0 && company.evidence.some((item) => item.source === 'conversation' && item.quote.trim());
  if (!companyUnavailable) required.push('companyPresence');
  if (capitalState(confirmed(state, 'city') ?? '') && !hasNamedCareFacility(state)) required.push('neighborhood');
  const lives = confirmed(state, 'beneficiaries');
  if (!lives?.length || lives.some((life) => life.age === null) || lives.length !== confirmed(state, 'beneficiaryCount')) {
    // A confirmed list with missing ages is still incomplete.
    required.push('beneficiaries');
  }
  const missing = [...new Set(required)].filter((field) => confirmed(state, field) === null
    || (field === 'city' && state.facts.state?.status === 'conflict')
    || (field === 'beneficiaries' && (!lives?.length || lives.some((life) => life.age === null)
      || lives.length !== confirmed(state, 'beneficiaryCount'))));
  if (hasUnaccompaniedChildUnder12(state) && confirmed(state, 'city') && !confirmed(state, 'state') && state.facts.state?.status !== 'conflict'
    && (state.asked.state ?? 0) === 0) missing.push('state');
  if (needsAdultParticipant(state)) missing.push('adultParticipation');
  return missing;
}

/** Useful commercial context is offered once and never becomes a completion prerequisite. */
function optionalQuestions(state: V2State): Field[] {
  const fields: Field[] = ['hasCurrentPlan'];
  // Ask the amount early when savings are the declared purpose, never as a gate.
  if (confirmed(state, 'hasCurrentPlan') === 'yes' && confirmed(state, 'intent') === 'reduce_cost') fields.push('currentMonthlyPremium');
  if (confirmed(state, 'cancelledPreviousPlan') === 'yes') fields.push('previousOperator', 'cancellationReason');
  fields.push('goal');
  if (confirmed(state, 'hasCurrentPlan') === 'yes') fields.push('currentOperator');
  if (confirmed(state, 'companyPresence') === 'yes') {
    if (hasDeclaredThirdPartyCompany(state)) {
      fields.push('companyHolderParticipates');
      if (confirmed(state, 'companyHolderParticipates') === 'no') fields.push('companyLink');
    }
    fields.push('companyNumber');
  }
  if (confirmed(state, 'hasCurrentPlan') === 'yes') fields.push('currentPlanName', 'currentMonthlyPremium');
  return [...new Set(fields)].filter((field) => {
    // A dental-only answer is not an answer about medical coverage. Offer one
    // distinct clarification, then respect silence/refusal as with other optional fields.
    if (field === 'hasCurrentPlan' && confirmed(state, 'hasDentalPlan') === 'yes'
      && confirmed(state, 'hasCurrentPlan') === null && state.facts.hasCurrentPlan?.status !== 'declined'
      && (state.asked.hasCurrentPlan ?? 0) < 2) return true;
    if (field === 'currentMonthlyPremium') return confirmed(state, field) === null
      && state.facts[field]?.status !== 'declined' && (state.asked[field] ?? 0) === 0;
    return !state.facts[field] && (state.asked[field] ?? 0) === 0;
  });
}

export function decide(state: V2State, interpretation: Interpretation, options: { customerAlreadyAssisted?: boolean; customerNeedResolved?: boolean; previousQuestionOverlapped?: boolean; customerRequestedExit?: boolean; companyIdentityQuestion?: boolean } = {}): Decision {
  const missing = requirements(state);
  const make = (action: Decision['action'], reason: string, field: Field | null = null): Decision => ({
    action, field: action === 'ask' || action === 'clarify' ? field : null, reason, missing,
    handoffCode: handoffCodeForDecision(action, reason),
  });
  if (options.customerRequestedExit) return make('handoff', 'customer_requested_exit');
  // A courteous "I'm already talking to someone" ends the bot's questioning,
  // but must not mark the lead as Perdido or invent a quotation refusal.
  if (options.customerAlreadyAssisted) return make('handoff', 'customer_already_assisted');
  // A resolved need ends the automated conversation, but is not proof of a lost sale.
  if (options.customerNeedResolved) return make('handoff', 'customer_need_resolved');
  if (interpretation.humanRequested) return make('handoff', 'customer_requested_human');
  if (missing.includes('adultParticipation') && state.lastQuestion === 'adultParticipation'
    && (state.asked.adultParticipation ?? 0) > 0 && confirmed(state, 'adultParticipation') === 'no') {
    return make('handoff', 'adult_participation_declined');
  }
  if (interpretation.quoteDeclined) {
    // Only unambiguous refusal evidence may mark a commercial loss. Ambiguity goes to a person.
    const explicit = interpretation.signals.some(({ quote }) => /\b(?:nao quero (?:a |uma )?cotacao|nao tenho interesse (?:na cotacao|em contratar)|desisti (?:da cotacao|de contratar))\b/.test(
      quote.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()));
    const optionalFieldRefusal = interpretation.observations.some((item) => ['declined', 'unknown'].includes(item.status)
      && ['companyPresence', 'hasCurrentPlan', 'goal', 'currentOperator', 'previousOperator', 'cancellationReason', 'companyNumber', 'companyHolderParticipates', 'companyLink', 'currentPlanName', 'currentMonthlyPremium'].includes(item.field));
    const answeredQualification = interpretation.observations.some((item) => item.status === 'confirmed' && ['beneficiaries', 'beneficiaryCount', 'companyPresence', 'companyHolder', 'companyHolderParticipates', 'companyLink', 'hasCurrentPlan'].includes(item.field));
    if (explicit || (!optionalFieldRefusal && !answeredQualification && !missing.includes('adultParticipation'))) {
      return make('handoff', explicit ? 'customer_declined_quotation' : 'refusal_needs_review');
    }
  }
  if (options.companyIdentityQuestion) return make('answer', 'company_identity');
  if (interpretation.irritated) return make('handoff', 'conversation_friction');
  if (missing.includes('adultParticipation')) {
    const attempts = state.asked.adultParticipation ?? 0;
    if (options.previousQuestionOverlapped && state.lastQuestion === 'adultParticipation') return make('answer', 'acknowledge_overlapping_message');
    if (attempts >= 2) return make('handoff', 'question_attempts_exhausted');
    return make(attempts ? 'clarify' : 'ask', attempts ? 'previous_question_unresolved' : 'adult_required_to_continue', 'adultParticipation');
  }
  const productQuestion = interpretation.question !== null && interpretation.question.topic !== 'general';
  if (missing.includes('state')) return make('ask', 'required_information', 'state');
  const remaining = missing.filter((field) => (state.asked[field] ?? 0) < 2);
  if (state.facts.state?.status === 'conflict' && remaining.includes('city')) return make('clarify', 'conflicting_evidence', 'city');
  const conflict = remaining.find((field) => state.facts[field]?.status === 'conflict');
  if (conflict) return make('clarify', 'conflicting_evidence', conflict);
  const unavailable = remaining.find((field) => ['unknown', 'declined'].includes(state.facts[field]?.status ?? ''));
  if (unavailable) return make('clarify', 'essential_information_needed', unavailable);
  if (interpretation.question && !productQuestion) return make('answer', 'general_guidance');
  if (remaining.length > 0) {
    // A late webhook must not make the bot repeat a question sent after
    // the customer wrote that message. The next real reply can answer it.
    if (options.previousQuestionOverlapped && state.lastQuestion && missing.includes(state.lastQuestion)) {
      return make('answer', 'acknowledge_overlapping_message');
    }
    // Semantics chooses priority inside backend-calculated needs, never adds arbitrary questions.
    const unasked = remaining.filter((field) => (state.asked[field] ?? 0) === 0);
    const candidates = unasked.length ? unasked : remaining;
    const adultQualification = confirmed(state, 'adultParticipation') === 'yes'
      ? (['beneficiaries', 'city', 'neighborhood', 'companyPresence'] as const).find((field) => remaining.includes(field)) : undefined;
    const field = adultQualification ?? (candidates.includes('neighborhood') ? 'neighborhood'
      : interpretation.suggestedField && candidates.includes(interpretation.suggestedField) ? interpretation.suggestedField : candidates[0]);
    if ((state.asked[field] ?? 0) >= 2) return make('handoff', 'question_attempts_exhausted', field);
    if ((state.asked[field] ?? 0) > 0) return make('clarify', 'previous_question_unresolved', field);
    return make('ask', 'required_information', field);
  }
  // Offer remaining useful context even when a required field cannot be obtained.
  const optional = optionalQuestions(state).filter((field) => field !== 'companyNumber' || confirmed(state, 'targetModality') !== 'pf');
  if (optional.includes('hasCurrentPlan') && confirmed(state, 'hasDentalPlan') === 'yes' && confirmed(state, 'hasCurrentPlan') === null) {
    return make('ask', 'optional_information', 'hasCurrentPlan');
  }
  if (optional.includes('currentMonthlyPremium') && confirmed(state, 'intent') === 'reduce_cost') {
    return make('ask', 'optional_information', 'currentMonthlyPremium');
  }
  if (optional.length) {
    const cancellationFollowup = optional.find((field) => field === 'previousOperator' || field === 'cancellationReason');
    return make('ask', 'optional_information', cancellationFollowup ?? (interpretation.suggestedField && optional.includes(interpretation.suggestedField)
      ? interpretation.suggestedField : optional[0]));
  }
  if (missing.length) {
    if (state.facts.state?.status === 'conflict' || missing.some((field) => state.facts[field]?.status === 'conflict')) return make('handoff', 'unresolved_conflict');
    if (missing.some((field) => ['unknown', 'declined'].includes(state.facts[field]?.status ?? ''))) return make('handoff', 'essential_information_unavailable');
    return make('handoff', 'question_attempts_exhausted');
  }
  return make('complete', 'initial_qualification_validated');
}

export function assertDecision(state: V2State, decision: Decision): void {
  if (decision.handoffCode === 'QUALIFICACAO_COMPLETA'
    && (decision.action !== 'complete' || requirements(state).length)) throw new Error('Conclusão bloqueada por pendências reais.');
  if (decision.reason === 'adult_participation_declined' && (decision.handoffCode !== 'RECUSOU_COTACAO'
    || !needsAdultParticipant(state) || state.lastQuestion !== 'adultParticipation' || !(state.asked.adultParticipation ?? 0)
    || confirmed(state, 'adultParticipation') !== 'no')) throw new Error('Encerramento sem recusa de participação confirmada.');
  if (['companyHolderParticipates', 'companyLink'].includes(decision.field ?? '') && !hasDeclaredThirdPartyCompany(state)) throw new Error('CNPJ de terceiro sem declaração do cliente.');
  if ((decision.action === 'ask' || decision.action === 'clarify') && (!decision.field
    || (decision.action === 'ask' && !requirements(state).includes(decision.field)
      && !(decision.reason === 'optional_information' && optionalQuestions(state).includes(decision.field))))) throw new Error('Pergunta sem pendência válida.');
}

export const internalBriefing = (state: V2State, decision: Decision) => ({
  intent: confirmed(state, 'intent'), confirmed: Object.fromEntries(FIELDS.filter((field) => confirmed(state, field) !== null)
    .map((field) => [field, confirmed(state, field)])), pending: requirements(state),
  conflicts: requirements(state).filter((field) => state.facts[field]?.status === 'conflict'),
  optionalConflicts: FIELDS.filter((field) => state.facts[field]?.status === 'conflict' && !requirements(state).includes(field)),
  review: [] as string[], reason: decision.reason, handoffCode: decision.handoffCode,
});

/** Telemetry deliberately contains field names, never quotes, ages, names or locations. */
export const decisionTrace = (state: V2State, decision: Decision, configVersion: number) => ({
  engine: 'v2', policyVersion: state.policyVersion, configVersion, intent: confirmed(state, 'intent'),
  usedFields: FIELDS.filter((field) => confirmed(state, field) !== null), missing: decision.missing,
  action: decision.action, field: decision.field, reason: decision.reason, handoffCode: decision.handoffCode,
  historyPartial: state.historyPartial,
});
