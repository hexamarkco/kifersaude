import { expect, test } from 'vitest';
import { decide, assertDecision } from '../autonomous-attendance-v2/domain/decision.ts';
import { initialState, mergeInterpretation, hasDeclaredThirdPartyCompany, type Values } from '../autonomous-attendance-v2/domain/state.ts';
import { runV2Turn, validateWrittenReply } from '../autonomous-attendance-v2/domain/turn.ts';
import { date, interpretation, message } from './fixtures/autonomous-v2-scenarios.ts';

const raw = (text: string) => JSON.stringify({ text, commercialClaims: [] });
const base: Partial<Values> = { beneficiaryCount: 1, beneficiaries: [{ id: 'self', label: 'titular', age: 69 }], city: 'Belford Roxo', state: 'RJ' };
const stateFor = (extra: Partial<Values> = {}, evidence = 'Tenho 69 anos e moro em Belford Roxo') => {
  const msgs = [message(evidence, 1)];
  return mergeInterpretation(initialState(), interpretation({ ...base, ...extra }, msgs), msgs, date);
};
const empty = interpretation({}, [message('Ok')]);

test('Maria do Socorro: company question is fixed by the backend and not left to the writer', async () => {
  const msg = message('Belford Roxo', 2);
  const stages: string[] = [];
  const turn = await runV2Turn({ previous: stateFor(), messages: [msg], now: date, configVersion: 24,
    generate: async req => {
      stages.push(req.stage);
      return req.stage === 'interpret' ? JSON.stringify(empty) : raw('Você tem algum CNPJ ou MEI que gostaria de considerar na cotação, mesmo que seja de outra pessoa?');
    } });
  expect(turn.decision).toMatchObject({action: 'ask', field: 'companyPresence'});
  expect(turn.text).toBe('Você possui CNPJ ou MEI?');
  expect(stages).toEqual(['interpret']);
});

test.each([
  'Você tem algum CNPJ ou MEI que gostaria de considerar na cotação, mesmo que seja de outra pessoa?',
  'Você ou alguém da família tem CNPJ ou MEI?',
  'Você tem CNPJ de um familiar?',
  'Você possui CNPJ próprio ou de terceiros?',
  'Alguém da família tem MEI?',
  'Você tem MEI de outra pessoa?',
])('rejects unsolicited alternatives: %s', text => {
  const state = stateFor();
  expect(() => validateWrittenReply(raw(text), state, decide(state, empty))).toThrow();
});

test('no company proceeds with health plan qualification without introducing other people', () => {
  const state = stateFor({companyPresence:'no'}, 'Não tenho CNPJ');
  expect(decide(state, empty)).toMatchObject({field:'hasCurrentPlan'});
  expect(() => validateWrittenReply(raw('Pode usar CNPJ de terceiros. Você tem algum plano de saúde?'), state, decide(state, empty))).toThrow();
});

test('own company asks optional number, not about ownership by other people', () => {
  const state = stateFor({companyPresence:'yes', hasCurrentPlan:'no', goal:'Primeiro plano'}, 'Tenho MEI');
  expect(decide(state, empty)).toMatchObject({field:'companyNumber'});
  expect(hasDeclaredThirdPartyCompany(state)).toBe(false);
});

test.each(['O CNPJ é da minha irmã', 'Minha irmã tem CNPJ', 'Sim minha irmã', 'É do meu marido', 'CNPJ do João'])('only follows up on explicitly declared other company: %s', evidence => {
  const state = stateFor({companyPresence:'yes', companyHolder:'third_party', hasCurrentPlan:'no', goal:'Primeiro plano'}, evidence);
  expect(hasDeclaredThirdPartyCompany(state)).toBe(true);
  expect(decide(state, empty)).toMatchObject({field:'companyHolderParticipates'});
});

test('a model-inferred third party with only a family composition or a yes cannot trigger ownership/link questions', () => {
  for (const evidence of ['Sim', 'Eu e minha irmã', 'É para meu marido']) {
    const state = stateFor({companyPresence:'yes', companyHolder:'third_party', hasCurrentPlan:'no', goal:'Primeiro plano'}, evidence);
    expect(hasDeclaredThirdPartyCompany(state)).toBe(false);
    expect(decide(state, empty).field).not.toBe('companyHolderParticipates');
    expect(() => assertDecision(state, {...decide(state, empty), action:'ask', field:'companyHolderParticipates', reason:'optional_information'})).toThrow();
  }
});

test('when a disclosed holder does not join, ask about the link, not eligibility', () => {
  const state = stateFor({companyPresence:'yes', companyHolder:'third_party', companyHolderParticipates:'no', hasCurrentPlan:'no', goal:'Primeiro plano'}, 'O CNPJ é da minha irmã');
  expect(decide(state, empty)).toMatchObject({field:'companyLink', handoffCode:null});
});
