import { expect, test } from 'vitest';
import { decide } from '../autonomous-attendance-v2/domain/decision.ts';
import { confirmed, initialState, mergeInterpretation, type Values } from '../autonomous-attendance-v2/domain/state.ts';
import { preserveCurrentPlanAndPriceAnswer, runV2Turn, stateAfterSend } from '../autonomous-attendance-v2/domain/turn.ts';
import { date, interpretation, message } from './fixtures/autonomous-v2-scenarios.ts';

const ai = (text: string, index: number) => ({ ...message(text,index), role:'ai' as const });
const base: Partial<Values> = { beneficiaryCount:2, beneficiaries:[{id:'self',label:'titular',age:60},{id:'wife',label:'esposa',age:67}], city:'Cabo Frio', state:'RJ',companyPresence:'yes',companyType:'mei' };
const setup = (extra: Partial<Values> = {}) => {
  const msgs = [message('Eu e minha esposa que tem MEI, 60 e 67, Cabo Frio',1)];
  return mergeInterpretation(initialState(),interpretation({...base,...extra},msgs),msgs,date);
};
const empty = interpretation({},[message('Ok')]);
const medicalQuestion = ai('Hoje vocês já têm algum plano de saúde ou estão sem cobertura no momento?',2);
test.each([['Assim','Assim Saúde'],['Leve','Leve Saúde'],['Amil','Amil'],['Unimed','Unimed'],['Klini','Klini']])('contextual medical-plan answer %s establishes current coverage', (answer,operator) => {
  const previous = setup(); previous.lastQuestion='hasCurrentPlan'; previous.asked.hasCurrentPlan=1;
  const msg=message(answer,3);
  const normalized=preserveCurrentPlanAndPriceAnswer(empty,[msg],medicalQuestion,previous);
  const state=mergeInterpretation(previous,normalized,[msg],date);
  expect(confirmed(state,'hasCurrentPlan')).toBe('yes');
  expect(confirmed(state,'currentOperator')).toBe(operator);
});
test('Nelson: Assim, then Preço, prioritizes optional current premium over CNPJ even if model suggests CNPJ', async () => {
  const previous=setup(); previous.lastQuestion='hasCurrentPlan'; previous.asked.hasCurrentPlan=1;
  const msg=message('Assim',3);
  const turn=await runV2Turn({previous,messages:[medicalQuestion,msg],now:date,configVersion:24,
    generate:async req=>req.stage==='interpret'?JSON.stringify({...empty,observations:[{field:'hasCurrentPlan',status:'uncertain',value:null,messageId:msg.id,quote:msg.content,correction:false}]}):JSON.stringify({text:'O que vocês estão buscando ou gostariam de melhorar com essa cotação?',commercialClaims:[]})});
  expect(confirmed(turn.state,'currentOperator')).toBe('Assim Saúde');
  expect(turn.decision.field).toBe('goal');
  const price=message('Preço',5);
  const next=await runV2Turn({previous:stateAfterSend(turn),messages:[ai(turn.text,4),price],now:date,configVersion:24,
    generate:async req=>req.stage==='interpret'?JSON.stringify({...empty,suggestedField:'companyNumber'}):JSON.stringify({text:'Qual é o número do MEI?',commercialClaims:[]})});
  expect(confirmed(next.state,'intent')).toBe('reduce_cost');
  expect(next.decision).toMatchObject({action:'ask',field:'currentMonthlyPremium',handoffCode:null});
  expect(next.text).toBe('Se não se importar em informar, quanto pagam atualmente no plano de saúde das pessoas que vão entrar?');
  const refusal=message('Prefiro não informar',7);
  const last=await runV2Turn({previous:stateAfterSend(next),messages:[ai(next.text,6),refusal],now:date,configVersion:24,
    generate:async req=>req.stage==='interpret'?JSON.stringify({...empty,quoteDeclined:true,signals:[{messageId:refusal.id,quote:refusal.content}]}):JSON.stringify({text:'Se tiver à mão, pode me passar o número do MEI?',commercialClaims:[]})});
  expect(last.state.facts.currentMonthlyPremium?.status).toBe('declined');
  expect(last.decision).toMatchObject({field:'companyNumber',handoffCode:null});
});
test.each(['Preço','Valor','Economia','Pagar menos'])('cost response %s is preserved in the context of the goal question', answer => {
  const previous=setup({hasCurrentPlan:'yes',currentOperator:'Assim Saúde'}); previous.lastQuestion='goal';previous.asked.goal=1;
  const msg=message(answer,3);
  const normalized=preserveCurrentPlanAndPriceAnswer(empty,[msg],ai('O que vocês gostariam de melhorar?',2),previous);
  const state=mergeInterpretation(previous,normalized,[msg],date);
  expect(confirmed(state,'intent')).toBe('reduce_cost');
  expect(decide(state,{...normalized,suggestedField:'companyNumber'}).field).toBe('currentMonthlyPremium');
});
test('Assim outside a current-plan question does not prove medical coverage', () => {
  const previous=setup(); previous.lastQuestion='goal';
  const msg=message('Assim',3);
  const normalized=preserveCurrentPlanAndPriceAnswer(empty,[msg],ai('O que vocês buscam?',2),previous);
  expect(normalized.observations).toEqual([]);
});
test('cost goal without current coverage never invents a current plan', () => {
  const previous=setup({hasCurrentPlan:'no'}); previous.lastQuestion='goal';
  const msg=message('Preço',3);
  const state=mergeInterpretation(previous,preserveCurrentPlanAndPriceAnswer(empty,[msg],ai('O que vocês buscam melhorar?',2),previous),[msg],date);
  expect(confirmed(state,'hasCurrentPlan')).toBe('no');
  expect(decide(state,empty).field).not.toBe('currentMonthlyPremium');
});
test('monthly premium is offered once for confirmed coverage and ignored after a refusal or a sent question', () => {
  const state=setup({hasCurrentPlan:'yes',currentOperator:'Assim Saúde',currentPlanName:'Assim clássico',goal:'Melhorar rede',companyNumber:'00000000000000'});
  state.facts.currentMonthlyPremium={value:null,status:'uncertain',evidence:[],updatedAt:date};
  expect(decide(state,empty).field).toBe('currentMonthlyPremium');
  state.asked.currentMonthlyPremium=1;
  expect(decide(state,empty).action).toBe('complete');
  state.facts.currentMonthlyPremium={value:null,status:'declined',evidence:[],updatedAt:date};
  delete state.asked.currentMonthlyPremium;
  expect(decide(state,empty).action).toBe('complete');
});
test('a declared monthly amount is not requested again', () => {
  const state=setup({hasCurrentPlan:'yes',currentOperator:'Assim Saúde',currentPlanName:'Assim clássico',currentMonthlyPremium:'1500 por mês',goal:'Reduzir preço',intent:'reduce_cost'});
  expect(decide(state,empty).field).not.toBe('currentMonthlyPremium');
});
