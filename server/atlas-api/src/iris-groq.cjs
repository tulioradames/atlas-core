'use strict';
const fs = require('node:fs/promises');

const actions = ['query','derive','plan','chat','convert','merge','summary','sum','average','status','group','import',
  'table','calendar','kanban','gantt','dashboard','build-dashboard'];
const properties = {
  action:{type:'string',enum:actions}, answer:{type:'string'}, argument:{type:'string'},
  filter:{type:'string',enum:['all','late','pending','completed','warning']},
  dimension:{type:'string',enum:['none','sector','status']}
};
const stepFields={
  op:{type:'string',enum:['ensure','create','move','distribute','catalog','inspect']},
  existing:{type:'boolean'},
  target:{type:'string'}, name:{type:'string'}, by:{type:'string'},
  scope:{type:'string',enum:['all','selected']},
  where:{type:'array',items:{type:'object',properties:{
    field:{type:'string'},op:{type:'string',enum:['eq','contains','gt','lt','empty']},value:{type:'string'}
  },required:['field','op','value'],additionalProperties:false}}
};
const projection={
  value:{type:'string'},
  metrics:{type:'array',items:{type:'object',properties:{
    op:{type:'string',enum:['count','sum','average','median','min','max','distinct']},field:{type:'string'}
  },required:['op'],additionalProperties:false}},
  groupBy:{type:'array',items:{type:'string'}},
  level:{type:'string',enum:['parents','children','all']},
  sortField:{type:'string'},direction:{type:'string',enum:['asc','desc']},limit:{type:'integer'}
};
const schema = {type:'object',properties:{...properties,...stepFields,...projection,
  action:{type:'string',enum:[...actions,...stepFields.op.enum]},steps:{type:'array',items:{
  type:'object',properties:stepFields,required:['op'],additionalProperties:false
}}},required:['action'],additionalProperties:false};
const system = [
  'Você é Íris, assistente do Atlas. Responda em português do Brasil. Não viu o quadro nem executou nada.',
  'Separar um registro existente em vários não é convert nem merge. Para isso use chat e explique que não há essa ação automática.',
  'chat: responda em answer para dúvidas, negações, ações ambíguas ou não suportadas. Não invente dados nem confirme execução. O Atlas consulta o quadro localmente. Não peça as linhas ao usuário.',
  'Para organizar o quadro, inclusive pedidos compostos, use action plan com steps. Execute o pedido inteiro ou peça esclarecimento. Nunca omita etapas. Grupos e setores são sinônimos.',
  'ensure: target é nome do setor a criar ou reutilizar. create: name é nome do novo registro e target setor. move: target é destino (cria se faltar); where é lista de condições simultâneas {field:coluna,op:eq/contains/gt/lt/empty,value:valor}. Campos especiais Registro e Setor. scope all ou selected. Sem filtro só se explicitamente solicitado. Filhos acompanham pais.',
  'Separe intenção, fonte, filtros e destino. Nunca confunda criar setores com mover linhas. Para criar apenas setores: ensure para cada nome explícito ou catalog com by para um setor por valor da coluna, sem mover. Para criar E mover por categorias enumeradas: move por categoria com filtro eq.',
  'Para encaminhar cada registro ao destino correspondente ao valor de uma coluna, sem enumerar categorias: uma única etapa distribute, by é o título literal da coluna, sem target, where opcional. existing=true se forem destinos existentes, anteriores ou se só pediu mover. existing=false se também quiser criar destinos. Não invente valores nem use marcadores genéricos.',
  'Para QUALQUER pergunta sobre dados use action query, não chat. Nunca afirme resultados. O Atlas executa consultas no quadro. Retorne os campos diretamente, sem steps. Declare metrics (op e field), groupBy (lista de colunas), where (filtros simultâneos), level (parents, children, all). Registro significa nome do item, Setor significa grupo. Use nomes literais e preserve todas as restrições, inclusive filtros implícitos. Para valor zero use 0.',
  'Para incluir filhos junto dos pais use all; excluir filhos = parents; apenas filhos = children. Totais e médias sem nível: all. Contagens por padrão: parents. Use count para existência e contagens, distinct para valores distintos. Para ranking indique sortField, direction e limit e não invente colunas. Se faltar a coluna numérica, omita field para o Atlas resolver. Para duplicados use count por Registro. Nunca entregue um resultado em texto.',
  'derive = criar coluna calculada percentual. name é o título solicitado, argument a coluna de origem, value o percentual numérico antes de %. Não invente constantes ou fórmulas. Não há serviço de agendamento: explique o limite se o usuário pedir agendar, não abra o calendário.',
  'Para um só pedido claro proponha: convert = transformar uma coluna em subelementos de Registro (inclui linhas únicas); merge = agrupar apenas registros repetidos com uma coluna nomeando os filhos. Em ambos argument é o nome literal da coluna dos filhos.',
  'summary = resumo geral do quadro. status = alterar status apenas de linhas já selecionadas, argument é o novo valor literal. group = criar setor, argument é o nome literal.',
  'import, table, calendar, kanban, gantt, dashboard abrem telas. build-dashboard cria painel, com filter e dimension. Use all e none quando não especificados. Campos de texto não usados ficam vazios.'
].join('\n');
const sensitive = /gsk_[\w-]{12,}|-----BEGIN .*PRIVATE KEY|\bBearer\s+\S+|(?:senha|password|token|api[_ -]?key)\s*[:=]\s*\S+/i;

