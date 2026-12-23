'use strict';
const fs = require('node:fs/promises');

const actions = ['chat','convert','merge','summary','sum','average','status','group','import',
  'table','calendar','kanban','gantt','dashboard','build-dashboard'];
const properties = {
  action:{type:'string',enum:actions}, answer:{type:'string'}, argument:{type:'string'},
  filter:{type:'string',enum:['all','late','pending','completed','warning']},
  dimension:{type:'string',enum:['none','sector','status']}
};
const schema = {type:'object',properties,required:Object.keys(properties),additionalProperties:false};
const system = [
  'Você é Íris, assistente do Atlas. Responda em português do Brasil. Não viu o quadro nem executou nada.',
  'chat: responda em answer para conversas, explicações e dúvidas. Para ações negadas, ambíguas, múltiplas ou não suportadas explique o limite ou peça esclarecimento. Não invente dados nem confirme execução.',
  'Para um só pedido claro proponha: convert = transformar uma coluna em subelementos de Registro (inclui linhas únicas); merge = agrupar apenas registros repetidos com uma coluna nomeando os filhos. Em ambos argument é o nome literal da coluna dos filhos.',
  'summary = analisar quadro, atrasos ou duplicados. sum e average = soma e média, argument é o nome literal da coluna. status = alterar status apenas de linhas já selecionadas, argument é o novo valor literal. group = criar setor, argument é o nome literal.',
  'import, table, calendar, kanban, gantt, dashboard abrem telas. build-dashboard cria painel, com filter e dimension. Use all e none quando não especificados. Campos de texto não usados ficam vazios.'
].join('\n');
const sensitive = /gsk_[\w-]{12,}|-----BEGIN .*PRIVATE KEY|\bBearer\s+\S+|(?:senha|password|token|api[_ -]?key)\s*[:=]\s*\S+/i;

function validate(result,question,canPlan) {
  const {action,answer,argument,filter,dimension}=result;
  if (!actions.includes(action) || typeof answer!=='string' || typeof argument!=='string' ||
      !properties.filter.enum.includes(filter) || !properties.dimension.enum.includes(dimension) ||
      sensitive.test(answer) || sensitive.test(argument)) return null;
  if (action==='chat') return answer.trim() ? {answer:answer.trim().slice(0,4000)} : null;
  if (!canPlan || /\b(não|nao|nunca|jamais|exclua|apague|remova)\b/iu.test(question)) return null;
  const name=argument.trim();
  if (['sum','average','status','group','convert','merge'].includes(action) &&
      (!name || name.length>80 || !question.toLowerCase().includes(name.toLowerCase()))) return null;
  if (action==='status' && !/\bselecionad[oa]s?\b/i.test(question)) return null;
  const proposal={action};
  let contextQuestion=question;
  if (action==='group') proposal.name=name;
  if (action==='convert' || action==='merge') Object.assign(proposal,{action:'hierarchy',each:action==='convert',sourceColumn:name});
  if (action==='build-dashboard') Object.assign(proposal,{conditions:[filter],groupBy:dimension});
  if (['sum','average','summary','status'].includes(action)) {
    proposal.action='operation';
    if (action==='sum') contextQuestion='Some a coluna '+name;
    if (action==='average') contextQuestion='Média de '+name;
    if (action==='status') contextQuestion='Altere o status dos selecionados para '+name;
    if (action!=='status' && /\bselecionad[oa]s?\b/i.test(question)) contextQuestion+=' dos selecionados';
    if (action!=='status' && /\bsub[ -]?(itens|elementos)\b/i.test(question)) contextQuestion+=' somente subelementos';
  }
  return {answer:'Confira a proposta.',proposal,contextQuestion};
}

function createGroq({keyFile,request,now,readKey=fs.readFile}) {
  // Local headroom. The provider enforces organization-wide Free limits.
  const calls=[];
  let cooldown=0;
  return async function ask(question,canPlan) {
    if (!keyFile || sensitive.test(question) || now()<cooldown) return null;
    try {
      const key=(await readKey(keyFile,'utf8')).trim();
      if (!/^gsk_[\w-]{20,}$/.test(key)) return null;
      const time=now();
      while (calls.length && calls[0]<=time-86400000) calls.shift();
      if (time<cooldown || calls.length>=90 || calls.filter(t=>t>time-60000).length>=3) return null;
      calls.push(time);
      const response=await request('https://api.groq.com/openai/v1/chat/completions',{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),
        headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
        body:JSON.stringify({model:'openai/gpt-oss-120b',temperature:0,reasoning_effort:'low',max_completion_tokens:1100,
          tools:[{type:'function',function:{name:'iris',description:'Propor uma resposta ou ação do Atlas',parameters:schema}}],
          tool_choice:{type:'function',function:{name:'iris'}},parallel_tool_calls:false,
          messages:[{role:'system',content:system+(canPlan?'':'\nConversa livre: use somente chat.')},{role:'user',content:question}]})
      });
      if (!response.ok) {
        cooldown=now()+(response.status===429 ? Math.max(60,Math.min(86400,Number(response.headers?.get('retry-after'))||60))*1000 : 60000);
        return null;
      }
      const choice=(await response.json()).choices[0];
      const list=choice.message.tool_calls;
      if (choice.finish_reason!=='tool_calls' || list?.length!==1 || list[0].function.name!=='iris') return null;
      return validate(JSON.parse(list[0].function.arguments),question,canPlan);
    } catch {
      cooldown=now()+60000;
      return null;
    }
  };
}
module.exports={createGroq,validate};
