'use strict';
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { formsDatabase } = require('./helpers/forms-database.cjs');

(async () => {
  const { db, ids, rpc, save } = await formsDatabase();
  const parent = randomUUID();
  const outside = randomUUID();
  const outsideChild = randomUUID();
  const archived = randomUUID();
  const archivedChild = randomUUID();
  try {
    const emptyForm = await save({ submissionMode: 'manage', title: 'Primeiro registro do setor' });
    const emptyDefinition = await rpc('atlas_v2_public_form_definition', { p_token: emptyForm.token });
    assert.deepEqual(emptyDefinition.targets, []);
    await rpc('atlas_v2_submit_public_form', { p_token: emptyForm.token, p_request_id: randomUUID(), p_answers: { __action__: 'create_element', __name__: 'Primeiro elemento', [ids.text]: 'Valor inicial' }, p_uploads: [] });
    const firstId = (await db.query('select id from atlas_v2_items where nome=$1', ['Primeiro elemento'])).rows[0].id;
    await db.query('update atlas_v2_items set arquivado=true where id=$1', [firstId]);
    await db.query(`insert into atlas_v2_items(id,board_id,group_id,parent_item_id,nome,ordem,arquivado) values
      ($1,$4,$5,null,'Elemento principal',0,false),
      ($2,$6,$7,null,'Outro quadro',0,false),
      ($3,$4,$5,null,'Arquivado',1,true)`, [parent, outside, archived, ids.board, ids.group, ids.otherBoard, ids.otherGroup]);
    await db.query(`insert into atlas_v2_items(id,board_id,group_id,parent_item_id,nome,ordem,arquivado) values
      ($1,$3,$4,$2,'Subelemento de outro quadro',0,false),
      ($5,$7,$8,$6,'Subelemento arquivado',1,true)`, [outsideChild, outside, ids.otherBoard, ids.otherGroup, archivedChild, parent, ids.board, ids.group]);
    const form = await save({ submissionMode: 'manage', title: 'Registros por link' });
    assert.equal(form.submission_mode, 'manage');
    const definition = await rpc('atlas_v2_public_form_definition', { p_token: form.token });
    assert.equal(definition.submissionMode, 'manage');
    assert.deepEqual(definition.targets.map((target) => target.id), [parent]);
    const newElement = { __action__: 'create_element', __name__: 'Novo elemento', [ids.text]: 'Valor principal' };
    await rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: randomUUID(), p_answers: newElement, p_uploads: [] });
    const createdParent = (await db.query('select id,parent_item_id from atlas_v2_items where nome=$1', ['Novo elemento'])).rows[0];
    assert.equal(createdParent.parent_item_id, null);
    await rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: randomUUID(), p_answers: { __action__: 'edit_element', __target__: createdParent.id, __name__: 'Elemento corrigido' }, p_uploads: [] });
    assert.equal((await db.query('select nome from atlas_v2_items where id=$1', [createdParent.id])).rows[0].nome, 'Elemento corrigido');
    await assert.rejects(() => rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: randomUUID(), p_answers: { __action__: 'edit_element', __target__: outside }, p_uploads: [] }), /registro escolhido nao esta mais disponivel/);

    const create = { __action__: 'create_subitem', __parent__: parent, __name__: 'Primeiro subelemento', [ids.text]: 'Novo valor' };
    const requestId = randomUUID();
    const result = await rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: requestId, p_answers: create, p_uploads: [] });
    assert.equal(result.success, true);
    const rows = (await db.query('select id,parent_item_id,board_id,group_id from atlas_v2_items where nome=$1', ['Primeiro subelemento'])).rows;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].parent_item_id, parent);
    assert.equal(rows[0].board_id, ids.board);
    assert.equal(rows[0].group_id, ids.group);
    const child = rows[0].id;
    await rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: randomUUID(), p_answers: { __action__: 'create_subitem', __parent__: createdParent.id, __name__: 'Novo subelemento', [ids.text]: 'Valor secundario' }, p_uploads: [] });
    const createdChild = (await db.query('select parent_item_id from atlas_v2_items where nome=$1', ['Novo subelemento'])).rows[0];
    assert.equal(createdChild.parent_item_id, createdParent.id);
    assert.equal((await db.query('select valor from atlas_v2_item_values where item_id=$1 and column_id=$2', [child, ids.text])).rows[0].valor, 'Novo valor');
    assert.equal((await db.query('select event from forms_test_events where item_id=$1', [child])).rows[0].event, 'item_created');
    const replay = await rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: requestId, p_answers: create, p_uploads: [] });
    assert.equal(replay.replayed, true);
    assert.equal((await db.query('select count(*) n from atlas_v2_items where parent_item_id=$1 and not arquivado', [parent])).rows[0].n, 1);

    const edit = { __action__: 'edit_subitem', __target__: child, [ids.text]: 'Valor editado' };
    await rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: randomUUID(), p_answers: edit, p_uploads: [] });
    await rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: randomUUID(), p_answers: { __action__: 'edit_subitem', __target__: child, [ids.text]: 'Valor editado' }, p_uploads: [] });
    assert.equal((await db.query('select valor from atlas_v2_item_values where item_id=$1 and column_id=$2', [child, ids.text])).rows[0].valor, 'Valor editado');
    assert.equal((await db.query('select event from forms_test_events where item_id=$1 order by event desc limit 1', [child])).rows[0].event, 'item_created');
    assert.equal((await db.query('select count(*) n from forms_test_events where item_id=$1', [child])).rows[0].n, 2);
    await rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: randomUUID(), p_answers: { __action__: 'edit_subitem', __target__: child, __name__: 'Nome corrigido' }, p_uploads: [] });
    assert.equal((await db.query('select nome from atlas_v2_items where id=$1', [child])).rows[0].nome, 'Nome corrigido');
    assert.equal((await db.query('select valor from atlas_v2_item_values where item_id=$1 and column_id=$2', [child, ids.text])).rows[0].valor, 'Valor editado');
    await assert.rejects(() => rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: randomUUID(), p_answers: { ...create, __parent__: outside }, p_uploads: [] }), /elemento principal nao esta mais disponivel/);
    await assert.rejects(() => rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: randomUUID(), p_answers: { ...create, __parent__: archived }, p_uploads: [] }), /elemento principal nao esta mais disponivel/);
    await assert.rejects(() => rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: randomUUID(), p_answers: { ...edit, __target__: parent }, p_uploads: [] }), /registro escolhido nao esta mais disponivel/);
    await assert.rejects(() => rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: randomUUID(), p_answers: { ...edit, __target__: outsideChild }, p_uploads: [] }), /registro escolhido nao esta mais disponivel/);
    await assert.rejects(() => rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: randomUUID(), p_answers: { ...edit, __target__: archivedChild }, p_uploads: [] }), /registro escolhido nao esta mais disponivel/);
    await assert.rejects(() => rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: randomUUID(), p_answers: { __action__: 'create_element', __parent__: parent, __name__: 'Invalido', [ids.text]: 'valor' }, p_uploads: [] }), /nao foi publicado/);
    await assert.rejects(() => rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: randomUUID(), p_answers: { ...edit, __parent__: parent }, p_uploads: [] }), /nao foi publicado/);
    await assert.rejects(() => rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: randomUUID(), p_answers: { ...create, extra: 'Injecao' }, p_uploads: [] }), /nao foi publicado/);
    const legacy = await save({ submissionMode: 'subitems', title: 'Link antigo de subelementos' });
    await rpc('atlas_v2_submit_public_form', { p_token: legacy.token, p_request_id: randomUUID(), p_answers: { __action__: 'create', __parent__: parent, __name__: 'Legado criado', [ids.text]: 'Valor legado' }, p_uploads: [] });
    const legacyChild = (await db.query('select id from atlas_v2_items where nome=$1', ['Legado criado'])).rows[0].id;
    await rpc('atlas_v2_submit_public_form', { p_token: legacy.token, p_request_id: randomUUID(), p_answers: { __action__: 'edit', __target__: legacyChild, __name__: 'Legado ajustado' }, p_uploads: [] });
    assert.equal((await db.query('select nome from atlas_v2_items where id=$1', [legacyChild])).rows[0].nome, 'Legado ajustado');
    await assert.rejects(() => rpc('atlas_v2_submit_public_form', { p_token: legacy.token, p_request_id: randomUUID(), p_answers: { __action__: 'create_element', __name__: 'Nao permitido', [ids.text]: 'valor' }, p_uploads: [] }), /acao valida/);
    await assert.rejects(() => rpc('atlas_v2_submit_public_form', { p_token: legacy.token, p_request_id: randomUUID(), p_answers: { __action__: 'edit_element', __target__: parent }, p_uploads: [] }), /acao valida/);
    console.log('PASS public forms subitems: create, edit, replay, events and scope guards');
  } finally { await db.close(); }
})().catch((error) => { console.error(error.stack); process.exitCode = 1; });
