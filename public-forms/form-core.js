(function formCore(root) {
  'use strict';
  const MAX_IMAGES = 12;
  const MAX_IMAGE_BYTES = 6 * 1024 * 1024;
  const MAX_TOTAL_IMAGE_BYTES = 24 * 1024 * 1024;
  const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
  const TYPES = Object.freeze({ text: 'Texto', long_text: 'Texto longo', number: 'Número', status: 'Status', select: 'Lista', date: 'Data', period: 'Período', checkbox: 'Confirmação', link: 'Link', location: 'Localização', image: 'Imagem', percentage: 'Porcentagem', currency: 'Moeda', phone: 'Telefone', email: 'E-mail', rating: 'Avaliação' });
  const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
  function control(field) {
    const key = escape(field.columnId);
    const required = field.required ? ' required' : '';
    const id = `question-${key}`;
    const describedBy = field.help ? ` aria-describedby="${id}-help"` : '';
    const common = `id="${id}" name="${key}"${required}${describedBy}`;
    if (field.type === 'long_text') return `<textarea ${common} maxlength="10000" rows="4"></textarea>`;
    if (['status', 'select'].includes(field.type)) return `<select ${common}><option value="">Selecionar</option>${(field.options || []).map((option) => `<option value="${escape(option)}">${escape(option)}</option>`).join('')}</select>`;
    if (field.type === 'checkbox') return `<input ${common} type="checkbox" value="true">`;
    if (field.type === 'period') return `<div class="form-period"><label for="${id}-start">Início<input id="${id}-start" name="${key}:start" type="date"${required}${describedBy}></label><label for="${id}-end">Fim<input id="${id}-end" name="${key}:end" type="date"${required}${describedBy}></label></div>`;
    if (field.type === 'image') return `<input ${common} type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple><small class="form-file-note">Até 12 imagens por resposta e 6 MB por arquivo. Formatos JPG, PNG, WebP ou GIF.</small>`;
    const type = ({ date: 'date', email: 'email', link: 'url', phone: 'tel', number: 'number', currency: 'number', percentage: 'number', rating: 'number' })[field.type] || 'text';
    const limits = field.type === 'percentage' ? ' min="0" max="100"' : field.type === 'rating' ? ' min="0" max="5"' : '';
    return `<input ${common} type="${type}"${type === 'number' ? ` step="${field.type === 'rating' ? '1' : 'any'}"${limits}` : ' maxlength="1000"'}>`;
  }
  function managedMarkup(definition, targets) {
    const records = targets.map((target) => {
      const id = escape(target.id);
      const name = escape(target.name);
      const depth = Math.min(Math.max(Number(target.depth) || 0, 0), 5);
      if (target.parentId) {
        return `<label class="form-board-row form-board-child form-board-depth-${depth}"><input type="radio" name="__action__" value="edit_subitem" data-target="${id}" data-summary="Editar subelemento: ${name}"><span class="form-board-name">${name}</span><span class="form-board-operation">Editar</span></label>`;
      }
      return `<div class="form-board-line"><label class="form-board-row"><input type="radio" name="__action__" value="edit_element" data-target="${id}" data-summary="Editar elemento: ${name}"><span class="form-board-name">${name}</span><span class="form-board-operation">Editar</span></label><label class="form-board-add"><input type="radio" name="__action__" value="create_subitem" data-parent="${id}" data-summary="Novo subelemento de ${name}"><span>+ Subelemento</span></label></div>`;
    }).join('');
    return `<div class="form-workspace"><fieldset class="form-board form-step"><legend><span class="form-step-number">1</span> Escolha o registro</legend><div class="form-board-heading"><strong>Registros do setor</strong></div><div class="form-board-columns"><span>REGISTRO</span><span>AÇÃO</span></div><label class="form-board-row form-board-new"><input type="radio" name="__action__" value="create_element" data-summary="Novo elemento" checked><span class="form-board-name">+ Novo elemento</span><span class="form-board-operation">Criar</span></label>${records}</fieldset><section class="form-step form-data-step"><header class="form-data-heading"><h2><span class="form-step-number">2</span> Preencha os dados</h2><button type="button" class="form-back-to-records">Alterar registro</button></header><p class="form-selection-summary" aria-live="polite"></p><div data-record-action="create_element"><label class="form-question"><span>${escape(definition.nameLabel || 'Nome do elemento')} <b aria-hidden="true">*</b></span><input name="__name__" required maxlength="160" autocomplete="off"></label></div><div data-record-action="edit_element" hidden><input type="hidden" name="__target__" disabled><label class="form-question"><span>Novo nome (opcional)</span><input name="__name_edit__" maxlength="160" disabled></label></div><div data-record-action="create_subitem" hidden><input type="hidden" name="__parent__" disabled><label class="form-question"><span>Nome do subelemento <b aria-hidden="true">*</b></span><input name="__name__" required maxlength="160" autocomplete="off" disabled></label></div><div data-record-action="edit_subitem" hidden><input type="hidden" name="__target__" disabled><label class="form-question"><span>Novo nome (opcional)</span><input name="__name_edit__" maxlength="160" disabled></label></div>`;
  }
  function markup(definition) {
    const existing = definition.submissionMode === 'existing';
    const subitems = definition.submissionMode === 'subitems';
    const managed = definition.submissionMode === 'manage';
    const targets = definition.targets || [];
    const elements = targets.filter((target) => !target.parentId);
    const children = targets.filter((target) => target.parentId);
    const options = (items, label) => `<option value="">${label}</option>${items.map((target) => `<option value="${escape(target.id)}">${escape(target.name)}</option>`).join('')}`;
    let record = managed
      ? managedMarkup(definition, targets)
      : subitems
      ? `<fieldset class="form-targets form-action"><legend>O que deseja fazer?</legend><label class="form-target-option"><input type="radio" name="__action__" value="create" checked><span><strong>Criar subelemento</strong></span></label><label class="form-target-option"><input type="radio" name="__action__" value="edit" ${children.length ? '' : 'disabled'}><span><strong>Editar subelemento existente</strong></span></label></fieldset><div data-subitem-action="create"><label class="form-question"><span>Elemento principal <b aria-hidden="true">*</b></span><select name="__parent__" required>${options(elements, 'Selecionar elemento')}</select></label><label class="form-question"><span>Nome do subelemento <b aria-hidden="true">*</b></span><input name="__name__" required maxlength="160" autocomplete="off"></label></div><div data-subitem-action="edit" hidden><label class="form-question"><span>Subelemento <b aria-hidden="true">*</b></span><select name="__target__" required disabled>${options(children, 'Selecionar subelemento')}</select></label><label class="form-question"><span>Nome do subelemento</span><input name="__name_edit__" maxlength="160" disabled></label></div>`
      : existing
      ? `<div class="form-workspace"><fieldset class="form-targets form-step"><legend>Escolha o elemento ou subelemento <b aria-hidden="true">*</b></legend>${(definition.targets || []).map((target) => {
        const depth = Math.min(Math.max(Number(target.depth) || 0, 0), 5);
        return `<label class="form-target-option form-target-depth-${depth}"><input type="radio" name="__target__" value="${escape(target.id)}" required><span><small>${target.parentId ? 'Subelemento' : 'Elemento'}</small><strong>${escape(target.name)}</strong></span></label>`;
      }).join('')}</fieldset><section class="form-step form-data-step"><header class="form-data-heading"><h2>Preencha os dados</h2><button type="button" class="form-back-to-records">Alterar registro</button></header>`
      : `<label class="form-question"><span>${escape(definition.nameLabel || 'Nome do registro')} <b aria-hidden="true">*</b></span><input name="__name__" required maxlength="160" autocomplete="off"></label>`;
    const help = (field) => (field.help ? `<small id="question-${escape(field.columnId)}-help">${escape(field.help)}</small>` : '');
    const questions = (definition.fields || []).map((field) => {
      // Periodo tem dois campos: um <label for> apontando para um id que nao
      // existia deixava a pergunta sem nome acessivel. Agora e um fieldset.
      if (field.type === 'period') return `<fieldset class="form-question form-period-question"><legend>${escape(field.label)}${field.required ? ' <b aria-hidden="true">*</b>' : ''}</legend>${control(field)}${help(field)}<div class="form-current" data-current-for="${escape(field.columnId)}" hidden></div></fieldset>`;
      return `<div class="form-question ${field.type === 'checkbox' ? 'form-checkbox' : ''}">${field.type === 'checkbox' ? `${control(field)}<label for="question-${escape(field.columnId)}">${escape(field.label)}${field.required ? ' *' : ''}</label>` : `<label for="question-${escape(field.columnId)}">${escape(field.label)}${field.required ? ' <b aria-hidden="true">*</b>' : ''}</label>${control(field)}`}${help(field)}<div class="form-current" data-current-for="${escape(field.columnId)}" hidden></div></div>`;
    }).join('');
    const status = '<p class="form-current-status" role="status" aria-live="polite" hidden></p>';
    return managed || existing ? `${record}<div class="form-current-name" hidden></div>${status}${questions}</section></div>` : `${record}${status}${questions}`;
  }
  function currentText(field, value, imageCount) {
    if (field.type === 'image') return imageCount > 0 ? `${imageCount} imagem(ns)` : '';
    if (value === null || value === undefined || value === '') return '';
    if (typeof value === 'boolean') return value ? 'Sim' : 'Não';
    if (Array.isArray(value)) return value.map((entry) => String(entry)).join(', ');
    if (typeof value === 'object') {
      if (field.type === 'period') return [value.start, value.end].filter(Boolean).join(' a ');
      if (field.type === 'location') return [value.lat ?? value.latitude, value.lng ?? value.longitude].filter((entry) => entry !== undefined && entry !== null).join(', ');
      return String(value.label ?? value.nome ?? JSON.stringify(value));
    }
    return String(value);
  }
  function coordinates(value) {
    if (value && typeof value === 'object') {
      const lat = Number(value.lat ?? value.latitude);
      const lng = Number(value.lng ?? value.longitude);
      return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
    }
    const match = String(value ?? '').trim().match(/^([+-]?\d+(?:\.\d+)?)\s*[,;\s]\s*([+-]?\d+(?:\.\d+)?)$/);
    if (!match) return null;
    const lat = Number(match[1]);
    const lng = Number(match[2]);
    return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
  }
  function currentLabel(node, value) {
    const label = document.createElement('strong');
    label.textContent = 'No Atlas: ';
    node.append(label);
    const text = document.createElement('span');
    text.textContent = value;
    node.append(text);
  }
  function applyCurrentValues(form, definition, snapshot, token = '', itemId = '') {
    const values = snapshot?.values || {};
    const images = snapshot?.images || {};
    const attachments = snapshot?.imageAttachments || {};
    const name = form.querySelector('.form-current-name');
    if (name) {
      name.replaceChildren();
      name.hidden = !snapshot?.name;
      if (snapshot?.name) currentLabel(name, String(snapshot.name));
    }
    for (const field of definition.fields || []) {
      const node = [...form.querySelectorAll('[data-current-for]')].find((entry) => entry.dataset.currentFor === field.columnId);
      if (!node) continue;
      const value = currentText(field, values[field.columnId], Number(images[field.columnId] || 0));
      node.replaceChildren();
      node.hidden = !value;
      if (!value) continue;
      currentLabel(node, value);
      if (field.type === 'location') {
        const point = coordinates(values[field.columnId]);
        if (point) {
          const map = document.createElement('iframe');
          map.className = 'form-current-map';
          map.title = `Mapa de ${point.lat}, ${point.lng}`;
          map.loading = 'lazy';
          map.referrerPolicy = 'no-referrer';
          map.src = `https://maps.google.com/maps?q=${encodeURIComponent(`${point.lat},${point.lng}`)}&z=16&output=embed`;
          node.append(map);
          const link = document.createElement('a');
          link.href = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${point.lat},${point.lng}`)}`;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.textContent = 'Abrir no Google Maps';
          node.append(link);
        }
      }
      if (field.type === 'image' && /^[a-f0-9]{64}$/.test(token) && /^[a-f0-9-]{36}$/.test(itemId)) {
        const list = document.createElement('div');
        list.className = 'form-current-images';
        for (const attachment of (Array.isArray(attachments[field.columnId]) ? attachments[field.columnId] : []).slice(0, 12)) {
          if (!/^[a-f0-9-]{36}$/.test(attachment?.id || '')) continue;
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'form-image-preview';
          button.setAttribute('aria-label', `Ampliar ${attachment.name || 'imagem'}`);
          const image = document.createElement('img');
          image.src = `/formularios/api/${token}/registros/${itemId}/imagens/${attachment.id}`;
          image.alt = String(attachment.name || 'Imagem do registro');
          image.loading = 'lazy';
          button.append(image);
          list.append(button);
        }
        node.append(list);
      }
    }
  }
  function answers(form, definition) {
    const data = new FormData(form);
    const action = String(data.get('__action__') || '');
    const editingManaged = (definition.submissionMode === 'manage' && ['edit_element', 'edit_subitem'].includes(action))
      || (definition.submissionMode === 'subitems' && action === 'edit');
    const result = definition.submissionMode === 'manage'
      ? (editingManaged
        ? { __action__: action, __target__: String(data.get('__target__') || '').trim() }
        : { __action__: action, ...(action === 'create_subitem' || action === 'create' ? { __parent__: String(data.get('__parent__') || '').trim() } : {}), __name__: String(data.get('__name__') || '').trim() })
      : definition.submissionMode === 'subitems'
      ? (action === 'edit'
        ? { __action__: 'edit', __target__: String(data.get('__target__') || '').trim() }
        : { __action__: 'create', __parent__: String(data.get('__parent__') || '').trim(), __name__: String(data.get('__name__') || '').trim() })
      : definition.submissionMode === 'existing'
      ? { __target__: String(data.get('__target__') || '').trim() }
      : { __name__: String(data.get('__name__') || '').trim() };
    if (editingManaged && String(data.get('__name_edit__') || '').trim()) result.__name__ = String(data.get('__name_edit__')).trim();
    for (const field of definition.fields || []) {
      const key = field.columnId;
      if (field.type === 'image') continue;
      if (field.type === 'checkbox') {
        if (!editingManaged || data.has(key)) result[key] = data.has(key);
      }
      else if (field.type === 'period') {
        const start = String(data.get(`${key}:start`) || '');
        const end = String(data.get(`${key}:end`) || '');
        if (start && end && end < start) throw new Error(`Em "${field.label}", a data de fim não pode ser anterior à data de início.`);
        if (!editingManaged || start || end) result[key] = start || end ? { start, end } : null;
      } else {
        const value = String(data.get(key) || '').trim();
        if (!editingManaged || value !== '') result[key] = ['number', 'currency', 'percentage', 'rating'].includes(field.type) ? (value === '' ? null : Number(value)) : value;
      }
    }
    return result;
  }
  function applyAction(form) {
    const selected = form.querySelector('[name="__action__"]:checked');
    const action = selected?.value;
    if (!action) return;
    const summary = form.querySelector('.form-selection-summary');
    if (summary) summary.textContent = selected.dataset.summary || '';
    form.querySelectorAll('[data-record-action]').forEach((section) => {
      const active = section.dataset.recordAction === action;
      section.hidden = !active;
      section.querySelectorAll('input, select').forEach((control) => { control.disabled = !active; });
      if (active) {
        const target = section.querySelector('[name="__target__"]');
        const parent = section.querySelector('[name="__parent__"]');
        if (target) target.value = selected.dataset.target || '';
        if (parent) parent.value = selected.dataset.parent || '';
      }
    });
    form.querySelectorAll('[data-subitem-action]').forEach((section) => {
      const active = section.dataset.subitemAction === action;
      section.hidden = !active;
      section.querySelectorAll('input, select').forEach((control) => { control.disabled = !active; });
    });
    form.querySelectorAll('.form-data-step .form-question input, .form-data-step .form-question select, .form-data-step .form-question textarea, #form-questions > .form-question input, #form-questions > .form-question select, #form-questions > .form-question textarea').forEach((control) => {
      if (control.dataset.requiredOnCreate === undefined) control.dataset.requiredOnCreate = String(control.required);
      control.required = ['create', 'create_element', 'create_subitem'].includes(action) && control.dataset.requiredOnCreate === 'true';
    });
  }
  function images(form, definition) {
    const entries = [];
    for (const field of definition.fields || []) {
      if (field.type !== 'image') continue;
      const input = form.elements[field.columnId];
      for (const file of [...(input?.files || [])]) entries.push({ columnId: field.columnId, file });
    }
    return entries;
  }
  function validateImages(entries) {
    const selected = Array.isArray(entries) ? entries : [];
    if (selected.length > MAX_IMAGES) throw new Error('Envie no máximo 12 imagens por resposta.');
    let totalBytes = 0;
    for (const entry of selected) {
      const file = entry?.file;
      const size = Number(file?.size || 0);
      if (size < 1) throw new Error('Uma das imagens selecionadas está vazia.');
      if (size > MAX_IMAGE_BYTES) throw new Error('Cada imagem deve ter no máximo 6 MB.');
      if (file?.type && !IMAGE_TYPES.has(String(file.type).toLowerCase())) throw new Error('Use imagens JPG, PNG, WebP ou GIF.');
      totalBytes += size;
    }
    if (totalBytes > MAX_TOTAL_IMAGE_BYTES) throw new Error('As imagens desta resposta ultrapassam o limite total de 24 MB.');
    return selected;
  }
  const api = { TYPES, MAX_IMAGES, MAX_IMAGE_BYTES, MAX_TOTAL_IMAGE_BYTES, escape, control, markup, answers, applyAction, applyCurrentValues, images, validateImages };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.AtlasFormCore = api;
}(globalThis));