function wantsNewRecords(question) {
  return /\b(?:cri\w*|adicion\w*|inclu\w*|insir\w*|cadast\w*)\s+(?:(?:um|uma|uns|umas|o|a|os|as|novos?|novas?|\d+)\s+)*(?:registro[s]?|item|itens|elementos?|linhas?)\b/iu.test(question);
}

function planSchema(question,refs) {
  const limited=structuredClone(schema);
  const fields=limited.properties.steps.items.properties;
  if (!wantsNewRecords(question)) fields.op.enum=stepFields.op.enum.filter(op=>op!=='create');
  limited.properties.action.enum=[...actions,...fields.op.enum];
  if (refs.field) fields.by.description='Use exatamente @field para a coluna anterior. Para outra coluna copie seu título da pergunta.';
  if (refs.targets?.length===1) fields.target.description='Use @target para o destino anterior.';
  return limited;
}

// Only opaque roles go to the model. Resolve them against current visible labels on Atlas.
function bindings(turns,visible) {
  const prior=turns.find(t=>t.outcome);
  if (!prior || !/^Plano concluído:/.test(prior.outcome)) return {};
  const norm=s=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase();
  const names=list=>Array.isArray(list)?list.filter(v=>typeof v==='string' && v.trim() && v.length<=120 && !sensitive.test(v)):[];
  const mentioned=' '+norm(prior.question).replace(/[^\p{L}\d]+/gu,' ')+' ';
  const fields=names(visible?.fields).filter(f=>mentioned.includes(' '+norm(f).replace(/[^\p{L}\d]+/gu,' ')+' '));
  // A follow-up need not repeat a label. Prefer the field actually used in the confirmed preview.
  const used=names(visible?.fields).filter(f=>prior.answer.split('\n').some(line=>
    /^(Quadro|Seleção) .* → |^(Quadro|Seleção) → /.test(line) && norm(line).endsWith(' por '+norm(f))));
  const destinations=prior.answer.split('\n').map(line=>line.match(/^(?:Criar|Usar) (.+?): mover \d+/)?.[1]).filter(Boolean);
  const targets=names(visible?.groups).filter(g=>destinations.includes(g));
  const candidates=used.length?used:fields;
  return {field:candidates.length===1?candidates[0]:null,targets:targets.length===destinations.length?targets:[]};
}

// A single operation and a list of operations share the same validation path.
function normalizeEnvelope(result) {
  if (!result || typeof result!=='object') return null;
  const direct=stepFields.op.enum.includes(result.action);
  if (!direct && result.action!=='plan') return result.steps?.length?null:result;
  const op=direct?result.action:result.op;
  if (direct && result.op && result.op!==op) return null;
  const supplied=Object.keys(stepFields).filter(k=>k!=='op' && result[k]!=null && result[k]!=='');
  if (!result.steps?.length) {
    if (!op) return null;
    return {action:'plan',steps:[{...result,op}]};
  }
  if (!Array.isArray(result.steps)) return null;
  const steps=[];
  for (const entry of result.steps) {
    if (!entry || (op && entry.op && entry.op!==op)) return null;
    const step={...entry,op:entry.op||op};
    for (const k of supplied) {
      if (step[k]!=null && JSON.stringify(step[k])!==JSON.stringify(result[k])) return null;
      step[k]=result[k];
    }
    steps.push(step);
  }
  return {action:'plan',steps};
}

