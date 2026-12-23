'use strict';
const { memoryStore, resolveMemory, grouping, recall } = require('./iris-memory.cjs');
const { readJson, sendJson } = require('./security.cjs');
const docs = require('./help-docs.json');
const {chat} = require('./iris-chat.cjs');
const {createGroq,bindings} = require('./iris-groq.cjs');
const normalize = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
const problem = (message, status = 400) => Object.assign(new Error(message), { status, publicMessage: message });
const answers = {
  senha: 'Na tela de login, clique em Esqueci minha senha. Informe o e-mail da conta, abra a mensagem e digite o código e a nova senha no Atlas. Não envie o código pelo chat.',
  hierarquia: 'Abra o quadro e peça “Agrupe registros repetidos e use Nome POP como subelemento”. Confira a prévia por setor. Registros com filhos ou sem o nome do POP ficam de fora.',
  painel: 'No quadro, clique em + nas visualizações e escolha Painel. Em Configurar, crie um setor e adicione um cartão. Escolha o indicador, os registros e, se necessário, Somente subelementos.',
  formularios: 'Abra Formulários no quadro, escolha o setor e os campos, configure a criação ou edição dos registros e compartilhe o link publicado.',
  importacao: 'No quadro, abra Importar, escolha a planilha ou o KMZ e o setor de destino. Clique em Analisar arquivo. Confira o mapeamento e a prévia antes de confirmar. Para planilhas, Revisar com IA analisa apenas os cabeçalhos.',
};
function command(question) {
  const q = normalize(question);
  if (/[?;]|\s(?:e|ou|depois|nao)\s/.test(q)) return;
  const match = question.match(/^(?:por favor,? |quero que (?:você |voce )?)?(?:crie|criar|adicione|adicionar) (?:um |o )?(?:novo )?(?:setor|grupo) (?:chamado |com o nome )?["“]?([^"”\n]{1,80}?)["”]?[.!]?$/iu);
  if (match && match[1].trim()) return { action: 'group', name: match[1].trim() };
  const view = q.match(/^(?:abra|abrir|mostre|exiba|quero abrir) (?:o |a )?(importador|painel|dashboard|gantt|kanban|tabela|calendario)[.!]?$/);
  if (view) return { action: ({importador:'import',painel:'dashboard',tabela:'table',calendario:'calendar'})[view[1]] || view[1] };
}
// A similaridade propõe um plano de leitura. Os nomes e valores ficam no navegador.
async function planRequest(q, rank) {
  if (/^(como |onde encontro|explique|me ensine|o que |abra |abrir )|\b(nao crie|nao quero|exclua|apague|remova)\b/.test(q)) return null;
  const [[ [goal, confidence] ]] = await rank('goal',[q]);
  const graphic = /\b(painel|dashboard|graficos?|indicadores?|visao|visualizacao)\b/.test(q);
  if (!graphic && (goal !== 'dashboard' || confidence < .59)) {
    return goal === 'operation' && confidence >= .63 ? {action:'operation'} : null;
  }
  const focus = q.replace(/\b(crie|quero|monte|um|uma|dashboard|painel|grafico|com|das|dos|por|setor|grupo|equipe)\b/g,' ').replace(/\s+/g,' ').trim();
  const [[[filter,similarity],[,next]], [[dimension,score]]] = [
    (await rank('condition',[focus || q]))[0],
    (await rank('dimension',[q]))[0],
  ];
  const conditions = [];
  if (/atras|vencid|fora do prazo|estour|prazo (passou|expirou)/.test(q)) conditions.push('late');
  if (/pendente|em aberto|nao concluid|nao finaliz/.test(q)) conditions.push('pending');
  if (/concluid|finalizad|encerrad/.test(q.replace(/nao (concluid|finaliz)\w*/g,''))) conditions.push('completed');
  if (/a vencer|vencem|perto de vencer|vencimento[s]? proxim/.test(q)) conditions.push('warning');
  if (!conditions.length && similarity >= .58 && similarity-next >= .05 && ['late','completed','pending','warning'].includes(filter)) conditions.push(filter);
  if (!conditions.length || /total geral|todas as obras/.test(q)) conditions.push('all');
  const groupBy = /por (status|situacao)/.test(q) ? 'status'
    : /setor|setores|grupo|equipe|onde estao/.test(q) ? 'sector'
    : score >= .60 && ['status','sector'].includes(dimension) ? dimension : 'none';
  return {action:'build-dashboard',conditions,groupBy};
}

function createHelp(database, config, { fetch: request = fetch, now = Date.now, readKey } = {}) {
  const groq=createGroq({keyFile:config?.help?.keyFile,request,now,readKey});
  let pending = 0;
  let chatting = false;
  const limits = new Map();
  async function rank(mode, texts) {
    const response = await request('http://atlas-semantic:8080/rank', {
      method:'POST', redirect:'error', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({mode,texts}), signal:AbortSignal.timeout(9000),
    });
    if (!response.ok) throw Error();
    return response.json();
  }
  async function handle(req, res, session) {
    const uid = session.user.id;
    await database.transaction(async client => {
      const result = await client.query('select public.atlas_v2_is_active_user() as active');
      if (!result.rows[0]?.active) throw problem('Acesso liberado necessário.', 403);
    }, uid);
    const body = await readJson(req,100000);
    const store = body.memory === true ? memoryStore(database,uid,body.boardId) : null;
    if (store && body.mode === 'memory') {
      if (body.history) return sendJson(res,200,{ok:true,...await store.history(body.history)});
      if (body.append) return sendJson(res,200,{ok:true,id:await store.append(body.append.question,body.append.answer)});
      if (body.finish) await store.finish(body.finish.id,body.finish.outcome);
      else if (body.clear) await store.clear(body.clear);
      else if (body.sectionId) await store.confirmed(body.sectionId);
      else throw problem('Operação inválida.');
      return sendJson(res,200,{ok:true});
    }
    const external = body.mode==='assistant' && body.consent==='groq' && body.conversation===true && store;
    if (typeof body.question !== 'string' || !body.question.trim() || body.question.length > 800 || (!external && body.consent !== 'local' && body.consent !== true))
      throw problem('Confirme a consulta local e envie até 800 caracteres.');
    const question = body.question.trim();
    if (/gsk_[a-z0-9_-]{15,}|-----BEGIN .*PRIVATE KEY|\bBearer\s+\S{15,}/i.test(question)) throw problem('Não envie credenciais.');
    const time = now();
    for (const [id,limit] of limits) if (limit.until <= time) limits.delete(id);
    const limit = limits.get(uid) || {until:time+60000,count:0};
    if (pending >= 3 || limit.count >= 15) throw problem('Aguarde um instante antes de tentar novamente.',429);
    limit.count++;
    limits.set(uid,limit);
    const openChat = body.mode==='assistant' && body.conversation===true && store;
    const free = openChat && body.free===true;
    const proposal = !free && body.mode === 'assistant' && command(question);
    if (proposal && !external) return sendJson(res,200,{answer:'Confira a ação antes de confirmar.',proposal});
    pending++;
    try {
      if (body.mode === 'headers') {
        const headers = JSON.parse(question);
        if (!Array.isArray(headers) || !headers.length || headers.length > 100 || headers.some(s=>typeof s!=='string'||!s.trim())) throw problem('Cabeçalhos inválidos.');
        const types = [];
        for (let i=0;i<headers.length;i+=16) {
          const batch = headers.slice(i,i+16);
          const scores = await rank('headers',batch);
          scores.forEach(([[type,score],[,next]],j) => {
            const key = normalize(batch[j]);
            const exact = /^(status|situacao)$/.test(key) ? 'status' : /^(nome|registro)$/.test(key) ? 'name' : /^(grupo|setor)$/.test(key) ? 'group' : key === 'pai' ? 'parent' : null;
            types.push(exact || (['status','name','group','parent'].includes(type) && score >= .70 && score-next >= .08 ? type : 'ignore'));
          });
        }
        return sendJson(res,200,{types});
      }
      const q = normalize(question);
      const memory = store && body.mode==='assistant' ? await store.read() : null;
      if (memory && !free) {
        const reply = await recall(store,question,q) || await resolveMemory(store,memory,q);
        if (reply) return sendJson(res,200,reply);
      }
      const prior = memory?.conversation?.topic;
      if (external) {
        const canPlan=Boolean(!free && body.plan===true && body.boardId);
        const refs=canPlan && body.visible?bindings((await store.history()).turns,body.visible):{};
        const result=await groq(question,canPlan,refs);
        if (result) return sendJson(res,200,{...result,provider:'groq'});
        res.setHeader('X-Atlas-IA','local');
        if (proposal) return sendJson(res,200,{answer:'Confira a ação antes de confirmar.',proposal});
        if (!free && body.browserFallback===true) return sendJson(res,200,{browserFallback:true,answer:''});
      }
      const follow = prior && /^(e |como faco isso|explique melhor|mais detalhes|continue)/.test(q);
      const dashboard = /\b(painel|dashboard|graficos?|indicadores?|visualizacao)\b/.test(q) &&
        /\b(cri\w+|monte|montar|gere|gerar|quero|preciso|faca|fazer|gostaria|mostre|exiba|construa|prepare|elabore)\b/.test(q);
      if (!free && body.mode === 'assistant' && body.plan === true && !follow && (!openChat || dashboard)) {
        const plan = await planRequest(q,rank);
        if (plan?.action==='build-dashboard' && memory) {
          const requested = grouping(q);
          if (requested) plan.groupBy=requested;
          else if (plan.groupBy==='none' && memory.preference) plan.groupBy=memory.preference.groupBy;
        }
        if (plan) return sendJson(res,200,{proposal:plan,answer:'Confira o plano para o quadro aberto.'});
      }
      const manual = /\b(atlas|kmz|importador|formulario|subelemento|gantt|kanban|painel|dashboard|senha|planilha)\b/.test(q)
        && /^(como |onde |me ensine |como faco |qual o passo)/.test(q);
      if (openChat && (free || !manual)) {
        if (chatting) throw problem('A Íris está respondendo a outra conversa. Tente de novo em instantes.',429);
        chatting = true;
        try {
          const {turns} = await store.history();
          await chat(res,request,question,turns);
          return;
        } finally { chatting = false; }
      }
      const [[[topic,score]]] = await rank('help',[follow ? (prior==='dashboard'?'painel':prior)+' '+question.slice(0,750) : question]);
      const key = /painel|dashboard/.test(q) ? 'painel' : /agrup|unific|repetid/.test(q) && /pop|subitem|subelemento/.test(q) ? 'hierarquia' : score >= .46 ? topic : null;
      const resolved = follow && (!key || /^(explique melhor|como faco isso|mais detalhes|continue)/.test(q)) ? (prior==='dashboard'?'painel':prior) : key;
      const doc = docs.find(d=>d.id===resolved);
      if (memory && resolved && (doc || Object.hasOwn(answers,resolved)) && !follow) await store.remember('conversation',{topic:resolved});
      const answer = (follow && doc?.text) || answers[resolved] || doc?.text || 'Não identifiquei a função. Pode dizer em qual tela está e o que quer fazer?';
      return sendJson(res,200,{answer,sources:doc ? [{id:doc.id,title:doc.title}] : []});
    } catch (err) {
      if (err.publicMessage) throw err;
      throw problem('A IA local não respondeu. Tente novamente ou consulte o manual.',503);
    } finally { pending--; }
  }
  return { handle };
}
module.exports = { createHelp };
