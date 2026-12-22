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
  mode.add(new Option('Automático','auto'));
  mode.add(new Option('Conversa livre','free'));
  panel.querySelector('label[for=atlas-help-question]').append(mode);
  const cancelReply = document.createElement('button');
  cancelReply.type = 'button';
  cancelReply.title = 'Interromper resposta';
  cancelReply.setAttribute('aria-label',cancelReply.title);
  cancelReply.innerHTML = '<i data-lucide="square"></i>';
  cancelReply.hidden = true;
  cancelReply.onclick = () => controller?.abort('cancel');
  panel.querySelector('[type=submit]').after(cancelReply);
  async function streamReply(response,turn) {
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
        if(event.done) return text;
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
    showHistory(false);
    generation++; controller?.abort(); controller = null; log.replaceChildren(); status.textContent = '';
    panel.querySelector('[type=submit]').disabled = false;
    panel.querySelector('[type=submit]').hidden = false;
    cancelReply.hidden = true; welcome();
  }
  window.AtlasHelp = {
    start(value) { options = value; checkScope(); },
    checkScope,
    stop() { options = null; clear(); consent.checked = false; panel.hidden = true; trigger.setAttribute('aria-expanded', 'false'); input.value = ''; },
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
  panel.querySelector('form').addEventListener('submit', async event => {
    event.preventDefault(); const question = input.value.trim(); if (!question || controller) return;
    const normalized = question.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const hierarchy = /\b(agrup\w*|unifi\w*|junt\w*|consolid\w*)\b/.test(normalized)
      && /\b(registros?|itens|elementos?|repetid\w*|duplicad\w*|mesmo nome)\b/.test(normalized)
      && /\bsub[ -]?(elementos?|item|itens)\b/.test(normalized);
    const operation = /^(?:por favor,? )?(?:(?:altere?|alterar|mude|mudar|defina|definir|atualize|atualizar) (?:o )?status\b|analise|analisar|resuma|resumo|some|somar|calcule|liste|identifique|quantos|quantas|quais|mostre|qual|quero (?:um resumo|uma analise|saber))\b/.test(normalized)
      && /\b(quadro|analise|resumo|resuma|selecao|selecionad\w*|atrasad\w*|vencid\w*|duplicad\w*|repetid\w*|gargalos?|status|itens|elementos|registros|some|somar|media|soma)\b/.test(normalized);
    const graphical = /painel|dashboard|grafico|indicador|visao visual|visualizac/.test(normalized);
    const recall = /^(qual (foi|era)|o que |agora |e |resuma (a |nossa )?conversa|historico|procure |busque |pesquise )/.test(normalized);
    const free = mode.value==='free';
    const local = free || recall ? '' : hierarchy ? 'hierarchy' : operation && !graphical ? 'operation' : '';
    if (/gsk_[a-z0-9_-]{15,}|-----BEGIN .*PRIVATE KEY|\bBearer\s+\S{15,}|(?:senha|password|token|api[_ -]?key)\s*[:=]\s*\S+/i.test(question)) {
      status.textContent='Não envie credenciais.'; return;
    }
    if (!local && !consent.checked) { status.textContent = 'Marque a consulta local para continuar.'; return; }
    const token = options?.getToken();
    const boardId = options?.boardId?.();
    if (!token) { status.textContent = 'Entre novamente no Atlas para usar o assistente.'; return; }
    message(question, true); input.value = '';
    const button = panel.querySelector('[type=submit]'), turn = generation;
    async function record(answer) {
      if (generation !== turn) return;
      try { return (await memory({append:{question,answer}})).id; }
      catch { if (generation===turn) status.textContent='Não consegui salvar esta conversa no histórico.'; }
    }
    button.disabled = true; status.textContent = local ? 'Conferindo registros…' : 'Interpretando o pedido…';
    controller = new AbortController(); const activeController = controller;
    button.hidden = !local;
    cancelReply.hidden = !!local;
    const timeout = setTimeout(() => activeController.abort(), 250000);
    try {
      const response = local ? null : await fetch('/atlas-api/v1/help/ask', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: activeController.signal,
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ question, mode: 'assistant', conversation:true, free, memory:true, boardId, plan: !free && Boolean(boardId), consent: 'local' }),
      });
      if (turn !== generation) return;
      if (response?.ok && response.headers.get('content-type')?.includes('application/x-ndjson')) {
        const answer = await streamReply(response,turn);
        if (answer && turn===generation) await record(answer);
        return;
      }
      const data = local ? { proposal: { action: local }, answer: '' } : await response.json();
      if (turn !== generation) return;
      if (response && !response.ok) throw new Error(data.error || 'Não foi possível consultar o assistente.');
      if (typeof data.answer !== 'string') throw new Error('Resposta inválida do assistente.');
      status.textContent = '';
      if (data.proposal && !free) {
        const plan = await options?.prepare?.(data.proposal, boardId, data.contextQuestion || question);
        if (turn !== generation || boardId !== options?.boardId?.()) return;
        if (!plan || plan.info) {
          const info = plan?.info || 'Não foi possível preparar essa ação. Confira o quadro aberto, a visualização e suas permissões.';
          message(info); await record(info); return;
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
        cancel.onclick = () => { card.textContent = 'Ação cancelada.'; finish(card.textContent); };
        accept.onclick = async () => {
          accept.disabled = cancel.disabled = true;
          try {
            if (turn !== generation || token !== options?.getToken()) throw new Error();
            card.textContent = 'Executando…';
            const result = await plan.run();
            if (turn !== generation || token !== options?.getToken()) return;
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
      if (!data.recall) await record(data.answer);
    } catch (error) {
      if (turn !== generation) return;
      status.textContent = activeController.signal.reason==='cancel' ? 'Resposta interrompida.' :
        activeController.signal.aborted ? 'A IA demorou para responder. Tente novamente.' : error.message;
      if (!input.value) input.value = question;
    } finally {
      clearTimeout(timeout);
      if (turn === generation) { controller = null; button.disabled = button.hidden = false; cancelReply.hidden = true; log.scrollTop = log.scrollHeight; if (!panel.hidden) input.focus(); }
    }
  });
  icons();
})();
