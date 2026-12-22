'use strict';
const invalid = (message,status=400) => Object.assign(new Error(message),{status,publicMessage:message});
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const dimensions = {sector:'setor',status:'status',none:'sem gráfico'};
const conditions = ['late','pending','completed','warning','all'];

function safeText(value,max) {
  if (typeof value !== 'string' || !value.trim() || value.length>max || /\0/.test(value)) throw invalid('Mensagem inválida.');
  return value.replace(/(?:gsk_[\w-]{15,}|Bearer\s+\S+|-----BEGIN .*PRIVATE KEY[\s\S]*|(?:senha|password|token|api[_ -]?key)\s*[:=]\s*\S+)/gi,'[oculto]');
}
function memoryStore(database,uid,boardId) {
  const board = boardId || null;
  if (board && !uuid.test(board)) throw invalid('Quadro inválido.');
  const tx = callback => database.transaction(async client=>{
    if (board) {
      const check = await client.query('select id from public.atlas_v2_boards where id=$1 and ativo',[board]);
      if (!check.rowCount) throw invalid('Quadro indisponível.',403);
    }
    return callback(client);
  },uid);
  const put = (client,kind,payload) => client.query(
    'insert into public.atlas_iris_memory(user_id,board_id,kind,payload) values($1,$2,$3,$4) ' +
    'on conflict(user_id,kind,scope_key) do update set payload=excluded.payload,updated_at=now()',
    [uid,kind==='preference'?null:board,kind,payload]);
  return {
    read:()=>tx(async client=>{
      const {rows} = await client.query(
        "select kind,payload from public.atlas_iris_memory where user_id=$1 and (kind='preference' or board_id is not distinct from $2::uuid) "+
        "order by updated_at desc",[uid,board]);
      return Object.fromEntries(rows.map(row=>[row.kind,row.payload]));
    }),
    append:(question,answer)=>tx(async client=>{
      const {rows}=await client.query('insert into public.atlas_iris_history(user_id,board_id,question,answer) values($1,$2,$3,$4) returning id::text',
        [uid,board,safeText(question,800),safeText(answer,16000)]);
      return rows[0].id;
    }),
    finish:(id,outcome)=>tx(async client=>{
      if (!/^\d{1,19}$/.test(id)) throw invalid('Mensagem inválida.');
      await client.query('update public.atlas_iris_history set outcome=$4 where user_id=$1 and board_id is not distinct from $2::uuid and id=$3 and outcome is null',
        [uid,board,id,safeText(outcome,4000)]);
    }),
    history:({before=null,search='',all=false}={})=>tx(async client=>{
      if ((before!==null && !/^\d{1,19}$/.test(before)) || typeof search!=='string'|| search.length>800) throw invalid('Busca inválida.');
      const {rows}=await client.query(
        "select h.id::text, h.question,h.answer,h.outcome,h.created_at,b.nome as board_name from public.atlas_iris_history h "+
        "left join public.atlas_v2_boards b on b.id=h.board_id where h.user_id=$1 and ($3::boolean or h.board_id is not distinct from $2::uuid) "+
        "and ($4::bigint is null or h.id<$4) and ($5='' or strpos(lower(concat_ws(' ',h.question,h.answer,h.outcome)),lower($5))>0) order by h.id desc limit 16",
        [uid,board,all===true,before,search.trim()]);
      return {turns:rows.slice(0,15),more:rows.length>15};
    }),
    remember:(kind,value)=>tx(client=>put(client,kind,value)),
    clear:kind=>tx(async client=>{
      if (!['conversation','preference','board'].includes(kind)) throw invalid('Memória inválida.');
      const kinds = kind==='board'?['conversation','board']:[kind];
      if (kind!=='preference') await client.query('delete from public.atlas_iris_history where user_id=$1 and board_id is not distinct from $2::uuid',[uid,board]);
      await client.query('delete from public.atlas_iris_memory where user_id=$1 and board_id is not distinct from $2::uuid and kind=any($3::text[])',[uid,kind==='preference'?null:board,kinds]);
    }),
    confirmed:sectionId=>tx(async client=>{
      if (!board || !uuid.test(sectionId)) throw invalid('Seção inválida.');
      const {rows} = await client.query("select configuracoes->'dashboardSections' as sections from public.atlas_v2_boards where id=$1 and ativo",[board]);
      const widgets = rows[0]?.sections?.find(s=>s.id===sectionId)?.widgets;
      if (!widgets?.length) throw invalid('Painel ainda não confirmado.',409);
      const groupBy = widgets.find(w=>['sector','status'].includes(w.breakdown))?.breakdown || 'none';
      const latest = {sectionId,groupBy,conditions:[...new Set(widgets.map(w=>w.condition).filter(c=>conditions.includes(c)))]};
      await put(client,'board',latest);
      await put(client,'conversation',{topic:'dashboard',sectionId});
      if (groupBy!=='none') {
        await client.query("insert into public.atlas_iris_memory(user_id,kind,payload) values($1,'preference',$2) "+
          "on conflict(user_id,kind,scope_key) do update set payload=excluded.payload,updated_at=now() where atlas_iris_memory.payload->>'source'='learned'",
          [uid,{groupBy,source:'learned'}]);
      }
    }),
  };
}

