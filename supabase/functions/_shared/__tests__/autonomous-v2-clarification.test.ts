import { expect, test } from 'vitest';
import { decide, requirements } from '../autonomous-attendance-v2/domain/decision.ts';
import { confirmed, initialState, mergeInterpretation, type Interpretation } from '../autonomous-attendance-v2/domain/state.ts';
import { resumePreparedTurn, runV2Turn, stateAfterSend, validateWrittenReply } from '../autonomous-attendance-v2/domain/turn.ts';
import { date, interpretation, message } from './fixtures/autonomous-v2-scenarios.ts';

const empty: Interpretation = { observations: [], humanRequested: false, quoteDeclined: false,
  irritated: false, question: null, suggestedField: null, signals: [] };
function pendingCompany() {
  const messages = [message('Só para mim, tenho 58 anos e moro em São Gonçalo.', 1)];
  const state = mergeInterpretation(initialState(), interpretation({ beneficiaryCount: 1,
    beneficiaries: [{ id: 'self', label: 'titular', age: 58 }], city: 'São Gonçalo', state: 'RJ' }, messages), messages, date);
  state.lastQuestion = 'companyPresence';
  state.asked.companyPresence = 1;
  return state;
}
const originalQuestion = 'Você tem CNPJ ou MEI ativo? Com isso, também posso verificar opções empresariais.';
const badReply = 'Entendi, você tem CPF. Pra eu ver também opções empresariais, você tem CNPJ ou MEI ativo?';
const reformulated = 'Você tem alguma empresa no seu nome ou trabalha como MEI?';
const raw = (text: string) => JSON.stringify({ text, commercialClaims: [] });

test.each(['Cpf', 'Pelo CPF.', 'No meu CPF', 'Só tenho CPF', 'É pelo CPF', 'Quero fazer pelo CPF', 'Pessoa física'])('interprets %s after a company question as individual contracting and advances', async answer => {
  const previous = pendingCompany();
  const lastAi = { ...message(originalQuestion, 2), role: 'ai' as const };
  const lead = message(answer, 3);
  const turn = await runV2Turn({ previous, messages: [lastAi, lead], now: date, configVersion: 1,
    generate: async request => request.stage === 'interpret' ? JSON.stringify(empty) : raw('Certo, vamos ver como pessoa física. Você já tem plano de saúde hoje?') });
  expect(turn.decision).toMatchObject({ action: 'ask', field: 'hasCurrentPlan', missing: [] });
  expect(confirmed(turn.state, 'companyPresence')).toBe('no');
  expect(confirmed(turn.state, 'targetModality')).toBe('pf');
  expect(turn.state.facts.companyPresence?.evidence.at(-1)).toMatchObject({ messageId: lead.id, quote: answer });
  expect(confirmed(turn.state, 'beneficiaries')).toEqual(confirmed(previous, 'beneficiaries'));
  expect(confirmed(turn.state, 'city')).toBe('São Gonçalo');
  expect(stateAfterSend(turn).asked.companyPresence).toBe(1);
  expect(() => validateWrittenReply(raw(badReply), turn.state, turn.decision)).toThrow('empresa já respondida');
});

test('an unclear answer keeps company ownership unresolved', async () => {
  const previous = pendingCompany();
  const lastAi = { ...message(originalQuestion, 2), role: 'ai' as const };
  const lead = message('Como assim?', 3);
  const turn = await runV2Turn({ previous, messages: [lastAi, lead], now: date, configVersion: 1,
    generate: async request => request.stage === 'interpret' ? JSON.stringify(empty) : raw(reformulated) });
  expect(turn.decision).toMatchObject({ action: 'clarify', field: 'companyPresence', reason: 'previous_question_unresolved' });
  expect(turn.decision.handoffCode).toBeNull();
  expect(requirements(turn.state)).toEqual(['companyPresence']);
  expect(confirmed(turn.state, 'companyPresence')).toBeNull();
  expect(confirmed(turn.state, 'beneficiaries')).toEqual(confirmed(previous, 'beneficiaries'));
  expect(confirmed(turn.state, 'city')).toBe('São Gonçalo');
  expect(stateAfterSend(turn).asked.companyPresence).toBe(2);
});

