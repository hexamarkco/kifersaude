import { expect, test } from 'vitest';
import { decide, requirements } from '../autonomous-attendance-v2/domain/decision.ts';
import { confirmed, initialState, mergeInterpretation, readState, type Values } from '../autonomous-attendance-v2/domain/state.ts';
import { runV2Turn, stateAfterSend } from '../autonomous-attendance-v2/domain/turn.ts';
import { date, interpretation, message } from './fixtures/autonomous-v2-scenarios.ts';

const stateFor = (values: Partial<Values>) => {
  const msgs = [message(values.companyHolder === 'third_party' ? 'O CNPJ é da minha irmã' : 'Dados informados pelo cliente')];
  return mergeInterpretation(initialState(), interpretation(values, msgs), msgs, date);
};
const empty = interpretation({}, [message('Ok')]);
const child = (age: number) => ({ beneficiaryCount: 1, beneficiaries: [{ id: 'child', label: 'filho', age }] });
test.each([8, 11, 12, 15, 17])('Ipatinga: idade %i nunca bloqueia a qualificação', age => {
  const state = stateFor({ ...child(age), city: 'Ipatinga', state: 'MG' });
  expect(decide(state, empty)).toMatchObject({ action: 'ask', field: 'companyPresence', handoffCode: null });
});
test.each([8, 11])('sem UF confirmada, primeiro esclarece a localização para idade %i', age => {
  const state = stateFor({ ...child(age), city: 'Cidade Exemplo' });
  expect(decide(state, empty)).toMatchObject({ field: 'state', handoffCode: null });
  state.asked.state = 1;
  expect(decide(state, empty)).toMatchObject({ field: 'companyPresence', handoffCode: null });
});
test('RJ só bloqueia composição sem adulto com menor de 12', () => {
  const state = stateFor({ ...child(11), city: 'Niterói', state: 'RJ' });
  expect(decide(state, empty)).toMatchObject({ field: 'adultParticipation', handoffCode: null });
  const teen = stateFor({ ...child(12), city: 'Niterói', state: 'RJ' });
  expect(decide(teen, empty)).toMatchObject({ field: 'companyPresence', handoffCode: null });
});
test('recupera resposta explícita de CNPJ da irmã antes registrada como desconhecida', () => {
  const previous = stateFor({ beneficiaryCount: 4, beneficiaries: [51, 17, 11, 8].map((age, i) => ({ id: String(i), label: 'pessoa', age })),
    city: 'Poços de Caldas', state: 'MG', hasCurrentPlan: 'yes', currentOperator: 'Unimed', goal: 'Manter Unimed' });
  const answer = message('Sim minha irmã', 5);
  previous.asked.companyPresence = 2;
  previous.facts.companyPresence = { value: null, status: 'unknown', updatedAt: date,
    evidence: [{ messageId: answer.id, quote: answer.content, at: date, source: 'conversation' }] };
  const repaired = readState(previous)!;
  expect(confirmed(repaired, 'companyPresence')).toBe('yes');
  expect(confirmed(repaired, 'companyHolder')).toBe('third_party');
  expect(decide(repaired, empty)).toMatchObject({ field: 'companyHolderParticipates', handoffCode: null });
});
test('CNPJ de terceiro: coleta participação, vínculo, número e plano sem avaliar elegibilidade', async () => {
  const state = stateFor({ ...child(40), city: 'Poços de Caldas', state: 'MG', hasCurrentPlan: 'yes', currentOperator: 'Unimed',
    goal: 'Manter Unimed', companyPresence: 'yes', companyHolder: 'third_party', companyHolderRelation: 'irmã' });
  expect(decide(state, empty)).toMatchObject({ field: 'companyHolderParticipates' });
  const answer = message('Não', 3);
  const next = mergeInterpretation(state, interpretation({ companyHolderParticipates: 'no' }, [answer], { quoteDeclined: true,
    signals: [{ messageId: answer.id, quote: answer.content }] }), [answer], date);
  expect(decide(next, interpretation({ companyHolderParticipates: 'no' }, [answer]))).toMatchObject({ field: 'companyLink', handoffCode: null });
  const noLink = message('Não trabalho lá', 4);
  const linked = mergeInterpretation(next, interpretation({ companyLink: 'sem vínculo' }, [noLink]), [noLink], date);
  expect(decide(linked, empty)).toMatchObject({ field: 'companyNumber', handoffCode: null });
  linked.asked.companyNumber = 1;
  expect(decide(linked, empty)).toMatchObject({ field: 'currentPlanName', handoffCode: null });
  linked.asked.currentPlanName = 1;
  expect(decide(linked, empty)).toMatchObject({ field: 'currentMonthlyPremium', handoffCode: null });
  linked.asked.currentMonthlyPremium = 1;
  expect(decide(linked, empty)).toMatchObject({ action: 'complete', handoffCode: 'QUALIFICACAO_COMPLETA' });
});
test('economia prioriza mensalidade atual e não insiste na recusa', async () => {
  const state = stateFor({ ...child(35), city: 'Ipatinga', state: 'MG', companyPresence: 'no',
    hasCurrentPlan: 'yes', currentOperator: 'Unimed', currentPlanName: 'Unimed regional', intent: 'reduce_cost', goal: 'Reduzir custo' });
  const reply = message('Quero economizar', 3);
  const turn = await runV2Turn({ previous: state, messages: [reply], now: date, configVersion: 1,
    generate: async req => req.stage === 'interpret' ? JSON.stringify(empty) : JSON.stringify({text: 'Quanto você paga atualmente?', commercialClaims: []}) });
  expect(turn.decision).toMatchObject({field: 'currentMonthlyPremium'});
  expect(decide(stateAfterSend(turn), empty)).toMatchObject({action: 'complete'});
});
test('recusa explícita de informar CNPJ não impede concluir dados restantes', () => {
  const state = stateFor({ ...child(35), city: 'Ipatinga', state: 'MG', hasCurrentPlan: 'no', goal: 'Primeiro plano' });
  state.asked.companyPresence = 1;
  state.facts.companyPresence = {value: null, status: 'declined', updatedAt: date,
    evidence: [{messageId: 'answer', quote: 'Prefiro não informar', at: date, source: 'conversation'}]};
  expect(requirements(state)).toEqual([]);
  expect(decide(state, empty)).toMatchObject({action: 'complete'});
});
