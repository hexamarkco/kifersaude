import { expect, test } from 'vitest';
import { confirmed, initialState, type Interpretation, type V2Message, type V2State } from '../autonomous-attendance-v2/domain/state.ts';
import { resumePreparedTurn, runV2Turn, stateAfterSend, validateWrittenReply } from '../autonomous-attendance-v2/domain/turn.ts';
import { date, interpretation, message } from './fixtures/autonomous-v2-scenarios.ts';

const invitation = 'Para seu filho entrar no plano, um adulto precisa entrar junto como titular. Você gostaria de entrar com ele?';
const opening = message('É só para o meu filho, ele tem 10 anos. Sou do RJ.', 1);
const child = { id: 'child', label: 'filho', age: 10 };
const write = (text: string) => JSON.stringify({ text, commercialClaims: [] });
const ai = (text: string, index: number): V2Message => ({ ...message(text, index), role: 'ai' });
const run = (previous: V2State, messages: V2Message[], reply: string, extracted = interpretation({}, messages)) => runV2Turn({
  previous, messages, now: date, configVersion: 1,
  generate: async (request) => request.stage === 'interpret' ? JSON.stringify(extracted) : write(reply),
});
const invite = () => run(initialState(), [opening], invitation,
  interpretation({ beneficiaryCount: 1, beneficiaries: [child], state: 'RJ' }, [opening]));

test('the first child-only request explains the rule, invites the customer and waits', async () => {
  const turn = await invite();
  expect(turn.decision).toMatchObject({ action: 'ask', field: 'adultParticipation', reason: 'adult_required_to_continue', handoffCode: null });
  expect(stateAfterSend(turn).lastQuestion).toBe('adultParticipation');
  expect(() => validateWrittenReply(write('Vou encaminhar para avaliação.'), turn.state, turn.decision)).toThrow();
  expect(() => validateWrittenReply(write('Um adulto precisa entrar. Você gostaria de entrar e qual é sua idade?'), turn.state, turn.decision)).toThrow();
});

test('acceptance adds only the adult, asks their age, then collects residence and CNPJ or MEI', async () => {
  const asked = stateAfterSend(await invite());
  asked.asked.beneficiaries = 1; // Previously asked for the child, a different person.
  const ageQuestion = await run(asked, [ai(invitation, 2), message('Sim', 3)], 'Qual é a sua idade?');
  expect(ageQuestion.decision).toMatchObject({ action: 'ask', field: 'beneficiaries', handoffCode: null });
  expect(confirmed(ageQuestion.state, 'beneficiaryCount')).toBe(2);
  expect(confirmed(ageQuestion.state, 'beneficiaries')?.map(({ age }) => age)).toEqual([10, null]);
  const cityQuestion = await run(stateAfterSend(ageQuestion), [ai(ageQuestion.text, 4), message('38', 5)], 'Em que cidade e bairro vocês moram?');
  expect(cityQuestion.decision).toMatchObject({ field: 'city', handoffCode: null });
  expect(confirmed(cityQuestion.state, 'beneficiaries')?.map(({ age }) => age)).toEqual([10, 38]);
  const cityAnswer = message('Niterói', 7);
  const companyQuestion = await run(stateAfterSend(cityQuestion), [ai(cityQuestion.text, 6), cityAnswer], 'Você tem CNPJ ou MEI?',
    interpretation({ city: 'Niterói' }, [cityAnswer]));
  expect(companyQuestion.decision).toMatchObject({ field: 'companyPresence', handoffCode: null });
  expect(confirmed(companyQuestion.state, 'beneficiaries')?.[0]).toEqual(child);
});

test('the customer can include a different adult and give that adult’s age immediately', async () => {
  const answer = message('A avó dele entra no plano, ela tem 62 anos.', 3);
  const extracted = interpretation({ adultParticipation: 'yes', beneficiaryCount: 2,
    beneficiaries: [child, { id: 'grandmother', label: 'avó', age: 62 }] }, [answer]);
  const turn = await run(stateAfterSend(await invite()), [ai(invitation, 2), answer], 'Em que cidade e bairro eles moram?', extracted);
  expect(turn.decision.field).toBe('city');
  expect(confirmed(turn.state, 'beneficiaries')).toEqual([child, { id: 'grandmother', label: 'avó', age: 62 }]);
});

test.each(['Não', 'Não, só pro meu filho.', 'Não quero incluir ninguém.'])('an explicit refusal (%s) ends politely and survives a prepared reply retry', async (decline) => {
  const reply = message(decline, 3);
  const turn = await run(stateAfterSend(await invite()), [ai(invitation, 2), reply], 'Tudo bem. Se mudar de ideia, fico à disposição.');
  expect(turn.decision).toMatchObject({ action: 'handoff', reason: 'adult_participation_declined', handoffCode: 'RECUSOU_COTACAO' });
  expect(confirmed(turn.state, 'adultParticipation')).toBe('no');
  expect(turn.state.facts.adultParticipation?.evidence[0]).toMatchObject({ messageId: reply.id, quote: reply.content });
  expect(resumePreparedTurn({ source_message_id: reply.id, attendanceV2: turn.state, v2Decision: turn.decision, v2Reply: turn.text }, reply.id)?.text)
    .toBe(turn.text);
});

test('age volunteered in a second bubble is kept and attributed to the adult', async () => {
  const age = message('Tenho 40 anos', 4);
  const turn = await run(stateAfterSend(await invite()), [ai(invitation, 2), message('Sim', 3), age], 'Em que cidade e bairro vocês moram?');
  expect(turn.decision.field).toBe('city');
  expect(confirmed(turn.state, 'beneficiaries')?.map(({ age }) => age)).toEqual([10, 40]);
  expect(turn.state.facts.beneficiaries?.evidence.at(-1)?.messageId).toBe(age.id);
});

test('a no sent before the invitation never triggers the lost status', async () => {
  const late = { ...message('Não', 2), receivedAt: message('', 4).messageAt };
  const turn = await run(stateAfterSend(await invite()), [ai(invitation, 3), late], 'Certo, obrigada por avisar.');
  expect(turn.decision).toMatchObject({ action: 'answer', reason: 'acknowledge_overlapping_message', handoffCode: null });
  expect(confirmed(turn.state, 'adultParticipation')).toBeNull();
});

test('initial child-only intent and later hesitation cannot mark a lead as lost', async () => {
  const openingExtracted = interpretation({ beneficiaryCount: 1, beneficiaries: [child], state: 'RJ', adultParticipation: 'no' }, [opening],
    { quoteDeclined: true, signals: [{ messageId: opening.id, quote: opening.content }] });
  const first = await run(initialState(), [opening], invitation, openingExtracted);
  expect(first.decision.field).toBe('adultParticipation');
  expect(confirmed(first.state, 'adultParticipation')).toBeNull();
  const unsure = message('Não sei, vou ver com a avó dele.', 3);
  const misread: Interpretation = interpretation({ adultParticipation: 'no' }, [unsure]);
  const turn = await run(stateAfterSend(first), [ai(invitation, 2), unsure], 'Tudo bem. Você pensa em incluir algum adulto no plano com ele?', misread);
  expect(turn.decision).toMatchObject({ action: 'clarify', field: 'adultParticipation', handoffCode: null });
  expect(confirmed(turn.state, 'adultParticipation')).toBeNull();
});
