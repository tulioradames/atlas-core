'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Readable}=require('node:stream');
const {createGroq,validate}=require('../src/iris-groq.cjs');
const {createHelp}=require('../src/atlas-local.cjs');
const readKey=async()=> 'gsk_'+'x'.repeat(30);
const answer={action:'chat',answer:'Oi',dimension:'none',filter:'all',argument:''};
const ok=()=>Response.json({choices:[{finish_reason:'tool_calls',message:{tool_calls:[
  {function:{name:'iris',arguments:JSON.stringify(answer)}}]}}]});
test('Groq: sem histórico nem dados do quadro; limites locais e pausa',async()=>{
  let n=0,time=0,payload;
  const ask=createGroq({keyFile:'demo',readKey,now:()=>time,request:async(url,opt)=>{
    payload=JSON.parse(opt.body); n++; return n===4 ? new Response(null,{status:429}) : ok();
  }});
  assert.equal(await ask('senha: teste',false),null);
  for(let i=0;i<3;i++) assert.equal((await ask('Olá',false)).answer,'Oi');
  assert.equal(payload.messages.length,2);
  assert.equal(payload.messages[1].content,'Olá');
  assert.equal(await ask('Olá',false),null);
  assert.equal(n,3);
  time+=61000;
  assert.equal(await ask('Olá',false),null);
  assert.equal(await ask('Olá',false),null);
  assert.equal(n,4);
  time+=61000;
  assert.equal((await ask('Olá',false)).answer,'Oi');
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