function validateRead(result,question,refs) {
  const norm=s=>String(s??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim();
  const label=s=>{
    if (s==='@field' && refs.field) return refs.field;
    if (typeof s!=='string'||!s.trim()||s.length>120||sensitive.test(s)) return null;
    if (/^(registro|nome|setor|status)$/i.test(s)) return s;
    return norm(question).includes(norm(s))?s.trim():null;
  };
  const {metrics=[],groupBy=[],where=[],level,limit,sortField,direction}=result;
  if (![metrics,groupBy,where].every(Array.isArray)||metrics.length>5||groupBy.length>3||where.length>8||
      (level&&!projection.level.enum.includes(level))||(limit!=null&&(!Number.isInteger(limit)||limit<1||limit>100))||
      (direction&&!projection.direction.enum.includes(direction))||(sortField&&!label(sortField))) return null;
  const query={metrics:[],groupBy:[],where:[],level,limit,sortField:label(sortField),direction};
  for (const metric of metrics) {
    if (!projection.metrics.items.properties.op.enum.includes(metric?.op)||(metric.field&&!label(metric.field))) return null;
    query.metrics.push({op:metric.op,field:label(metric.field)});
  }
  for (const field of groupBy) {
    if (!label(field)) return null;
    query.groupBy.push(label(field));
  }
  for (const t of where) {
    if (!label(t?.field)||!['eq','ne','contains','gt','gte','lt','lte','empty','filled'].includes(t.op)) return null;
    const value=['empty','filled'].includes(t.op)?'':String(t.value??'').trim();
    if (value && (!norm(question).includes(norm(value)) && !(value==='0'&&/\bzero\b/.test(norm(question))))) return null;
    query.where.push({field:label(t.field),op:t.op,value});
  }
  return {answer:'Consultando o quadro.',proposal:{action:'query',query}};
}

function validate(result,question,canPlan,refs={}) {
  result=normalizeEnvelope(result);
  if (!result) return null;
  const {action,answer='',argument='',filter='all',dimension='none'}=result;
  if (!actions.includes(action) || typeof answer!=='string' || typeof argument!=='string' ||
      !properties.filter.enum.includes(filter) || !properties.dimension.enum.includes(dimension) ||
      sensitive.test(answer) || sensitive.test(argument)) return null;
  if (action==='chat') return answer.trim() ? {answer:answer.trim().slice(0,4000)} : null;
  if (action==='query') return canPlan?validateRead(result,question,refs):null;
  if (['convert','merge'].includes(action) && /\b(separ\w*|divid\w*|desagrup\w*|desmembr\w*)\b/i.test(question)) return null;
  if (!canPlan || /\b(não|nao|nunca|jamais|exclua|apague|remova)\b/iu.test(question)) return null;
  if (action==='derive') {
    const name=result.name?.trim(), percent=question.match(/(\d+(?:[.,]\d+)?)\s*%/);
    if (!name || name.length>80 || !argument.trim() || !percent || !/coluna|campo/i.test(question) ||
        !question.toLowerCase().includes(name.toLowerCase()) || !question.toLowerCase().includes(argument.toLowerCase()) ||
        !/^\d+(?:[.,]\d+)?$/.test(result.value) || Number(String(result.value).replace(',','.'))!==Number(percent[1].replace(',','.'))) return null;
    return {answer:'Confira a fórmula.',proposal:{action,name,source:argument,percent:Number(percent[1].replace(',','.'))}};
  }
  if (action==='plan') {
    const {steps}=result;
    if (!Array.isArray(steps) || !steps.length || steps.length>24) return null;
    const literal=s=>typeof s==='string' && s.trim() && s.length<=120 && !sensitive.test(s) &&
      question.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().includes(s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase());
    const safe=[];
    const field=s=>s==='@field'?refs.field:literal(s)?s:null;
    for (const step of steps) {
      const {op,name='',scope='all',where=[]}=step||{};
      const dynamic=['distribute','catalog','inspect'].includes(op);
      const by=dynamic?field(step.by):'';
      const target=step.target==='@target' && refs.targets?.length===1 ? refs.targets[0] :
        literal(step.target)?step.target.trim():'';
      if (!stepFields.op.enum.includes(op) || !stepFields.scope.enum.includes(scope) ||
          !Array.isArray(where) || where.length>6 || (dynamic ? !by : !target) ||
          (dynamic && step.target?.trim()) || (step.existing!=null && typeof step.existing!=='boolean') ||
          (op==='create' && (!wantsNewRecords(question) || !literal(name))) || (scope==='selected' && !/selecionad/i.test(question)) ||
          (['create','ensure'].includes(op) && where.length) ||
          (op==='move' && scope==='all' && !where.length && !/\b(todos|todas|tudo)\b/i.test(question))) return null;
      const conditions=[];
      for (const test of where) {
        if (!test || !(field(test.field) || /^(Registro|Setor|Status)$/i.test(test.field)) ||
            !stepFields.where.items.properties.op.enum.includes(test.op) || (test.op!=='empty' && !literal(test.value))) return null;
        conditions.push({field:field(test.field)||test.field,op:test.op,value:test.op==='empty'?'':test.value});
      }
      // An implicit follow-up may reuse previous destinations, never silently extend them.
      const expand=/\b(?:cri\w*|adicion\w*|nov[oa]s?|ger\w*|mont\w*)\b/i.test(question);
      const reuse=op==='distribute' && (step.existing===true || (refs.targets?.length && !expand));
      safe.push({op,scope,where:conditions,target:dynamic?'':target,name:op==='create'?name.trim():'',by:by.trim(),
        ...(reuse?{existing:true}:{}),...(step.target==='@target'?{existing:true}:{})});
    }
    const count=question.match(/\b(\d+)\s+(?:grupos|setores)\b/i);
    if (count && (safe.some(s=>s.op==='distribute') ||
        new Set(safe.map(s=>s.target.toLowerCase())).size!==Number(count[1]))) return null;
    if (/\bselecionad/i.test(question) && safe.some(s=>!['create','ensure'].includes(s.op) && s.scope!=='selected')) return null;
    if (safe.some(s=>s.op==='inspect') && safe.some(s=>s.op!=='inspect')) return null;
    return {proposal:{action:'plan',steps:safe},answer:'Confira o plano.'};
  }
  const fromContext=argument==='@field' && refs.field && ['sum','average','convert','merge'].includes(action);
  const name=fromContext?refs.field:argument.trim();
  if (['sum','average','status','group','convert','merge'].includes(action) &&
      (!name || name.length>80 || (!fromContext && !question.toLowerCase().includes(name.toLowerCase())))) return null;
  if (action==='status' && !/\bselecionad[oa]s?\b/i.test(question)) return null;
  const proposal={action};
  let contextQuestion=question;
  if (action==='group') proposal.name=name;
  if (action==='convert' || action==='merge') Object.assign(proposal,{action:'hierarchy',each:action==='convert',sourceColumn:name});
  if (action==='build-dashboard') Object.assign(proposal,{conditions:[filter],groupBy:dimension});
  if (['sum','average'].includes(action)) return validateRead({...result,metrics:[{op:action,field:argument}]},question,refs);
  if (['summary','status'].includes(action)) {
    proposal.action='operation';
    if (action==='status') contextQuestion='Altere o status dos selecionados para '+name;
    if (action!=='status' && /\bselecionad[oa]s?\b/i.test(question)) contextQuestion+=' dos selecionados';
  }
  return {answer:'Confira a proposta.',proposal,contextQuestion};
}

function createGroq({keyFile,request,now,readKey=fs.readFile}) {
  // Local headroom. The provider enforces organization-wide Free limits.
  const calls=[];
  let cooldown=0;
  return async function ask(question,canPlan,refs={}) {
    if (!keyFile || sensitive.test(question) || now()<cooldown) return null;
    try {
      const key=(await readKey(keyFile,'utf8')).trim();
      if (!/^gsk_[\w-]{20,}$/.test(key)) return null;
      const time=now();
      while (calls.length && calls[0]<=time-86400000) calls.shift();
      const hints=[
        refs.field?'@field representa a coluna da última operação confirmada. Use em by, field ou argument quando a referência for implícita.':'',
        refs.targets?.length?'Já existem setores da última operação. Para encaminhar itens a eles por coluna use distribute com existing=true.':'',
        refs.targets?.length===1?'@target representa o único destino anterior.':''
      ].filter(Boolean).join('\n');
      const parameters=planSchema(question,refs);
      const context=[
        refs.field?'A coluna da última operação se chama @field. Esse é o nome exato da coluna.':'',
        refs.targets?.length===1?'O setor da última operação se chama @target. Esse é o nome exato do setor.':''
      ].filter(Boolean).join(' ');
      const send=async (withTools,repair=false) => {
        const at=now();
        if (at<cooldown || calls.length>=90 || calls.filter(t=>t>at-60000).length>=8) return null;
        calls.push(at);
        const response=await request('https://api.groq.com/openai/v1/chat/completions',{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(20000),
        headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
        body:JSON.stringify({model:'openai/gpt-oss-120b',temperature:0,reasoning_effort:'low',max_completion_tokens:withTools?2400:1100,
          ...(repair ? {response_format:{type:'json_object'}} : withTools ? {
            tools:[{type:'function',function:{name:'iris',description:'Propor uma resposta ou ação do Atlas',parameters}}],
            tool_choice:{type:'function',function:{name:'iris'}},parallel_tool_calls:false
          } : {}),
          messages:[{role:'system',content:withTools ? system+'\n'+hints+
            (repair?'\nGere somente um objeto JSON válido diretamente neste esquema: '+JSON.stringify(parameters)+
              '\nA proposta anterior falhou. Preserve todas as etapas, filtros e seleção. Use apenas nomes literais da pergunta ou referências fornecidas. Não use placeholders. Se faltar um dado, pergunte somente por ele com action chat.':'')+
            (wantsNewRecords(question)?'':'\nNão crie registros. Para criar setores use ensure ou move, nunca create.') :
            'Você é Íris do Atlas. Responda em português brasileiro, em texto simples. Você não vê o quadro e não pode executar ações nesta resposta. Se pedirem alterações, explique a limitação, peça esclarecimento e não invente funções, dados nem resultados.'},
            {role:'user',content:withTools && context?question+' (No quadro atual: '+context+' Use apenas para referências implícitas.)':question}]})
        });
        if (!response.ok) {
          if (withTools && response.status===400) return {repair:true};
          const retry=Number(response.headers?.get('retry-after'));
          const wait=response.status===429 ? Math.max(1,Math.min(86400,retry||60)) : 30;
          cooldown=Math.max(cooldown,now()+wait*1000);
          return null;
        }
        const choice=(await response.json()).choices?.[0];
        if (choice?.finish_reason==='stop') {
          const text=choice.message?.content;
          if (repair) {
            try { return validate(JSON.parse(text),question,canPlan,refs) || {repair:true}; }
            catch { return {repair:true}; }
          }
          if (withTools) return {repair:true};
          return typeof text==='string' && text.trim() && !sensitive.test(text)
            ? {answer:text.trim().slice(0,4000)} : null;
        }
        if (!withTools) return null;
        const list=choice?.message?.tool_calls;
        if (choice?.finish_reason==='tool_calls' && list?.length===1 && list[0]?.function?.name==='iris') {
          try {
            const proposed=JSON.parse(list[0].function.arguments);
            const result=validate(proposed,question,canPlan,refs);
            if (result) return result;
            if (proposed?.action==='plan') return {repair:true};
          } catch { /* Retry with JSON and the same capability limits. */ }
        }
        return {repair:true};
      };
      let result=await send(Boolean(canPlan));
      if (result?.repair) {
        result=await send(true,true);
        if (result?.repair || !result)
          return {answer:'Não apliquei alterações. Qual campo ou destino do quadro devo usar como referência?'+
            (refs.field?' A última coluna identificada foi “'+refs.field+'”.':'')};
      }
      return result;
    } catch {
      cooldown=Math.max(cooldown,now()+10000);
      return null;
    }
  };
}
module.exports={createGroq,validate,bindings};