function grouping(q) {
  if (/sem grafico|sem agrupamento/.test(q)) return 'none';
  if (/por (?:cada )?(?:setor|grupo|equipe)|por setores/.test(q)) return 'sector';
  if (/por (?:status|situacao)/.test(q)) return 'status';
}

async function recall(store,question,q) {
  if (/^(?:lembre|guarde|memorize|anote)(?:-se)? (?:de )?que /.test(q) && !grouping(q)) {
    return {answer:'Vou guardar essa informação no histórico da sua conta.'};
  }
  const fact=question.match(/^(?:(?:qual|quem) (?:é |e |era )?(?:o |a )?(?:meu|minha) |(?:você |voce )?(?:se )?lembra (?:do |da |de |sobre )?(?:meu |minha )?)(.{2,100}?)[?.!]*$/iu);
  if (fact && !/ultima pergunta|ultima mensagem/.test(q)) {
    const {turns}=await store.history({search:fact[1],all:true});
    const matches=turns.filter(t=>!t.question.endsWith('?') && t.question.toLowerCase().includes(fact[1].toLowerCase()));
    if (matches.length) return {answer:'Você me disse:\n'+matches.slice(0,3).map(t=>t.question).join('\n'),recall:true};
  }
  if (/^(?:e |agora )(?:so |apenas |somente )?(?:os |dos )?sub[ -]?(?:itens|elementos)[?!. ]*$/.test(q)) {
    const {turns}=await store.history();
    const analysis=turns.find(t=>/^(analise |resuma |liste |quantos |quantas |some |qual a média |calcule )/i.test(t.question));
    if (!analysis) return {answer:'Qual análise você quer fazer nos subelementos?'};
    return {answer:'Vou consultar os subelementos atuais.',proposal:{action:'operation'},contextQuestion:analysis.question.replace(/[?!.]+$/,'')+' somente subelementos'};
  }
  const search=question.match(/^(?:o que (?:eu |nós )?(?:disse|perguntei|falamos|conversamos|comentei)|(?:procure|busque|pesquise) (?:no histórico|nas conversas))\s*(?:sobre\s+)?(.*?)[?.!]*$/iu);
  const previous=/^(?:qual (?:foi|era) (?:a )?(?:minha )?(?:ultima|anterior) (?:mensagem|pergunta)|o que (?:eu )?(?:te )?(?:pedi|perguntei) (?:antes|por ultimo)|resuma (?:a )?(?:nossa )?conversa|historico)/.test(q);
  const calculation=q.match(/^(?:e |agora |e agora )(?:a )?(media|soma)(?:[?!. ]*)$/);
  if (!search && !previous && !calculation) return;
  const {turns}=await store.history({search:search?.[1]||'',all:!!search?.[1]});
  if (calculation) {
    const column=turns.map(t=>t.question.match(/(?:some|soma|média|media|somar)\s+(?:d?a\s+)?(?:coluna\s+)?([^?!.\n]{1,100})[?!.]*$/iu)).find(Boolean);
    if (column) return {answer:'Vou recalcular com os dados atuais.',proposal:{action:'operation'},contextQuestion:(calculation[1]==='media'?'Qual a média de ':'Some a coluna ')+column[1].replace(/^de /i,'')};
    return {answer:'De qual coluna você quer calcular a soma ou a média?'};
  }
  if (!turns.length) return {answer:'Não encontrei essa conversa no histórico disponível.'};
  return {answer:turns.slice(0,previous && /ultima|anterior|antes/.test(q)?1:4).map(t=>
    (t.board_name||'Início')+' · '+t.question+'\n'+(t.outcome||t.answer).slice(0,700)).join('\n\n'),recall:true};
}
async function resolveMemory(store,memory,q) {
  const requested = grouping(q);
  if (/^(prefiro|lembre|memorize|guarde|sempre |quero sempre)/.test(q) && requested) {
    await store.remember('preference',{groupBy:requested,source:'explicit'});
    return {answer:'Preferência salva para os próximos painéis: '+dimensions[requested]+'.'};
  }
  if (/^(o que (voce )?(lembra|sabe)|minhas preferencias|mostre (a |minha )?memoria)/.test(q)) {
    return {answer:'Agrupamento preferido: '+(dimensions[memory.preference?.groupBy]||'não definido')+
      '. Conversa: '+(memory.conversation?.topic==='dashboard'?'painel':memory.conversation?.topic||'sem contexto recente')+
      '. Quadro: '+(memory.board?'último painel confirmado ('+dimensions[memory.board.groupBy]+').':'sem painel memorizado.')};
  }
  if (/^(agora |e |tambem |nesse painel|neste painel|no ultimo painel|no painel anterior|adicione um grafico|separe por)/.test(q) &&
      (requested || /grafico/.test(q)) && !/novo painel|novo dashboard/.test(q)) {
    const sectionId = /ultimo painel|painel anterior/.test(q) ? memory.board?.sectionId : memory.conversation?.sectionId;
    if (!sectionId) return {answer:'Não há painel recente nesta conversa. Peça “No último painel, separe por setor” ou crie um painel.'};
    return {answer:'Revise a alteração.',proposal:{action:'refine-dashboard',sectionId,groupBy:requested||memory.preference?.groupBy||'sector'}};
  }
  return null;
}
module.exports={memoryStore,resolveMemory,grouping,recall};
