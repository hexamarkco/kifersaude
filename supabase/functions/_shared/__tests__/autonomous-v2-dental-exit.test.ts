import { expect, test } from 'vitest';
import { confirmed, initialState, mergeInterpretation, type V2State } from '../autonomous-attendance-v2/domain/state.ts';
import { decide } from '../autonomous-attendance-v2/domain/decision.ts';
import { isExplicitAttendanceExit, preserveDentalPlanAnswer, runV2Turn, stateAfterSend } from '../autonomous-attendance-v2/domain/turn.ts';
import { date, interpretation, message } from './fixtures/autonomous-v2-scenarios.ts';

const baseline = (): V2State => {
  const msgs = [message('Sou de Contagem, tenho 60 anos, só para mim e tenho CNPJ', 1)];
  const state = mergeInterpretation(initialState(), interpretation({
    beneficiaryCount: 1, beneficiaries: [{ id: 'self', label: 'titular', age: 60 }],
    city: 'Contagem', state: 'MG', companyPresence: 'yes', companyType: 'cnpj',
  }, msgs), msgs, date);
  state.asked.companyNumber = 1;
  state.lastQuestion = 'hasCurrentPlan';
  state.asked.hasCurrentPlan = 1;
  return state;
};
const aiQuestion = { ...message('Você já tem algum plano de saúde ou está sem cobertura no momento?', 2), role: 'ai' as const };
const write = (text: string) => JSON.stringify({ text, commercialClaims: [] });

test('Maria: dental reply cannot be treated as current health insurance, even if model extracts it incorrectly', async () => {
  const dental = message('Tem de dente', 3);
  const extracted = interpretation({ hasCurrentPlan: 'yes', currentPlanName: 'Odontológico', currentOperator: 'Operadora dental' }, [dental]);
  const turn = await runV2Turn({ previous: baseline(), messages: [aiQuestion, dental], now: date, configVersion: 24,
    generate: async req => req.stage === 'interpret' ? JSON.stringify(extracted) : write('Qual é a operadora?') });
  expect(confirmed(turn.state, 'hasDentalPlan')).toBe('yes');
  expect(confirmed(turn.state, 'hasCurrentPlan')).toBeNull();
  expect(confirmed(turn.state, 'currentPlanName')).toBeNull();
  expect(confirmed(turn.state, 'currentOperator')).toBeNull();
  expect(turn.decision).toMatchObject({ action: 'ask', field: 'hasCurrentPlan', handoffCode: null });
  expect(turn.text).toBe('Além do odontológico, você tem algum plano de saúde?');
  const answered = stateAfterSend(turn);
  const no = message('Não', 5);
  const next = await runV2Turn({ previous: answered, messages: [{ ...message(turn.text, 4), role: 'ai' }, no], now: date, configVersion: 24,
    generate: async req => req.stage === 'interpret' ? JSON.stringify(interpretation({ hasCurrentPlan: 'no' }, [no])) : write('O que você considera importante no plano?') });
  expect(next.decision).toMatchObject({ action: 'ask', field: 'goal' });
  expect(confirmed(next.state, 'hasCurrentPlan')).toBe('no');
});

test.each(['Só odontológico', 'Tenho apenas plano dental', 'Não, só de dente'])('explicit dental-only answer %s skips health plan details', answer => {
  const msg = message(answer, 3);
  const state = baseline();
  const normalized = preserveDentalPlanAnswer(interpretation({ hasCurrentPlan: 'yes', currentOperator: 'Dental' }, [msg]), [msg], aiQuestion, state);
  const next = mergeInterpretation(state, normalized, [msg], date);
  expect(confirmed(next, 'hasDentalPlan')).toBe('yes');
  expect(confirmed(next, 'hasCurrentPlan')).toBe('no');
  expect(decide(next, normalized).field).toBe('goal');
});

test('does not erase health plan disclosed in another message in the same turn', () => {
  const dental = message('Tem de dente', 3);
  const health = message('E tenho Unimed de saúde', 4);
  const extracted = interpretation({ hasCurrentPlan: 'yes', currentOperator: 'Unimed' }, [health]);
  const normalized = preserveDentalPlanAnswer(extracted, [dental, health], aiQuestion, baseline());
  const state = mergeInterpretation(baseline(), normalized, [dental, health], date);
  expect(confirmed(state, 'hasDentalPlan')).toBe('yes');
  expect(confirmed(state, 'hasCurrentPlan')).toBe('yes');
  expect(confirmed(state, 'currentOperator')).toBe('Unimed');
});

test.each(['Você é que plano', 'Achei que era plano de saúde'])('explains the broker identity when asked %s', async text => {
  const msg = message(text, 3);
  const turn = await runV2Turn({ previous: baseline(), messages: [aiQuestion, msg], now: date, configVersion: 24,
    generate: async req => req.stage === 'interpret' ? JSON.stringify(interpretation({}, [msg], { irritated: true, signals: [{ messageId: msg.id, quote: text }] })) : write('Preciso conferir o caso.') });
  expect(turn.decision).toMatchObject({ action: 'answer', reason: 'company_identity', handoffCode: null });
  expect(turn.text).toContain('corretora de planos de saúde');
  expect(turn.text).not.toContain('?');
});

test.each(['Sair', 'STOP', 'Não quero receber mais mensagens', 'Não me chame mais'])('explicit exit %s ends attendance without another question or eligibility review', async text => {
  const msg = message(text, 3);
  const turn = await runV2Turn({ previous: baseline(), messages: [aiQuestion, msg], now: date, configVersion: 24,
    generate: async req => req.stage === 'interpret' ? JSON.stringify(interpretation({}, [msg])) : write('Preciso conferir o caso.') });
  expect(turn.decision).toMatchObject({ action: 'handoff', reason: 'customer_requested_exit', handoffCode: 'PRECISA_HUMANO' });
  expect(turn.text).toBe('Tudo bem, vou encerrar por aqui.');
});
test.each(['Vou sair do meu plano', 'Vou sair da empresa', 'Não quero plano odontológico', 'Quero cancelar meu plano', 'Vou sair'])('does not mistake %s for explicit withdrawal of contact permission', text => {
  expect(isExplicitAttendanceExit(text)).toBe(false);
});
