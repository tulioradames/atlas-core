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
    await db.query(`insert into atlas_v2_items(id,board_id,group_id,parent_item_id,nome,ordem,arquivado) values
      ($1,$4,$5,null,'Elemento principal',0,false),
      ($2,$6,$7,null,'Outro quadro',0,false),
      ($3,$4,$5,null,'Arquivado',1,true)`, [parent, outside, archived, ids.board, ids.group, ids.otherBoard, ids.otherGroup]);
    await db.query(`insert into atlas_v2_items(id,board_id,group_id,parent_item_id,nome,ordem,arquivado) values
      ($1,$3,$4,$2,'Subelemento de outro quadro',0,false),
      ($5,$7,$8,$6,'Subelemento arquivado',1,true)`, [outsideChild, outside, ids.otherBoard, ids.otherGroup, archivedChild, parent, ids.board, ids.group]);
    const form = await save({ submissionMode: 'subitems', title: 'Subelementos por link' });
    assert.equal(form.submission_mode, 'subitems');
    const definition = await rpc('atlas_v2_public_form_definition', { p_token: form.token });
    assert.equal(definition.submissionMode, 'subitems');
    assert.deepEqual(definition.targets.map((target) => target.id), [parent]);

    const create = { __action__: 'create', __parent__: parent, __name__: 'Primeiro subelemento', [ids.text]: 'Novo valor' };
    const requestId = randomUUID();
    const result = await rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: requestId, p_answers: create, p_uploads: [] });
    assert.equal(result.success, true);
    const rows = (await db.query('select id,parent_item_id,board_id,group_id from atlas_v2_items where nome=$1', ['Primeiro subelemento'])).rows;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].parent_item_id, parent);
    assert.equal(rows[0].board_id, ids.board);
    assert.equal(rows[0].group_id, ids.group);
    const child = rows[0].id;
    assert.equal((await db.query('select valor from atlas_v2_item_values where item_id=$1 and column_id=$2', [child, ids.text])).rows[0].valor, 'Novo valor');
    assert.equal((await db.query('select event from forms_test_events where item_id=$1', [child])).rows[0].event, 'item_created');
    const replay = await rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: requestId, p_answers: create, p_uploads: [] });
    assert.equal(replay.replayed, true);
    assert.equal((await db.query('select count(*) n from atlas_v2_items where parent_item_id=$1 and not arquivado', [parent])).rows[0].n, 1);

    const edit = { __action__: 'edit', __target__: child, [ids.text]: 'Valor editado' };
    await rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: randomUUID(), p_answers: edit, p_uploads: [] });
    assert.equal((await db.query('select valor from atlas_v2_item_values where item_id=$1 and column_id=$2', [child, ids.text])).rows[0].valor, 'Valor editado');
    assert.equal((await db.query('select event from forms_test_events where item_id=$1 order by event desc limit 1', [child])).rows[0].event, 'item_created');
    assert.equal((await db.query('select count(*) n from forms_test_events where item_id=$1', [child])).rows[0].n, 2);
    await rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: randomUUID(), p_answers: { __action__: 'edit', __target__: child, __name__: 'Nome corrigido' }, p_uploads: [] });
    assert.equal((await db.query('select nome from atlas_v2_items where id=$1', [child])).rows[0].nome, 'Nome corrigido');
    assert.equal((await db.query('select valor from atlas_v2_item_values where item_id=$1 and column_id=$2', [child, ids.text])).rows[0].valor, 'Valor editado');
    await assert.rejects(() => rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: randomUUID(), p_answers: { ...create, __parent__: outside }, p_uploads: [] }), /elemento principal nao esta mais disponivel/);
    await assert.rejects(() => rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: randomUUID(), p_answers: { ...create, __parent__: archived }, p_uploads: [] }), /elemento principal nao esta mais disponivel/);
    await assert.rejects(() => rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: randomUUID(), p_answers: { ...edit, __target__: parent }, p_uploads: [] }), /subelemento escolhido nao esta mais disponivel/);
    await assert.rejects(() => rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: randomUUID(), p_answers: { ...edit, __target__: outsideChild }, p_uploads: [] }), /subelemento escolhido nao esta mais disponivel/);
    await assert.rejects(() => rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: randomUUID(), p_answers: { ...edit, __target__: archivedChild }, p_uploads: [] }), /subelemento escolhido nao esta mais disponivel/);
    await assert.rejects(() => rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: randomUUID(), p_answers: { ...edit, __parent__: parent }, p_uploads: [] }), /nao foi publicado/);
    await assert.rejects(() => rpc('atlas_v2_submit_public_form', { p_token: form.token, p_request_id: randomUUID(), p_answers: { ...create, extra: 'Injecao' }, p_uploads: [] }), /nao foi publicado/);
    console.log('PASS public forms subitems: create, edit, replay, events and scope guards');
  } finally { await db.close(); }
})().catch((error) => { console.error(error.stack); process.exitCode = 1; });
