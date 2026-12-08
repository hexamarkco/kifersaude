import { expect, test } from 'vitest';
import { initialState, mergeInterpretation, type Values } from '../autonomous-attendance-v2/domain/state.ts';
import { companyPresenceQuestion, runV2Turn, validateWrittenReply } from '../autonomous-attendance-v2/domain/turn.ts';
import { decide } from '../autonomous-attendance-v2/domain/decision.ts';
import { date, interpretation, message } from './fixtures/autonomous-v2-scenarios.ts';

const raw = (text:string) => JSON.stringify({text,commercialClaims:[]});
const empty = interpretation({},[message('Ok')]);
function stateFor(lives: Values['beneficiaries'], extra: Partial<Values> = {}) {
  const msgs = [message('Informei as pessoas que vão entrar no plano',1)];
  return mergeInterpretation(initialState(),interpretation({
    beneficiaryCount:lives.length,beneficiaries:lives,city:'Rio de Janeiro',state:'RJ',neighborhood:'São Conrado',...extra
  },msgs),msgs,date);
}
const mother = [{id:'beneficiary_1',label:'mãe',age:50}];
const self = {id:'self',label:'cliente',age:40};
const spouse = {id:'spouse',label:'esposa',age:38};
const noWriter=async(req:{stage:string}) => {
  if(req.stage==='interpret') return JSON.stringify(empty);
  throw Error('The backend must anchor the question to the beneficiary');
};
test.each([
  [mother,'Sua mãe possui CNPJ ou MEI?'],
  [[{id:'husband',label:'marido',age:52}],'Seu marido possui CNPJ ou MEI?'],
  [[self],'Você possui CNPJ ou MEI?'],
  [[self,spouse],'Algum de vocês possui CNPJ ou MEI?'],
  [[{id:'mother',label:'mãe',age:50},{id:'father',label:'pai',age:55}],'Alguma das pessoas que vão entrar no plano possui CNPJ ou MEI?'],
  [[self,spouse,{id:'child',label:'filha',age:18}],'Alguma das pessoas que vão entrar no plano possui CNPJ ou MEI?'],
  [[{id:'unknown',label:'outra pessoa',age:50}],'A pessoa que vai entrar no plano possui CNPJ ou MEI?']
] as const)('company question refers only to plan participants %#',async(lives,question)=>{
  const state=stateFor(lives.map(x=>({...x})));
  const turn=await runV2Turn({previous:state,messages:[message('São Conrado',2)],now:date,configVersion:24,generate:noWriter});
  expect(turn.decision.field).toBe('companyPresence');
  expect(turn.text).toBe(question);
  expect(companyPresenceQuestion(state)).toBe(question);
});
test('Gabi: asking about the mother is not offering a third-party company; asking about the daughter is rejected',()=>{
  const state=stateFor(mother);
  const decision=decide(state,empty);
  expect(validateWrittenReply(raw('Sua mãe possui CNPJ ou MEI?'),state,decision)).toBe('Sua mãe possui CNPJ ou MEI?');
  for(const text of ['Você possui CNPJ ou MEI?','Sua irmã possui CNPJ ou MEI?','Pode usar CNPJ de terceiros. Sua mãe possui CNPJ ou MEI?','Sua mãe possui CNPJ ou MEI de outra pessoa?']) {
    expect(()=>validateWrittenReply(raw(text),state,decision)).toThrow();
  }
});
test.each([
  [{companyPresence:'no'},'hasCurrentPlan','Sua mãe já tem algum plano de saúde atualmente?'],
  [{companyPresence:'no',hasCurrentPlan:'yes',goal:'Melhorar rede'},'currentOperator','Qual é a operadora do plano de saúde da sua mãe?'],
  [{companyPresence:'no',hasCurrentPlan:'yes',currentOperator:'Amil',goal:'Melhorar rede'},'currentPlanName','Qual é o nome do plano de saúde da sua mãe?'],
  [{companyPresence:'no',hasCurrentPlan:'yes',currentOperator:'Amil',goal:'Reduzir preço',intent:'reduce_cost'},'currentMonthlyPremium','Se não se importar em informar, quanto sua mãe paga atualmente no plano de saúde?'],
] as const)('current plan questions are about the mother, not the interlocutor: %s',async(extra,field,question)=>{
  const state=stateFor(mother,extra);
  const turn=await runV2Turn({previous:state,messages:[message('Ok',2)],now:date,configVersion:24,generate:noWriter});
  expect(turn.decision.field).toBe(field);
  expect(turn.text).toBe(question);
});
test('clarification preserves participant and uses a different question',async()=>{
  const state=stateFor(mother);
  state.asked.companyPresence=1;state.lastQuestion='companyPresence';
  const turn=await runV2Turn({previous:state,messages:[{...message('Sua mãe possui CNPJ ou MEI?',2),role:'ai'},message('Como assim',3)],now:date,configVersion:24,generate:noWriter});
  expect(turn.decision).toMatchObject({action:'clarify',field:'companyPresence'});
  expect(turn.text).toBe('Sua mãe tem CNPJ ou MEI?');
});
