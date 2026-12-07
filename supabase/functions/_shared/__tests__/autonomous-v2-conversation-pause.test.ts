import { expect, test } from 'vitest';
import { confirmed, initialState, mergeInterpretation, type Values } from '../autonomous-attendance-v2/domain/state.ts';
import { runV2Turn, stateAfterSend, conversationalPause } from '../autonomous-attendance-v2/domain/turn.ts';
import { date, interpretation, message } from './fixtures/autonomous-v2-scenarios.ts';

const ai=(text:string,index:number)=>({...message(text,index),role:'ai' as const});
const base:Partial<Values>={beneficiaryCount:1,beneficiaries:[{id:'self',label:'cliente',age:49}],city:'Belo Horizonte',state:'MG',neighborhood:'Sagrada Família',companyPresence:'yes',companyType:'mei'};
function setup() {
  const msgs=[message('Só para mim, 49 anos, Belo Horizonte, Sagrada Família, tenho MEI',1)];
  const state=mergeInterpretation(initialState(),interpretation(base,msgs),msgs,date);
  state.lastQuestion='companyNumber';state.asked.companyNumber=1;
  return state;
}
const question=ai('Se tiver à mão, pode me passar o número do CNPJ do MEI?',2);
const noModel=async ():Promise<string>=>{throw new Error('Um turno social não deve depender do modelo');};
test('Fernando: cumprimenta, promete envio, recebe resposta sem pergunta, depois envia imagem e só então retoma qualificação',async()=>{
  const state=setup();
  const morning=await runV2Turn({previous:state,messages:[question,message('Bom dia',3),message('Vou mandar ak',4)],now:date,configVersion:24,generate:noModel});
  expect(morning.decision).toMatchObject({action:'answer',reason:'conversation_pause',field:null,handoffCode:null});
  expect(morning.text).toBe('Bom dia! Pode mandar, sem problemas.');
  const after=stateAfterSend(morning);
  expect(after.lastQuestion).toBe('companyNumber');
  expect(after.asked).toEqual(state.asked);
  const photo=await runV2Turn({previous:after,messages:[ai(morning.text,5),message('[Imagem]',6)],now:date,configVersion:24,generate:noModel});
  expect(photo.decision).toMatchObject({action:'ask',field:'hasCurrentPlan'});
  expect(photo.text).toBe('Recebi, obrigada! Você já tem algum plano de saúde atualmente?');
  expect(confirmed(photo.state,'companyNumber')).toBeNull();
  expect(confirmed(photo.state,'hasCurrentPlan')).toBeNull();
  const sent=stateAfterSend(photo);
  expect(sent.asked.hasCurrentPlan).toBe(1);
  expect(sent.asked.companyNumber).toBe(1);
});
test.each(['Bom dia','Boa tarde','Boa noite','Oi','Olá','Bom dia, tudo bem?'])('greeting alone is answered without a qualification question: %s',async(text)=>{
  const state=setup();
  const turn=await runV2Turn({previous:state,messages:[question,message(text,3)],now:date,configVersion:24,generate:noModel});
  expect(turn.decision).toMatchObject({action:'answer',reason:'conversation_pause'});
  expect(turn.text).not.toContain('?');
  expect(stateAfterSend(turn).asked).toEqual(state.asked);
});
test.each(['Vou mandar aqui','Já te mando','Vou enviar o CNPJ','Um minutinho'])('promised data does not advance the questionnaire: %s',async(text)=>{
  const state=setup();
  const turn=await runV2Turn({previous:state,messages:[question,message(text,3)],now:date,configVersion:24,generate:noModel});
  expect(turn.text).toBe('Pode mandar, sem problemas.');
  expect(stateAfterSend(turn).lastQuestion).toBe('companyNumber');
});
test('a late image after a plan question is acknowledged without skipping that question',async()=>{
  const state=setup();
  state.lastQuestion='hasCurrentPlan';state.asked.hasCurrentPlan=1;
  const turn=await runV2Turn({previous:state,messages:[ai('Você já tem plano de saúde?',3),message('[Imagem]',4)],now:date,configVersion:24,generate:noModel});
  expect(turn.decision).toMatchObject({action:'answer',reason:'media_received_waiting'});
  expect(turn.text).toBe('Recebi, obrigada!');
  expect(stateAfterSend(turn).lastQuestion).toBe('hasCurrentPlan');
  expect(stateAfterSend(turn).asked.goal).toBeUndefined();
});
test('greeting with substantive answer is reciprocated and proceeds',async()=>{
  const state=setup();
  state.lastQuestion='hasCurrentPlan';state.asked.hasCurrentPlan=1;
  const msg=message('Bom dia, tenho Amil',4);
  const turn=await runV2Turn({previous:state,messages:[ai('Você já tem plano de saúde?',3),msg],now:date,configVersion:24,
    generate:async req=>req.stage==='interpret'?JSON.stringify(interpretation({hasCurrentPlan:'yes',currentOperator:'Amil'},[msg])):JSON.stringify({text:'O que você busca com essa cotação?',commercialClaims:[]})});
  expect(turn.decision.field).toBe('goal');
  expect(turn.text).toBe('Bom dia! O que você busca com essa cotação?');
});
test('an actual number or substantive text is not mistaken for a promise',()=>{
  const state=setup();
  for(const text of ['Vou mandar aqui 00000000000000','Bom dia, não tenho plano','Vou mandar o CNPJ e quero reduzir o preço','Bom dia, não quero cotação']) {
    expect(conversationalPause([message(text,3)],state).pause).toBe(false);
  }
});
test('a greeting and media received in the same batch proceeds without waiting for a second attachment',async()=>{
  const state=setup();
  const turn=await runV2Turn({previous:state,messages:[question,message('Bom dia',3),message('Vou mandar ak',4),message('[Imagem]',5)],now:date,configVersion:24,generate:noModel});
  expect(turn.decision.field).toBe('hasCurrentPlan');
  expect(turn.text).toBe('Bom dia! Recebi, obrigada! Você já tem algum plano de saúde atualmente?');
});

test('responds to a greeting and how-are-you without repeating the same answer',async()=>{
  const state=setup();
  const turn=await runV2Turn({previous:state,messages:[question,message('Bom dia, tudo bem?',3)],now:date,configVersion:24,generate:noModel});
  expect(turn.text).toBe('Bom dia! Tudo bem por aqui!');
});
test('caption identifying the sent document is acknowledged without reading or inventing its number',async()=>{
  const state=setup();
  const turn=await runV2Turn({previous:state,messages:[question,message('[Imagem] Segue o CNPJ',3)],now:date,configVersion:24,generate:noModel});
  expect(turn.text).toBe('Recebi, obrigada! Você já tem algum plano de saúde atualmente?');
  expect(confirmed(turn.state,'companyNumber')).toBeNull();
});
