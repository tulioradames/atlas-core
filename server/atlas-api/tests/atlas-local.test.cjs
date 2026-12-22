const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { createHelp } = require('../src/atlas-local.cjs');
const session = { user: { id: 'demo' } };
async function ask(question, fetch, active = true, mode = 'assistant') {
  const db = { transaction: cb => cb({ query: async () => ({rows:[{active}]}) }) };
  const api = createHelp(db, {}, { fetch });
  const req = Readable.from([Buffer.from(JSON.stringify({question,mode,consent:'local',history:['privado']}))]);
  const res = { setHeader(){}, writeHead(){}, end(data){this.data=JSON.parse(data);} };
  await api.handle(req,res,session);
  return res.data;
}
test('Atlas IA: sem histórico, apenas rede interna, sem fallback externo', async () => {
  const urls = [];
  const request = async (url,opts) => {
    urls.push(url);
    assert.deepEqual(JSON.parse(opts.body), {mode:'help',texts:['Como agrupar os POPs?']});
    return {ok:true,json:async()=>[[['quadros',0.56]]]};
  };
  assert.match((await ask('Como agrupar os POPs?',request)).answer,/Nome POP/);
  await assert.rejects(ask('Como agrupar os POPs?',async url=>{urls.push(url);throw Error();}),{status:503});
  assert.deepEqual(urls,Array(2).fill('http://atlas-semantic:8080/rank'));
});
test('Atlas IA: proposta explícita, sem alterações e com conta ativa',async()=>{
  await assert.rejects(ask('Crie um setor chamado Testes',null,false),{status:403});
  assert.deepEqual((await ask('Crie um setor chamado Testes',null)).proposal,{action:'group',name:'Testes'});
  const answer=await ask('Não crie um setor',async()=>({ok:true,json:async()=>[[['quadros',0.2]]]}));
  assert.equal(answer.proposal,undefined);
});
