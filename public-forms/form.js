(async function publicForm() {
  'use strict';
  const token = location.pathname.replace(/\/+$/, '').split('/').pop();
  let definition;
  let requestId = crypto.randomUUID();
  const show = (id, visible) => { document.getElementById(id).hidden = !visible; };
  async function api(method, body) {
    const response = await fetch(`/formularios/api/${token}`, {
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
      show('form-success', false); show('form-content', true);
      document.querySelector('[name="__action__"]:checked, [name="__target__"]:checked, [name="__name__"]')?.focus();
    } catch (error) {
      document.getElementById('form-success-message').textContent = `Resposta enviada. ${error.message} Abra o link novamente para preencher outra resposta.`;
    } finally {
      button.disabled = false;
    }
  });
}());
