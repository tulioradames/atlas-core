'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Readable}=require('node:stream');
const {createGroq,validate}=require('../src/iris-groq.cjs');
const {createHelp}=require('../src/atlas-local.cjs');
const readKey=async()=> 'gsk_'+'x'.repeat(30);
test('planos compostos: restringe escopo, destinos e filtros',()=>{
  const question='Crie 2 grupos Norte e Sul e mova os itens por Região';
  const steps=['Norte','Sul'].map(target=>({op:'move',target,where:[{field:'Região',op:'eq',value:target}]}));
  const check=(steps,q=question)=>validate({action:'plan',steps},q,true);
  assert.equal(check(steps).proposal.steps.length,2);
  assert.equal(check([...steps,{op:'create',name:'Norte',target:'Norte'}]),null);
  assert.equal(check([{op:'create',name:'Obra',target:'Norte'}],'Crie um registro Obra em Norte').proposal.steps[0].op,'create');
  assert.equal(check(steps.slice(1)),null);
  assert.equal(check(steps,question+' selecionados'),null);
  assert.equal(check([{op:'move',target:'Norte'}],'Mova para Norte'),null);
  assert.equal(check([{op:'distribute',by:'Cidade'}]),null);
  assert.equal(check([{op:'distribute',by:'Região'}],'Organize por Região').proposal.steps[0].by,'Região');
  assert.equal(check([{op:'delete',target:'Sul'}]),null);
});
const answer={action:'chat',answer:'Oi',dimension:'none',filter:'all',argument:''};
const ok=()=>Response.json({choices:[{finish_reason:'tool_calls',message:{tool_calls:[
  {function:{name:'iris',arguments:JSON.stringify(answer)}}]}}]});
