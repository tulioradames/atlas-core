(async function publicForm() {
  'use strict';
  const token = location.pathname.replace(/\/+$/, '').split('/').pop();
  let definition;
  let requestId = crypto.randomUUID();
  let currentLookup = 0;
  const show = (id, visible) => { document.getElementById(id).hidden = !visible; };
  async function api(method, body, itemId) {
    const response = await fetch(`/formularios/api/${token}${itemId ? `/registros/${encodeURIComponent(itemId)}` : ''}`, {
      method, credentials: 'omit', cache: 'no-store',
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
    // Um proxy ou pagina de erro devolve HTML: response.json() estourava com
    // "Unexpected token '<'" e essa frase aparecia para quem abriu o link.
    let result = null;
    try { result = await response.json(); } catch (_) { result = null; }
    if (!result || typeof result !== 'object') {
      throw new Error(response.ok
        ? 'O servidor respondeu de forma inesperada. Recarregue a página em alguns instantes.'
        : 'Não foi possível abrir o formulário agora. Confira o link recebido ou tente novamente em alguns minutos.');
    }
    if (!response.ok || result.error) throw new Error(result.error || 'Não foi possível concluir. Tente novamente.');
    return result;
  }
  function submitApi(body, onProgress) {
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open('POST', `/formularios/api/${token}`);
      request.timeout = 90000;
      request.upload.addEventListener('progress', (event) => {
        if (event.lengthComputable) onProgress(Math.min(95, Math.max(1, Math.round((event.loaded / event.total) * 95))));
      });
      request.addEventListener('load', () => {
        let result;
        try { result = JSON.parse(request.responseText); } catch (_) { result = {}; }
        if (request.status < 200 || request.status >= 300 || result.error) reject(new Error(result.error || 'Não foi possível concluir. Tente novamente.'));
        else { onProgress(100); resolve(result); }
      });
      request.addEventListener('error', () => reject(new Error('A conexão foi interrompida. Tente novamente.')));
      request.addEventListener('timeout', () => reject(new Error('O envio demorou mais que o esperado. Confira sua conexão e tente novamente.')));
      request.send(body);
    });
  }
  function progress(value) {
    const normalized = Math.min(100, Math.max(0, Math.round(value)));
    document.getElementById('form-progress-bar').value = normalized;
    document.getElementById('form-progress-value').textContent = `${normalized}%`;
  }
  function selectedRecord(form) {
    if (definition.submissionMode === 'manage') return form.querySelector('[name="__action__"]:checked')?.dataset.target || '';
    if (definition.submissionMode === 'existing') return form.querySelector('[name="__target__"]:checked')?.value || '';
    if (definition.submissionMode === 'subitems' && form.querySelector('[name="__action__"]:checked')?.value === 'edit') {
      return form.querySelector('[data-subitem-action="edit"] [name="__target__"]')?.value || '';
    }
    return '';
  }
  async function loadCurrent(form) {
    const lookup = ++currentLookup;
    const itemId = selectedRecord(form);
    const status = form.querySelector('.form-current-status');
    const submit = document.getElementById('form-submit');
    AtlasFormCore.applyCurrentValues(form, definition, null);
    if (status) status.hidden = true;
    if (!itemId) { submit.disabled = false; return; }
    submit.disabled = true;
    if (status) { status.textContent = 'Carregando dados do registro...'; status.hidden = false; }
    try {
      const snapshot = await api('GET', null, itemId);
      if (lookup !== currentLookup) return;
      AtlasFormCore.applyCurrentValues(form, definition, snapshot, token, itemId);
      if (status) status.hidden = true;
      submit.disabled = false;
    } catch (error) {
      if (lookup !== currentLookup) return;
      if (status) { status.textContent = `${error.message} Escolha o registro novamente.`; status.hidden = false; }
    }
  }
  try {
    if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Confira o link recebido.');
    definition = await api('GET');
    document.title = `${definition.title} | Atlas`;
    document.getElementById('form-title').textContent = definition.title;
    document.getElementById('form-description').textContent = definition.description;
    document.getElementById('form-questions').innerHTML = AtlasFormCore.markup(definition);
    AtlasFormCore.applyAction(document.getElementById('public-form'));
    show('form-loading', false); show('form-content', true);
  } catch (error) {
    show('form-loading', false); show('form-unavailable', true);
    document.getElementById('form-unavailable-message').textContent = error.message;
    return;
  }
  document.getElementById('public-form').addEventListener('change', (event) => {
    if (event.target.name === '__action__') AtlasFormCore.applyAction(event.currentTarget);
    if (event.target.name === '__action__' || event.target.name === '__target__') {
      void loadCurrent(event.currentTarget);
      if (matchMedia('(max-width: 900px)').matches && event.target.closest('.form-workspace')) {
        event.currentTarget.querySelector('.form-data-step')?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
      }
    }
  });
  document.getElementById('public-form').addEventListener('click', (event) => {
    if (event.target.closest('.form-back-to-records')) event.currentTarget.querySelector('.form-board, .form-targets')?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    const preview = event.target.closest('.form-image-preview');
    if (preview) {
      const dialog = document.getElementById('form-image-dialog');
      const image = dialog.querySelector('img');
      image.src = preview.querySelector('img').src;
      image.alt = preview.querySelector('img').alt;
      dialog.showModal();
    }
  });
  document.getElementById('form-image-dialog').addEventListener('click', (event) => {
    if (event.target === event.currentTarget || event.target.closest('.form-image-dialog-close')) event.currentTarget.close();
  });
  document.getElementById('public-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = document.getElementById('form-submit');
    if (button.disabled) return;
    const form = event.currentTarget;
    show('form-error', false); button.disabled = true; button.textContent = 'Enviando resposta...';
    try {
      const payload = { requestId, answers: AtlasFormCore.answers(form, definition), website: form.elements.website.value };
      const images = AtlasFormCore.validateImages(AtlasFormCore.images(form, definition));
      const body = new FormData();
      body.append('payload', JSON.stringify(payload));
      images.forEach(({ columnId, file }) => body.append(`image:${columnId}`, file, file.name));
      progress(0); show('form-progress', true);
      const result = await submitApi(body, progress);
      show('form-content', false); show('form-success', true);
      document.getElementById('form-success-message').textContent = result.message || definition.successMessage;
      document.getElementById('form-success').focus();
    } catch (error) {
      progress(0); show('form-progress', false);
      document.getElementById('form-error').textContent = error.message; show('form-error', true);
    } finally { button.disabled = false; button.textContent = 'Enviar resposta'; }
  });
  document.getElementById('form-again').addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      definition = await api('GET');
      document.getElementById('form-questions').innerHTML = AtlasFormCore.markup(definition);
      document.getElementById('public-form').reset(); requestId = crypto.randomUUID(); progress(0); show('form-progress', false);
      AtlasFormCore.applyAction(document.getElementById('public-form'));
      await loadCurrent(document.getElementById('public-form'));
      show('form-success', false); show('form-content', true);
      document.querySelector('[name="__action__"]:checked, [name="__target__"]:checked, [name="__name__"]')?.focus();
    } catch (error) {
      document.getElementById('form-success-message').textContent = `Resposta enviada. ${error.message} Abra o link novamente para preencher outra resposta.`;
    } finally {
      button.disabled = false;
    }
  });
}());