test('a CPF answer to a document-number question does not change company ownership or modality', async () => {
  const previous = pendingCompany();
  previous.lastQuestion = 'companyNumber';
  const messages = [{ ...message('Pode me passar o número do CNPJ ou MEI?', 2), role: 'ai' as const }, message('CPF', 3)];
  const turn = await runV2Turn({ previous, messages, now: date, configVersion: 1,
    generate: async request => request.stage === 'interpret' ? JSON.stringify(empty) : raw(reformulated) });
  expect(confirmed(turn.state, 'companyPresence')).toBeNull();
  expect(confirmed(turn.state, 'targetModality')).toBeNull();
});

test('individual contracting preserves explicit MEI ownership given in a separate message', async () => {
  const previous = pendingCompany();
  previous.asked.hasCurrentPlan = 1;
  previous.asked.goal = 1;
  const cpf = message('Pelo CPF', 3);
  const mei = message('Tenho MEI, mas prefiro pessoa física', 4);
  const messages = [{ ...message(originalQuestion, 2), role: 'ai' as const }, cpf, mei];
  const turn = await runV2Turn({ previous, messages, now: date, configVersion: 1,
    generate: async request => request.stage === 'interpret' ? JSON.stringify(interpretation({ companyType: 'mei' }, [mei]))
      : raw('Já tenho as informações para seguir com a sua cotação como pessoa física.') });
  expect(confirmed(turn.state, 'companyPresence')).toBe('yes');
  expect(confirmed(turn.state, 'targetModality')).toBe('pf');
  expect(turn.decision).toMatchObject({ action: 'complete', missing: [] });
});

test.each(['previous_question_unresolved', 'essential_information_needed'])('rejects repeating the same question after an unresolved answer — %s', reason => {
  const state = pendingCompany();
  const decision = { ...decide(state, empty), action: 'clarify' as const, reason };
  expect(() => validateWrittenReply(raw(badReply), state, decision, undefined, originalQuestion)).toThrow('Reformule');
  expect(validateWrittenReply(raw(reformulated), state, decision, undefined, originalQuestion)).toBe(reformulated);
});

test('the actual writer validation callback rejects repetition before publishing the turn', async () => {
  const previous = pendingCompany();
  const messages = [{ ...message(originalQuestion, 2), role: 'ai' as const }, message('Como assim?', 3)];
  const turn = await runV2Turn({ previous, messages, now: date, configVersion: 1, generate: async request => {
    if (request.stage === 'interpret') return JSON.stringify(empty);
    expect(() => request.validate(raw(badReply))).toThrow('Reformule');
    expect(() => request.validate(raw(reformulated))).not.toThrow();
    return raw(reformulated);
  } });
  expect(turn.text).toBe(reformulated);
});

test('the reformulation guard applies to any essential field and ignores harmless casing and punctuation differences', () => {
  const state = pendingCompany();
  const decision = { ...decide(state, empty), action: 'clarify' as const, reason: 'previous_question_unresolved' };
  expect(() => validateWrittenReply(raw('Pra eu conferir, VOCÊ TEM CNPJ OU MEI ATIVO?'), state, decision,
    undefined, 'Você tem CNPJ ou MEI ativo?')).toThrow('Reformule');
  const ageDecision = { ...decision, field: 'beneficiaries' as const };
  expect(() => validateWrittenReply(raw('Para continuar, qual é a sua idade?'), state, ageDecision,
    undefined, 'Qual é a sua idade?')).toThrow('Reformule');
});

test('previously prepared turns still reuse their exact approved reply instead of regenerating a delivery', () => {
  const state = pendingCompany();
  const decision = decide(state, empty);
  const prepared = { source_message_id: 'source', attendanceV2: state, v2Decision: decision, v2Reply: badReply };
  expect(resumePreparedTurn(prepared, 'source')?.text).toBe(badReply);
});