test('Groq: sem histórico nem dados do quadro; limites locais e pausa',async()=>{
  let n=0,time=0,payload;
  const ask=createGroq({keyFile:'demo',readKey,now:()=>time,request:async(url,opt)=>{
    payload=JSON.parse(opt.body); n++; return n===9 ? new Response(null,{status:429}) : ok();
  }});
  assert.equal(await ask('senha: teste',false),null);
  for(let i=0;i<8;i++) assert.equal((await ask('Olá',true)).answer,'Oi');
  assert.equal(payload.messages.length,2);
  assert.equal(payload.messages[1].content,'Olá');
  assert.equal(await ask('Olá',false),null);
  assert.equal(n,8);
  time+=61000;
  assert.equal(await ask('Olá',false),null);
  assert.equal(await ask('Olá',false),null);
  assert.equal(n,9);
  time+=61000;
  assert.equal((await ask('Olá',true)).answer,'Oi');
});
for (const kind of ['tool-error','wrong-action','bad-json','free']) test('Resposta Groq em texto: '+kind,async()=>{
  const calls=[];
  const ask=createGroq({keyFile:'demo',readKey,now:Date.now,request:async(url,opt)=>{
    const opts=JSON.parse(opt.body);
    calls.push(Boolean(opts.tools));
    if (!opts.tools) {
      if (kind!=='free') assert.equal(opts.response_format.type,'json_object');
      return Response.json({choices:[{finish_reason:'stop',message:{content:kind==='free'?'Nada alterado.':JSON.stringify({action:'chat',answer:'Nada alterado.'})}}]});
    }
    if(kind==='tool-error') return new Response(null,{status:400});
    const args=kind==='bad-json' ? '{' : JSON.stringify({...answer,action:'convert',argument:'Estado'});
    return Response.json({choices:[{finish_reason:'tool_calls',message:{tool_calls:[{function:{name:'iris',arguments:args}}]}}]});
  }});
  assert.deepEqual(await ask('Separar um elemento por Estado',kind!=='free'),{answer:'Nada alterado.'});
  assert.deepEqual(calls,kind==='free'?[false]:[true,false]);
});
test('contexto por quadro: continuação, troca explícita, cancelamento, ambiguidade e privacidade',async()=>{
  const {bindings}=require('../src/iris-groq.cjs');
  const prior={question:'Crie setores por Região',answer:'Quadro\nCriar Centro: mover 0',outcome:'Plano concluído: 1 setor'};
  const visible={fields:['Região','Custo'],groups:['Centro']};
  const refs=bindings([{outcome:null},prior],visible);
  assert.deepEqual(refs,{field:'Região',targets:['Centro']});
  const follow={...prior,question:'Agora distribua pela mesma coluna',answer:'Quadro → mover para setores existentes por Região'};
  assert.equal(bindings([follow,prior],visible).field,'Região');
  assert.deepEqual(bindings([{outcome:'Ação cancelada.'},prior],visible),{});
  assert.equal(bindings([{...prior,question:'Região e Custo'}],visible).field,null);
  assert.deepEqual(bindings([prior],{groups:[],fields:[]}),{field:null,targets:[]});
  const previous={action:'plan',steps:[{op:'distribute',by:'@field',existing:true}]};
  assert.equal(validate(previous,'Distribua por ela',true),null);
  assert.equal(validate({action:'distribute',existing:false,by:'@field'},'Distribua por ela',true,refs).proposal.steps[0].existing,true);
  assert.equal(validate({action:'plan',steps:[{op:'inspect',by:'Custo'}]},'Conte por Custo',true,refs).proposal.steps[0].by,'Custo');
  const payloads=[];
  const ask=createGroq({keyFile:'demo',readKey,now:Date.now,request:async(_,opts)=>{
    payloads.push(opts.body);
    if(payloads.length===1) return new Response(null,{status:400});
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(previous)}}]});
  }});
  const reply=await ask('Agora distribua pela mesma coluna',true,refs);
  assert.equal(reply.proposal.steps[0].by,'Região');
  assert.equal(reply.proposal.steps[0].existing,true);
  assert.equal(payloads.length,2);
  assert.match(JSON.parse(payloads[0]).messages[1].content,/@field/);
  assert.doesNotMatch(payloads.join(''),/Região|Centro|Custo|Plano concluído/);
});
test('a mesma operação direta ou em etapas preserva filtros e bloqueia conflitos',()=>{
  const q='Conte por Cliente com UF igual a SP';
  const where=[{field:'UF',op:'eq',value:'SP'}];
  const step={op:'inspect',by:'Cliente',where};
  const expected=validate({action:'plan',steps:[step]},q,true);
  assert.equal(expected.proposal.steps[0].where[0].value,'SP');
  assert.deepEqual(validate({action:'inspect',by:'Cliente',where},q,true),expected);
  assert.deepEqual(validate({action:'inspect',steps:[step]},q,true),expected);
  assert.equal(validate({action:'inspect',steps:[{op:'move',target:'SP'}]},q,true),null);
  assert.equal(validate({action:'inspect',by:'UF',steps:[step]},q,true),null);
  assert.equal(validate({action:'create',name:'SP',target:'Cliente'},q,true),null);
  assert.equal(validate({action:'inspect',by:'Cliente',where},q,false),null);
});
test('consulta composta: escopo e condições separados, sem ação livre',()=>{
  const q='Compare a média e a soma de Horas por Equipe com Fase igual a Ativa';
  const request={action:'query',metrics:[{op:'average',field:'Horas'},{op:'sum',field:'Horas'}],
    groupBy:['Equipe'],level:'parents',where:[{field:'Fase',op:'eq',value:'Ativa'}]};
  const {query}=validate(request,q,true).proposal;
  assert.deepEqual(query.where,request.where);
  assert.deepEqual(query.metrics,request.metrics);
  assert.equal(validate(request,q,false),null);
  assert.equal(validate({...request,groupBy:['Interno']},q,true),null);
  assert.equal(validate({...request,metrics:[{op:'eval'}]},q,true),null);
  assert.equal(validate({...request,where:[{field:'Fase',op:'eq',value:'Outra'}]},q,true),null);
  assert.equal(validate({action:'derive',argument:'Horas',name:'Carga',value:'20'},'Crie coluna Carga com 10% de Horas',true),null);
});
test('Groq: não executar em conversa livre nem aceitar argumentos inventados',()=>{
  const p={...answer,action:'convert',argument:'Cliente'};
  assert.equal(validate(p,'Cliente',false),null);
  assert.equal(validate(p,'Nome',true),null);
  assert.equal(validate(p,'Não altere Cliente',true),null);
  assert.equal(validate({...p,action:'sql'},'Cliente',true),null);
  assert.equal(validate(p,'Transforme Cliente em filhos',true).proposal.each,true);
});
for (const failure of [401,429,503,'network','malformed']) test('IA local assume: '+failure,async()=>{
  const calls=[];
  const db={transaction:cb=>cb({query:async sql=>({rows:sql.includes('is_active_user')?[{active:true}]:[]})})};
  const api=createHelp(db,{help:{keyFile:'demo'}},{readKey,fetch:async(url,opt)=>{
    calls.push(url);
    if(url.startsWith('https:')){
      if(failure==='network') throw Error();
      return failure==='malformed'?Response.json({}):new Response(null,{status:failure});
    }
    return new Response('data: {"choices":[{"delta":{"content":"reserva"}}]}\n'+'data: [DONE]\n');
  }});
  const req=Readable.from([Buffer.from(JSON.stringify({question:'Bom dia',mode:'assistant',memory:true,conversation:true,free:true,consent:'groq'}))]);
  const output=[];
  const res={once(){},off(){},setHeader(){},writeHead(){},write(data){output.push(data);},end(){}};
  await api.handle(req,res,{user:{id:'demo'}});
  assert.equal(calls.length,2);
  assert.match(calls[1],/^http:\/\/iris/);
  assert.match(output.join(''),/reserva/);
});
