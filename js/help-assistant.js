(function () {
  'use strict';
  const trigger = document.getElementById('atlas-help-toggle');
  if (!trigger) return;
  const panel = document.createElement('aside');
  panel.id = 'atlas-help'; panel.hidden = true;
  panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-label', 'Íris, IA do Atlas');
  panel.innerHTML = '<header><strong><i data-lucide="bot" aria-hidden="true"></i>Íris <small>IA do Atlas</small></strong><button type="button" aria-label="Fechar Íris" title="Fechar"><i data-lucide="x"></i></button></header><div class="atlas-help-messages" role="log" aria-live="polite"></div><form><label class="atlas-help-consent"><input type="checkbox">Consultar a IA local do Atlas. Não inclua senhas.</label><label for="atlas-help-question">Sua pergunta</label><div><input id="atlas-help-question" maxlength="800" required autocomplete="off" placeholder="Como importar uma planilha?"><button type="submit" aria-label="Enviar pergunta" title="Enviar pergunta"><i data-lucide="send"></i></button></div><small role="status"></small></form><footer><a href="manual.html" target="_blank" rel="noopener">Manual completo</a><button type="button" class="atlas-help-clear" title="Limpar conversa" aria-label="Limpar conversa"><i data-lucide="trash-2"></i></button></footer>';
  document.body.append(panel);
  const log = panel.querySelector('[role=log]'), input = panel.querySelector('#atlas-help-question');
  const consent = panel.querySelector('[type=checkbox]'), status = panel.querySelector('[role=status]');
  let options, lastScope, controller = null, generation = 0;
  const erase = panel.querySelector('.atlas-help-clear');
  const mode = document.createElement('select');
  mode.setAttribute('aria-label','Modo da Íris');
  mode.add(new Option('Groq + local','groq'));
  mode.add(new Option('Groq · conversa','groq-free'));
  mode.add(new Option('Somente local','auto'));
  mode.add(new Option('Local · conversa','free'));
  const externalMode=()=>mode.value.startsWith('groq');
  function updateConsent() {
    consent.checked=false;
    consent.parentElement.lastChild.textContent=externalMode()
      ? ' Autorizo enviar cada pergunta à Groq, com IA local de reserva. Não inclua dados confidenciais.'
      : ' Consultar a IA local do Atlas. Não inclua senhas.';
  }
  function resetProvider() {
    mode.value='groq';
    updateConsent();
  }
  resetProvider();
  let usingGroq=true;
  mode.onchange=()=>{
    if (usingGroq!==externalMode()) updateConsent();
    usingGroq=externalMode();
  };
  panel.querySelector('label[for=atlas-help-question]').append(mode);
  const cancelReply = document.createElement('button');
  cancelReply.type = 'button';
  cancelReply.title = 'Interromper resposta';
  cancelReply.setAttribute('aria-label',cancelReply.title);
  cancelReply.innerHTML = '<i data-lucide="square"></i>';
  cancelReply.hidden = true;
  cancelReply.onclick = () => controller?.abort('cancel');
  panel.querySelector('[type=submit]').after(cancelReply);
  async function streamReply(response,turn,onDone) {
    let pending = '', text = '', block;
    const reader=response.body.pipeThrough(new TextDecoderStream()).getReader();
    status.textContent='A Íris está preparando a resposta no servidor local…';
    for (;;) {
      const part=await reader.read();
      if (turn !== generation) return;
      if (part.done) throw new Error('A conexão foi interrompida.');
      pending+=part.value;
      const lines=pending.split('\n');
      pending=lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        const event=JSON.parse(line);
        if(event.error) throw new Error(event.error);
        if(event.done) { if (block) onDone(block.parentElement); return text; }
        if(!event.text) continue;
        status.textContent='';
        block ||= message('').firstElementChild;
        text+=event.text;
        block.textContent=text;
        log.scrollTop=log.scrollHeight;
      }
    }
  }
  const archive = document.createElement('section');
  archive.hidden = true;
  archive.className = 'atlas-help-archive';
  archive.innerHTML = '<div><input type="search" maxlength="120" placeholder="Buscar em todos os quadros" aria-label="Buscar no histórico"><button title="Buscar" aria-label="Buscar"><i data-lucide="search"></i></button></div><div role="list"></div><button hidden>Ver anteriores</button>';
  log.before(archive);
  const toggle = document.createElement('button');
  toggle.innerHTML = '<i data-lucide="history"></i>';
  toggle.title = 'Histórico de conversas';
  toggle.setAttribute('aria-label',toggle.title);
  panel.querySelector('header strong').after(toggle);
  const search = archive.querySelector('input'), results = archive.querySelector('[role=list]'), more = archive.lastElementChild;
  let cursor, page = 0;
  function showHistory(open) {
    page++;
    archive.hidden = !open;
    toggle.setAttribute('aria-pressed',String(open));
    log.hidden = panel.querySelector('form').hidden = open;
    results.replaceChildren();
    search.value = '';
    if (open) { search.focus(); loadHistory(); }
  }
  async function loadHistory(older=false) {
    const request = ++page;
    more.hidden = true;
    if (!older) { results.replaceChildren(); cursor = null; }
    try {
      const {turns,more:hasMore} = await memory({history:{before:cursor,search:search.value,all:true}});
      if (request !== page) return;
      for (const t of turns) {
        const row = document.createElement('article');
        row.setAttribute('role','listitem');
        const date = document.createElement('small'), title = document.createElement('strong'), reply = document.createElement('p');
        date.textContent = (t.board_name || 'Início')+' · '+new Date(t.created_at).toLocaleString('pt-BR');
        title.textContent = t.question;
        reply.textContent = [t.answer,t.outcome].filter(Boolean).join('\n');
        row.append(date,title,reply); results.append(row); cursor = t.id;
      }
      if (!results.children.length) results.textContent = 'Nenhuma conversa encontrada.';
      more.hidden = !hasMore;
    } catch { if (request === page) results.textContent = 'Não foi possível consultar o histórico.'; }
  }
  toggle.onclick = () => showHistory(archive.hidden);
  search.onkeydown = e => { if (e.key === 'Enter') loadHistory(); };
  search.oninput = () => { page++; more.hidden=true; };
  search.nextElementSibling.onclick = () => loadHistory();
  more.onclick = () => loadHistory(true);
  const scope = document.createElement('select');
  scope.setAttribute('aria-label','Memória para apagar');
  scope.add(new Option('Conversa','conversation'));
  scope.add(new Option('Preferências','preference'));
  scope.add(new Option('Quadro e conversa','board'));
  erase.before(scope);
  erase.title = 'Apagar memória escolhida';
  erase.setAttribute('aria-label',erase.title);
  async function memory(payload) {
    const token = options?.getToken();
    if (!token) throw new Error();
    const response = await fetch('/atlas-api/v1/help/ask',{
      method:'POST', cache:'no-store', signal:AbortSignal.timeout(10000),
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify({mode:'memory',memory:true,boardId:options.boardId?.(),...payload})
    });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error();
    return data;
  }
  function checkScope() {
    const key = options?.boardId?.() || null;
    if (key === lastScope) return;
    lastScope = key;
    scope.value = 'conversation';
    scope.options[2].disabled = !key;
    input.value = '';
    clear();
  }
  const icons = () => window.lucide?.createIcons();
  function message(text, user) {
    const block = document.createElement('div'); block.className = user ? 'atlas-help-user' : 'atlas-help-answer';
    const p = document.createElement('p'); p.textContent = text; block.append(p); log.append(block);
    while (log.children.length > 30) log.firstElementChild.remove();
    log.scrollTop = log.scrollHeight; return block;
  }
  function welcome() { message('Olá, sou a Íris. Salvo suas conversas no servidor do Atlas. Consulte o histórico ou pergunte “O que conversamos sobre importação?”. Não envie senhas.'); }
  function close() { panel.hidden = true; trigger.setAttribute('aria-expanded', 'false'); trigger.focus(); }
  function clear() {
    lessons.clear();
    showHistory(false);
    generation++; controller?.abort(); controller = null; log.replaceChildren(); status.textContent = '';
    panel.querySelector('[type=submit]').disabled = false;
    panel.querySelector('[type=submit]').hidden = false;
    cancelReply.hidden = true; welcome();
  }
  window.AtlasHelp = {
    start(value) { options = value; checkScope(); },
    checkScope,
    stop() { options = null; clear(); resetProvider(); usingGroq=true; panel.hidden = true; trigger.setAttribute('aria-expanded', 'false'); input.value = ''; },
  };
  trigger.addEventListener('click', () => {
    panel.hidden = !panel.hidden; trigger.setAttribute('aria-expanded', String(!panel.hidden));
    if (!panel.hidden) { if (!log.children.length) welcome(); icons(); input.focus(); }
  });
  panel.querySelector('header button:last-child').addEventListener('click', close);
  erase.onclick = async () => {
    const kind = scope.value, turn = generation;
    if (controller || !confirm('Apagar da memória da Íris: '+scope.selectedOptions[0].text+(kind==='preference'?'':lastScope?' do quadro aberto':' do Início')+'? Os painéis serão mantidos.')) return;
    erase.disabled = true;
    try {
      await memory({clear:kind});
      if (turn !== generation) return;
      if (kind !== 'preference') clear();
      status.textContent = 'Memória apagada.';
      input.focus();
    } catch { if (turn === generation) status.textContent = 'Não foi possível apagar a memória.'; }
    finally { erase.disabled = false; }
  };
  panel.addEventListener('keydown', event => { if (event.key === 'Escape') { event.stopPropagation(); close(); } });
  // Classificador por vizinhos com trigramas: aceita flexões e pequenos erros de digitação.
  function features(text) {
    const grams = new Set();
    for (const word of text.replace(/sub[ -]+/g,'sub').match(/[a-z]{3,}/g) || []) {
      const token = '^' + word + '$';
      for (let i=0; i+3<=token.length; i++) grams.add(token.slice(i,i+3));
    }
    return grams;
  }
  const examples = Object.entries({
    hierarchy: [
      'deixe uma linha por cidade e os pontos como filhos',
      'cada cidade vira pai e cada pop vira filho',
      'coloque os pops embaixo de cada cidade sem repetir a cidade',
      'um registro por municipio com as unidades como subitens',
      'organize os registros iguais em uma arvore com subelementos',
      'transforme as linhas repetidas em subitens do mesmo registro',
      'combine nomes iguais e use a coluna como subitem',
      'quero os clientes como pais e os contratos como filhos',
      'agrupe por registro e coloque os nomes abaixo como subitens',
      'separe os filhos por cidade e junte os nomes repetidos'
    ],
    operation: [
      'me mostra os registros duplicados', 'tem alguma linha repetida no quadro',
      'me diz quantos itens estao atrasados', 'quais obras estao vencidas',
      'faz um resumo do quadro', 'me da uma analise dos itens selecionados',
      'quanto da a soma da coluna', 'me diga a media dos valores selecionados'
    ],
    other: [
      'como criar um subitem', 'como funciona a hierarquia de registros',
      'crie um novo subitem', 'apague os registros repetidos',
      'crie um painel de obras atrasadas', 'me explique o que sao elementos filhos',
      'como importar cidades e pops', 'crie um setor por cidade',
      'o que conversamos sobre os itens duplicados', 'oi tudo bem'
    ]
  }).flatMap(([intent,phrases]) => phrases.map(phrase => ({intent, grams:features(phrase)})));
  function classify(text) {
    const query = features(text);
    const scores = {};
    for (const {intent,grams} of examples) {
      let common = 0;
      for (const gram of grams) if (query.has(gram)) common++;
      const score = 2*common/(grams.size+query.size);
      scores[intent] = Math.max(scores[intent] || 0,score);
    }
    const [[intent,top],[,second]] = Object.entries(scores).sort((a,b)=>b[1]-a[1]);
    return top >= .42 && top-second >= .09 ? intent : 'other';
  }
  panel.querySelector('form').addEventListener('submit', event => {
    event.preventDefault();
    void ask(input.value.trim());
  });
  // Correções duram só neste quadro e sessão. A chave não contém os nomes das colunas.
  const lessons = new Map();
  const actions = {
    split:'Separar um elemento em dois',
    convert:'Coluna em filhos de cada registro', merge:'Agrupar nomes repetidos',
    operation:'Analisar o quadro', sum:'Somar coluna', average:'Calcular média',
    late:'Painel de atrasos por setor', table:'Abrir tabela', kanban:'Abrir Kanban',
    gantt:'Abrir Gantt', calendar:'Abrir calendário', import:'Abrir importador'
  };
  function pattern(text) {
    const plain = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
    let phrase = ' '+plain(text)+' ';
    const names = [];
    for (const name of (options?.columns?.() || []).sort((a,b)=>b.length-a.length)) {
      const key = plain(name);
      if (!key || !phrase.includes(' '+key+' ')) continue;
      names.push(name);
      phrase = phrase.replaceAll(' '+key+' ',' # ');
    }
    return {key:phrase.trim(), column:names.length===1 ? names[0] : null};
  }
  function correction(block,question,turn,boardId,token) {
    if (!boardId || mode.value.endsWith('free') || !block || turn!==generation) return;
    const select = document.createElement('select');
    select.setAttribute('aria-label','Corrigir interpretação');
    select.title='Usar esta interpretação para pedidos semelhantes neste quadro até sair dele.';
    select.add(new Option('Corrigir interpretação…',''));
    for (const [key,label] of Object.entries(actions)) select.add(new Option(label,key));
    select.add(new Option('Esquecer correções deste quadro','clear'));
    select.onchange = () => {
      const key=select.value;
      select.value='';
      if (!key || controller || turn!==generation || boardId!==options?.boardId?.() ||
          token!==options?.getToken() || mode.value.endsWith('free')) return;
      if (key==='clear') { lessons.clear(); status.textContent='Correções esquecidas.'; return; }
      const sample=pattern(question);
      if (sample.key.replace(/[# ]/g,'').length>=5) {
        lessons.set(sample.key,key);
        if (lessons.size>50) lessons.delete(lessons.keys().next().value);
      }
      void ask(question,null,key);
    };
    block.append(select);
  }
  function splitEditor(plan, submit) {
    const card=message('Qual elemento você quer separar em dois?');
    const pick=document.createElement('select');
    pick.setAttribute('aria-label','Elemento para separar');
    pick.add(new Option('Escolher elemento…',''));
    for (const p of plan.split) pick.add(new Option(p.sector+' / '+p.name+' ('+p.rows.length+')',p.id));
    const form=document.createElement('div');
    form.className='iris-split';
    card.append(pick,form);
    pick.onchange=()=>{
      form.replaceChildren();
      const p=plan.split.find(entry=>entry.id===pick.value);
      if (!p) return;
      const states=[...new Set(p.rows.map(r=>r.state))];
      const auto=states.length===2 && states.every(Boolean);
      function field(title,value) {
        const label=document.createElement('label'), input=document.createElement('input');
        input.type='text'; input.maxLength=200; input.value=value;
        label.append(title,input); form.append(label); return input;
      }
      const first=field('Elemento original',p.name+(auto?' - '+states[0]:''));
      const second=field('Novo elemento',p.name+(auto?' - '+states[1]:''));
      const list=document.createElement('div'), count=document.createElement('p');
      list.className='iris-split-rows';
      const preview=document.createElement('button');
      preview.type='button'; preview.textContent='Ver prévia';
      const checks=p.rows.map(row=>{
        const label=document.createElement('label'), check=document.createElement('input');
        check.type='checkbox'; check.checked=auto && row.state===states[1];
        label.append(check,row.name+(row.state?' · '+row.state:'')); list.append(label);
        return check;
      });
      const ids=()=>p.rows.filter((r,i)=>checks[i].checked).map(r=>r.id);
      function update() {
        const n=ids().length;
        count.textContent=(p.rows.length-n)+' no original · '+n+' no novo';
        preview.disabled=!n || n===p.rows.length || !first.value.trim() || !second.value.trim() ||
          first.value.trim().toLowerCase()===second.value.trim().toLowerCase();
      }
      form.oninput=update;
      preview.onclick=()=>submit({split:true,id:p.id,original:p.name,signature:p.signature,ids:ids(),first:first.value,second:second.value});
      form.append(auto?'Sugestão por estado · marcados vão para o novo elemento':'Mover para o novo elemento',list,count,preview);
      update();
    };
    pick.value=plan.suggested;
    pick.onchange();
    log.scrollTop=card.offsetTop-log.offsetTop;
  }

  async function ask(question, choice, corrected) {
    if (!question || controller) return;
    const normalized = question.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const statusRequest = normalized.match(/^(?:(?:agora |por favor,? |quero que (?:voce |vc )?|pode )*)(?:coloque|colocar|deixe|deixar|marque|marcar|mude|mudar|altere|alterar|atualize|atualizar) (?:o status d[oa]s? |[oa]s? )?(?:(?:itens|linhas|registros|elementos) )?selecionad[oa]s (?:com (?:o )?status |como |para |pra )(.+?)[.!?]?$/);
    const hierarchy = /\b(agrup\w*|unifi\w*|junt\w*|consolid\w*)\b/.test(normalized)
      && /\b(registros?|itens|elementos?|repetid\w*|duplicad\w*|mesmo nome)\b/.test(normalized)
      && /\bsub[ -]?(elementos?|item|itens)\b/.test(normalized);
    const operation = /^(?:por favor,? )?(?:(?:altere?|alterar|mude|mudar|defina|definir|atualize|atualizar) (?:o )?status\b|analise|analisar|resuma|resumo|some|somar|calcule|liste|identifique|quantos|quantas|quais|mostre|qual|quero (?:um resumo|uma analise|saber))\b/.test(normalized)
      && /\b(quadro|analise|resumo|resuma|selecao|selecionad\w*|atrasad\w*|vencid\w*|duplicad\w*|repetid\w*|gargalos?|status|itens|elementos|registros|some|somar|media|soma)\b/.test(normalized);
    const graphical = /painel|dashboard|grafico|indicador|visao visual|visualizac/.test(normalized);
    const recall = /^(qual (foi|era)|o que |agora |e |resuma (a |nossa )?conversa|historico|procure |busque |pesquise )/.test(normalized);
    const free = mode.value.endsWith('free');
    const external = externalMode() && !choice && !corrected;
    const intent = classify(normalized);
    const followup = /^(agora |e )/.test(normalized);
    const child = /\b(sub[ -]?(itens|item|elementos?)|filh[oa]s?|embaixo|abaixo)\b/.test(normalized);
    const read = /\b(duplicad\w*|repetid\w*|atrasad\w*|vencid\w*|resumo|analise|media|soma)\b/.test(normalized);
    const blocked = /\b(nao|nunca|exclu\w*|apag\w*|delet\w*)\b|^(como |explique |me explique )/.test(normalized);
    const shape = child && /\b(coluna|campo|registro|pai|principal)\b/.test(normalized)
      && !/\b(resumo|resuma|liste|quantos|quais|mostre|analise|some|media|soma|status dos)\b/.test(normalized);
    const each = !hierarchy && !/\b(duplicad\w*|repetid\w*|iguais|mesmo nome)\b/.test(normalized);
    const sample = !free && !choice && options?.boardId?.() ? pattern(question) : {};
    const learned = corrected || (!external && !blocked && !free && lessons.get(sample.key));
    const metric = learned==='sum' || learned==='average';
    const tool = learned==='convert' || learned==='merge' ? 'hierarchy' : metric ? 'operation'
      : learned==='late' ? 'build-dashboard' : learned;
    const split = choice?.split || (!choice && !free && !blocked && !graphical &&
      !/\b(grupos?|setor|setores|por coluna|por status)\b/.test(normalized) &&
      /\b(separ\w*|divid\w*|desagrup\w*|desmembr\w*)\b/.test(normalized) &&
      /\b(elementos?|registros?|sub[ -]?(itens|elementos?)|itens|filhos?|dois|duas)\b/.test(normalized));
    const query = !free && !tool && !choice && !hierarchy && !shape && !graphical && options?.boardId?.() && window.AtlasQuery.intent(question);
    const local = tool || (query ? 'query' : split ? 'split' : free ? '' : statusRequest && !blocked ? 'operation' : graphical || blocked || (recall && !followup) ? ''
      : choice || hierarchy || shape || (intent === 'hierarchy' && child) ? 'hierarchy'
      : operation || (intent === 'operation' && read) ? 'operation' : '');
    if (/gsk_[a-z0-9_-]{15,}|-----BEGIN .*PRIVATE KEY|\bBearer\s+\S{15,}|(?:senha|password|token|api[_ -]?key)\s*[:=]\s*\S+/i.test(question)) {
      status.textContent='Não envie credenciais.'; return;
    }
    if (((external && local!=='split') || !local) && !consent.checked) { status.textContent = 'Autorize a consulta para continuar.'; return; }
    const token = options?.getToken();
    const boardId = options?.boardId?.();
    if (!token) { status.textContent = 'Entre novamente no Atlas para usar o assistente.'; return; }
    message(choice?.split ? 'Revisar separação' : choice ? 'Usar coluna: ' + choice.name : corrected ? actions[corrected] : question, true);
    if (!choice && !corrected) input.value = '';
    if (learned) message('Interpretação nesta sessão: '+actions[learned]+'.');
    const turn = generation;
    const offer = block => correction(block,question,turn,boardId,token);
    if (metric && !sample.column) {
      offer(message('Informe uma única coluna numérica pelo título para fazer o cálculo.'));
      return;
    }
    const button = panel.querySelector('[type=submit]');
    async function record(answer) {
      if (generation !== turn) return;
      try { return (await memory({append:{question,answer}})).id; }
      catch { if (generation===turn) status.textContent='Não consegui salvar esta conversa no histórico.'; }
    }
    const remotePlan = external && !learned && local!=='split';
    const browserOnly = local && !remotePlan;
    button.disabled = true; status.textContent = browserOnly ? 'Conferindo registros…' : remotePlan ? 'Consultando a Groq…' : 'Interpretando o pedido…';
    controller = new AbortController(); const activeController = controller;
    button.hidden = !browserOnly;
    cancelReply.hidden = !!browserOnly;
    const timeout = setTimeout(() => activeController.abort(), 250000);
    try {
      const response = browserOnly ? null : await fetch('/atlas-api/v1/help/ask', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: activeController.signal,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ question, mode: 'assistant', conversation:true, free, memory:true, boardId, plan: !free && Boolean(boardId),
          ...(remotePlan && !free && boardId ? {visible:options?.visible?.()} : {}),
          browserFallback: Boolean(local), ...(remotePlan ? { consent: 'groq' } : { consent: 'local' }) }),
      });
      if (turn !== generation) return;
      if (response?.headers.get('X-Atlas-IA')==='local') message('Groq indisponível. Usando a IA local.');
      if (response?.ok && response.headers.get('content-type')?.includes('application/x-ndjson')) {
        const answer = await streamReply(response,turn,offer);
        if (answer && turn===generation) await record(answer);
        return;
      }
      const reply = response ? await response.json() : null;
      const data = local && (browserOnly || reply?.browserFallback) ? { proposal: { action: local, each: learned ? learned==='convert' : each,
        ...(learned==='late' ? {conditions:['late'],groupBy:'sector'} : {}) }, answer: '' } : reply;
      if (turn !== generation) return;
      if (response && !response.ok) throw new Error(data.error || 'Não foi possível consultar o assistente.');
      if (typeof data.answer !== 'string') throw new Error('Resposta inválida do assistente.');
      status.textContent = '';
      if (query && !data.recall) {
        const p=data.proposal;
        if (p?.action!=='query' && !(p?.action==='plan' && p.steps?.length===1 && p.steps[0].op==='inspect'))
          data.proposal={action:'query'};
        data.contextQuestion=question;
      }
      if (!free && /\b(agend\w*|program\w*)\b/.test(normalized) && /\b(envio|enviar|resumo|relatorio|recorrent\w*|toda|todo)\b/.test(normalized)) {
        data.proposal=null;
        data.answer='Ainda não há envio agendado de relatórios pela Íris. Nenhum envio foi programado.';
      }
      if (data.proposal && !free) {
        const instruction = metric ? (learned==='sum'?'Some a coluna ':'Média de ')+sample.column
          : !learned && local === 'operation' && statusRequest
          ? 'Altere o status dos selecionados para ' + statusRequest[1] : data.contextQuestion || question;
        const plan = await options?.prepare?.(data.proposal, boardId, instruction, choice);
        if (turn !== generation || boardId !== options?.boardId?.()) return;
        if (plan?.split) {
          splitEditor(plan,value=>{
            if (controller || turn!==generation || token!==options?.getToken() ||
                boardId!==options?.boardId?.() || mode.value.endsWith('free')) return;
            void ask(question,value);
          });
          await record('Aguardando escolha dos subelementos.');
          return;
        }
        if (!plan || plan.info) {
          const info = plan?.info || 'Não foi possível preparar essa ação. Confira o quadro aberto, a visualização e suas permissões.';
          const block = message(info);
          if (plan?.choices?.length) {
            const select = document.createElement('select');
            select.setAttribute('aria-label','Coluna dos subelementos');
            select.add(new Option('Escolher coluna…',''));
            plan.choices.forEach((c,i) => select.add(new Option(c.name,String(i))));
            select.onchange = () => {
              if (!select.value || controller || turn !== generation || token !== options?.getToken()
                  || boardId !== options?.boardId?.() || mode.value.endsWith('free')) { select.value=''; return; }
              select.disabled = true;
              void ask(question,plan.choices[Number(select.value)]);
            };
            block.append(select);
          }
          offer(block);
          await record(info); return;
        }
        const card = message(plan.title);
        const saved = record(plan.title);
        async function finish(outcome) {
          const id = await saved;
          if (!id || turn !== generation) return;
          try { await memory({finish:{id,outcome}}); }
          catch { if (turn===generation) status.textContent='Não consegui registrar o resultado no histórico.'; }
        }
        const accept = document.createElement('button'), cancel = document.createElement('button');
        accept.type = cancel.type = 'button';
        accept.textContent = 'Confirmar'; cancel.textContent = 'Cancelar';
        card.append(accept, cancel);
        cancel.onclick = () => { card.textContent = 'Ação cancelada.'; offer(card); finish('Ação cancelada.'); };
        accept.onclick = async () => {
          accept.disabled = cancel.disabled = true;
          try {
            if (turn !== generation || token !== options?.getToken()) throw new Error();
            card.textContent = 'Executando…';
            const result = await plan.run();
            if (turn !== generation || token !== options?.getToken()) return;
            if (result?.splitDone) {
              for (const editor of log.querySelectorAll('.iris-split')) {
                editor.previousElementSibling?.remove();
                editor.remove();
              }
            }
            card.textContent = result?.message || result;
            if (result?.sectionId) {
              try { await memory({sectionId:result.sectionId}); }
              catch { card.textContent += ' Painel salvo, mas não consegui memorizar esta seção.'; }
            }
            if (plan.close) close();
          } catch { card.textContent = 'Ação indisponível. Confira a conexão e o quadro antes de tentar novamente.'; }
          await finish(card.textContent);
        };
        await saved;
        return;
      }
      const block = message(data.answer);
      for (const source of (Array.isArray(data.sources) ? data.sources : []).slice(0, 3)) {
        if (typeof source.id !== 'string' || !/^[a-z0-9-]+$/i.test(source.id) || typeof source.title !== 'string') continue;
        const link = document.createElement('a'); link.textContent = 'Documentação consultada: ' + source.title;
        link.href = 'manual.html#' + encodeURIComponent(source.id); link.target = '_blank'; link.rel = 'noopener'; block.append(link);
      }
      if (!data.recall) { offer(block); await record(data.answer); }
    } catch (error) {
      if (turn !== generation) return;
      status.textContent = activeController.signal.reason==='cancel' ? 'Resposta interrompida.' :
        activeController.signal.aborted ? 'A IA demorou para responder. Tente novamente.' : error.message;
      if (!input.value) input.value = question;
    } finally {
      clearTimeout(timeout);
      if (turn === generation) { controller = null; button.disabled = button.hidden = false; cancelReply.hidden = true; log.scrollTop = log.scrollHeight; if (!panel.hidden) input.focus(); }
    }
  }
  icons();
})();
