'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {once}=require('node:events');
const {randomUUID}=require('node:crypto');
const {formsDatabase}=require('./helpers/forms-database.cjs');
const {createFormsServer}=require('../server-forms/server.cjs');
let chromium;
// PLAYWRIGHT_PACKAGE aponta para uma instalacao fora do projeto (o CI instala
// a versao fixada em uma pasta temporaria, sem mexer no lockfile).
({chromium}=require(process.env.PLAYWRIGHT_PACKAGE||'playwright'));
async function expectSuccess(page) {
  await page.waitForFunction(() => !document.getElementById('form-success').hidden || !document.getElementById('form-error').hidden);
  assert.equal(await page.locator('#form-error').isVisible(), false, await page.locator('#form-error').textContent());
}
(async()=>{
  const {db,ids,rpc,save,config}=await formsDatabase();
  const root=path.resolve(__dirname,'..');
  fs.mkdirSync(path.join(root,'test-results'),{recursive:true});
  const form=await save({title:'Solicitacao de visita tecnica',description:'Informe os dados para a equipe de campo.'});
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==','base64');
  const server=createFormsServer({rpc,operationalStorage:{async download(){return png;}}});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base=`http://127.0.0.1:${server.address().port}`;
  const executablePath=['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(p=>fs.existsSync(p));
  const browser=await chromium.launch({headless:true,executablePath});
  const errors=[];
  try{
    for(const width of [320,390,1440]){
      const page=await browser.newPage({viewport:{width,height:900}});page.on('pageerror',error=>errors.push(error.message));
      await page.goto(`${base}/formularios/${form.token}`);
      await page.locator('#form-content').waitFor({state:'visible'});
      await page.locator('[name="__name__"]').fill(`Cidade teste ${width}`);
      await page.locator(`[name="${ids.text}"]`).fill('Solicitacao recebida pelo formulario');
      await page.locator(`[name="${ids.number}"]`).fill('25.5');
      await page.locator(`[name="${ids.select}"]`).selectOption('Aberto');
      assert.equal(await page.locator('[name="'+ids.select+'"] option').count(),2);
      const bounds=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}));assert(bounds.scroll<=bounds.width+1);
      await page.screenshot({path:path.join(root,`test-results/forms-public-${width}.png`),fullPage:true});
      await page.locator('#form-submit').click();await page.locator('#form-success').waitFor({state:'visible'});
      const item=await db.query('select * from atlas_v2_items where nome=$1',[`Cidade teste ${width}`]);assert.equal(item.rows.length,1);
      const values=await db.query('select valor from atlas_v2_item_values where item_id=$1 and column_id=$2',[item.rows[0].id,ids.number]);assert.equal(values.rows[0].valor,25.5);
      await page.locator('#form-again').click();await page.waitForFunction(()=>!document.getElementById('form-again').disabled&&!document.getElementById('form-content').hidden);await page.locator('#form-content').waitFor({state:'visible'});
      assert.equal(await page.locator('[name="__name__"]').inputValue(),'');
      await page.close();
    }
    const existingParent=randomUUID();const existingChild=randomUUID();
    await db.query(`insert into atlas_v2_items(id,board_id,group_id,parent_item_id,nome,ordem) values
      ($1,$3,$4,null,'Elemento publicado',0),($2,$3,$4,$1,'Subelemento publicado',0)`,[existingParent,existingChild,ids.board,ids.group]);
    await db.query('insert into atlas_v2_item_values(item_id,column_id,valor) values($1,$2,$3::jsonb),($1,$4,$5::jsonb),($1,$6,$7::jsonb)',
      [existingChild,ids.text,JSON.stringify('Valor salvo no Atlas'),ids.number,'0',ids.checkbox,'false']);
    const locationId=randomUUID();
    await db.query('insert into atlas_v2_columns(id,board_id,nome,tipo) values($1,$2,$3,$4)',[locationId,ids.board,'Localizacao','location']);
    await db.query('insert into atlas_v2_item_values(item_id,column_id,valor) values($1,$2,$3::jsonb)',[existingChild,locationId,JSON.stringify('-7.12, -35.88')]);
    const imageId=randomUUID();
    await db.query('insert into atlas_v2_attachments(id,item_id,column_id,file_id,nome,mime_type) values($1,$2,$3,$4,$5,$6)',[imageId,existingChild,ids.image,'imagem-teste','Foto do Atlas.png','image/png']);
    const existingForm=await save({title:'Atualizacao de registro',description:'Escolha o registro correto.',submissionMode:'existing',fields:[...config.fields,{columnId:locationId,type:'location',label:'Localizacao',required:false,help:''}]});
    for(const width of [320,1440]){
      const page=await browser.newPage({viewport:{width,height:900}});page.on('pageerror',error=>errors.push(error.message));
      await page.goto(`${base}/formularios/${existingForm.token}`);await page.locator('#form-content').waitFor({state:'visible'});
      assert.equal(await page.locator('[name="__name__"]').count(),0);assert((await page.locator('[name="__target__"]').count())>=2);
      await page.getByText('Subelemento publicado',{exact:true}).click();
      await page.locator(`[data-current-for="${ids.text}"]`).waitFor({state:'visible'});
      if(width===1440){
        const columns=await page.evaluate(()=>{const left=document.querySelector('.form-workspace > .form-targets').getBoundingClientRect();const right=document.querySelector('.form-workspace > .form-data-step').getBoundingClientRect();return {leftRight:left.right,rightLeft:right.left};});
        assert(columns.leftRight<columns.rightLeft,'Record selector and fields must be side by side');
      }else{
        assert.equal(await page.locator('.form-back-to-records').isVisible(),true);
      }
      assert.match(await page.locator(`[data-current-for="${ids.text}"]`).textContent(),width===320?/Valor salvo no Atlas/:/Preenchido no layout 320/);
      assert.match(await page.locator(`[data-current-for="${ids.number}"]`).textContent(),/No Atlas: 0/);
      assert.match(await page.locator(`[data-current-for="${ids.checkbox}"]`).textContent(),/No Atlas: Não/);
      assert.match(await page.locator('.form-current-name').textContent(),/Subelemento publicado/);
      const map=page.locator(`[data-current-for="${locationId}"] iframe`);
      assert.match(await map.getAttribute('src'),/maps\.google\.com\/maps\?q=-7\.12%2C-35\.88/);
      const photo=page.locator(`[data-current-for="${ids.image}"] img`);
      await photo.waitFor();
      await page.waitForFunction((id)=>document.querySelector(`[data-current-for="${id}"] img`)?.naturalWidth===1,ids.image);
      assert.match(await photo.getAttribute('src'),new RegExp(imageId));
      await page.locator(`[data-current-for="${ids.image}"] .form-image-preview`).click();
      assert.equal(await page.locator('#form-image-dialog').isVisible(),true);
      await page.locator('.form-image-dialog-close').click();
      assert.equal(await page.locator(`[name="${ids.text}"]`).inputValue(),'');
      await page.locator(`[name="${ids.text}"]`).fill(`Preenchido no layout ${width}`);
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
      await page.screenshot({path:path.join(root,`test-results/forms-existing-${width}.png`),fullPage:true});
      await page.locator('#form-submit').click();await page.locator('#form-success').waitFor({state:'visible'});
      const value=await db.query('select valor from atlas_v2_item_values where item_id=$1 and column_id=$2',[existingChild,ids.text]);
      assert.equal(value.rows[0].valor,`Preenchido no layout ${width}`);await page.close();
    }
    const subitemForm=await save({title:'Registros por link',submissionMode:'manage'});
    for(const width of [320]){
      const subpage=await browser.newPage({viewport:{width,height:900}});subpage.on('pageerror',error=>errors.push(error.message));
      await subpage.goto(base+'/formularios/'+subitemForm.token);await subpage.locator('#form-content').waitFor({state:'visible'});
      assert((await subpage.locator('[name="__action__"]').count())>=4);
      assert.equal(await subpage.locator('.form-board-child').count(),1);
      assert.match(await subpage.locator('.form-selection-summary').textContent(),/Novo elemento/);
      await subpage.screenshot({path:path.join(root,'test-results/forms-managed-mobile.png'),fullPage:true});
      await subpage.setViewportSize({width:1440,height:900});
      assert.equal(await subpage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
      await subpage.screenshot({path:path.join(root,'test-results/forms-managed-desktop.png'),fullPage:true});
      await subpage.setViewportSize({width,height:900});
      await subpage.locator('[data-record-action="create_element"] [name="__name__"]').fill('Elemento pelo link '+width);
      await subpage.locator('[name="'+ids.text+'"]').fill('Valor principal');
      await subpage.locator('#form-submit').click();await expectSuccess(subpage);
      const newParent=(await db.query('select id,parent_item_id from atlas_v2_items where nome=$1',['Elemento pelo link '+width])).rows[0];
      assert.equal(newParent.parent_item_id,null);
      await subpage.locator('#form-again').click();await subpage.waitForFunction(()=>!document.getElementById('form-again').disabled&&!document.getElementById('form-content').hidden);
      await subpage.locator(`[name="__action__"][value="create_subitem"][data-parent="${newParent.id}"]`).waitFor();
      await subpage.locator(`[name="__action__"][value="edit_element"][data-target="${existingParent}"]`).check();
      assert.equal(await subpage.locator('[data-record-action="edit_element"] [name="__target__"]').inputValue(),existingParent);
      await subpage.locator('[data-record-action="edit_element"] [name="__name_edit__"]').fill('Elemento ajustado '+width);
      const invalidEditControls = await subpage.locator('#public-form :invalid').evaluateAll((controls) => controls.map((control) => ({name:control.name,disabled:control.disabled,required:control.required,value:control.value})));
      assert.deepEqual(invalidEditControls, []);
      await subpage.locator('#form-submit').click();await expectSuccess(subpage);
      assert.equal((await db.query('select nome from atlas_v2_items where id=$1',[existingParent])).rows[0].nome,'Elemento ajustado '+width);
      await subpage.locator('#form-again').click();await subpage.waitForFunction(()=>!document.getElementById('form-again').disabled&&!document.getElementById('form-content').hidden);
      await subpage.locator(`[name="__action__"][value="create_subitem"][data-parent="${existingParent}"]`).check();
      assert.equal(await subpage.locator('[data-record-action="create_subitem"] [name="__parent__"]').inputValue(),existingParent);
      await subpage.locator('[data-record-action="create_subitem"] [name="__name__"]').fill('Criado pelo link '+width);
      await subpage.locator('[name="'+ids.text+'"]').fill('Valor de criacao');
      assert.equal(await subpage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
      await subpage.locator('#form-submit').click();await expectSuccess(subpage);
      const created=(await db.query('select id,parent_item_id from atlas_v2_items where nome=$1',['Criado pelo link '+width])).rows[0];
      assert.equal(created.parent_item_id,existingParent);
      await subpage.locator('#form-again').click();await subpage.waitForFunction(()=>!document.getElementById('form-again').disabled&&!document.getElementById('form-content').hidden);
      await subpage.locator(`[name="__action__"][value="edit_subitem"][data-target="${existingChild}"]`).check();
      assert.equal(await subpage.locator('[data-record-action="create_subitem"] [name="__parent__"]').isDisabled(),true);
      assert.equal(await subpage.locator('[data-record-action="edit_subitem"] [name="__target__"]').inputValue(),existingChild);
      await subpage.locator(`[data-current-for="${ids.text}"]`).waitFor({state:'visible'});
      assert.match(await subpage.locator(`[data-current-for="${ids.text}"]`).textContent(),/Preenchido no layout 1440/);
      assert.equal(await subpage.locator(`[name="${ids.text}"]`).inputValue(),'');
      await subpage.setViewportSize({width:1440,height:900});
      await subpage.screenshot({path:path.join(root,'tests/forms-managed-current-desktop.png'),fullPage:true});
      await subpage.setViewportSize({width,height:900});
      await subpage.locator('[name="'+ids.text+'"]').fill('Editado pelo link '+width);
      await subpage.locator('#form-submit').click();await expectSuccess(subpage);
      assert.equal((await db.query('select valor from atlas_v2_item_values where item_id=$1 and column_id=$2',[existingChild,ids.text])).rows[0].valor,'Editado pelo link '+width);
      await subpage.locator('#form-again').click();await subpage.waitForFunction(()=>!document.getElementById('form-again').disabled&&!document.getElementById('form-content').hidden);
      await subpage.locator(`[name="__action__"][value="edit_subitem"][data-target="${existingChild}"]`).check();
      await subpage.waitForFunction(id=>document.querySelector('[data-record-action="edit_subitem"] [name="__target__"]')?.value===id,existingChild);
      assert.equal(await subpage.locator('[data-record-action="edit_subitem"] [name="__target__"]').inputValue(),existingChild);
      await subpage.locator('[data-record-action="edit_subitem"] [name="__name_edit__"]').fill('Nome ajustado '+width);
      assert.equal(await subpage.locator('[name="'+ids.text+'"]').getAttribute('required'),null);
      await subpage.locator('#form-submit').click();
      await subpage.waitForFunction(()=>!document.getElementById('form-success').hidden || !document.getElementById('form-error').hidden);
      assert.equal(await subpage.locator('#form-error').isVisible(),false,await subpage.locator('#form-error').textContent());
      assert.equal((await db.query('select nome from atlas_v2_items where id=$1',[existingChild])).rows[0].nome,'Nome ajustado '+width);
      assert.equal((await db.query('select valor from atlas_v2_item_values where item_id=$1 and column_id=$2',[existingChild,ids.text])).rows[0].valor,'Editado pelo link '+width);
      await subpage.close();
    }
    for(let index=0;index<36;index++){
      await db.query('insert into atlas_v2_items(id,board_id,group_id,nome,ordem) values($1,$2,$3,$4,$5)',
        [randomUUID(),ids.board,ids.group,`Registro longo ${index}`,index+1]);
    }
    const longForm=await save({title:'Lista extensa',submissionMode:'manage'});
    for(const width of [320,1440]){
      const listPage=await browser.newPage({viewport:{width,height:900}});
      await listPage.goto(`${base}/formularios/${longForm.token}`);
      await listPage.locator('.form-board-new').waitFor({state:'visible'});
      const layout=await listPage.locator('.form-board').evaluate(board=>{
        board.scrollTop=board.scrollHeight;
        const button=board.querySelector('.form-board-new');
        const bounds=board.getBoundingClientRect();
        const buttonBounds=button.getBoundingClientRect();
        return {scrollTop:board.scrollTop,boardTop:bounds.top,boardBottom:bounds.bottom,buttonTop:buttonBounds.top,buttonBottom:buttonBounds.bottom,position:getComputedStyle(button).position};
      });
      assert(layout.scrollTop>0,`The ${width}px record list must scroll`);
      assert.equal(layout.position,'sticky');
      assert(layout.buttonTop>=layout.boardTop-1 && layout.buttonBottom<=layout.boardBottom+1,
        `New element must stay visible in the ${width}px record list: ${JSON.stringify(layout)}`);
      await listPage.close();
    }
    const legacyForm=await save({title:'Link antigo',submissionMode:'subitems'});
    const legacyPage=await browser.newPage();
    await legacyPage.goto(base+'/formularios/'+legacyForm.token);
    await legacyPage.locator('#form-content').waitFor({state:'visible'});
    assert.equal(await legacyPage.locator('[name="__action__"]').count(),2);
    assert.equal(await legacyPage.locator('[name="__action__"][value="create_element"]').count(),0);
    await legacyPage.close();
    // Exercise the real builder module with a local Supabase adapter. No service
    // key or real account is used in this browser-only fixture.
    const page=await browser.newPage({viewport:{width:390,height:844}});page.on('pageerror',error=>errors.push(error.message));
    await page.route(`${base}/builder`,route=>route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="pt-BR"><meta name="viewport" content="width=device-width,initial-scale=1"><body><div id="atlas-v2-overlay-root"></div><p id="toast"></p></body></html>'}));
    await page.goto(base+'/builder');
    await page.addStyleTag({path:path.join(root,'css/v2.css')});await page.addStyleTag({path:path.join(root,'css/public-forms-manager.css')});
    await page.addScriptTag({path:path.join(root,'public-forms/form-core.js')});await page.addScriptTag({path:path.join(root,'js/public-forms-manager.js')});
    await page.addScriptTag({path:path.join(root,'assets/vendor/lucide.min.js')});
    await page.exposeFunction('testFormsRpc',async(name,params)=>{try{return {data:await rpc(name,params,'authenticated',ids.manager),error:null};}catch(error){return{data:null,error:{message:error.message}};}});
    await page.exposeFunction('testFormsList',async()=>({data:(await db.query('select * from atlas_v2_public_forms where board_id=$1 and deleted_at is null',[ids.board])).rows,error:null}));
    await page.evaluate(async({ids,base})=>{
      const draw=({title,body,actions})=>{document.getElementById('atlas-v2-overlay-root').innerHTML=`<div class="atlas-v2-overlay"><aside class="atlas-v2-drawer" role="dialog"><header class="atlas-v2-drawer-head"><h2>${title}</h2></header><div class="atlas-v2-drawer-body">${body}</div><footer class="atlas-v2-drawer-foot">${actions}</footer></aside></div>`;};
      const query={select(){return this;},eq(){return this;},is(){return this;},order(){return window.testFormsList();}};
      await AtlasPublicForms.open({client:{from(){return query;},rpc:window.testFormsRpc},board:{id:ids.board,name:'Quadro de formularios',groups:[{id:ids.group,name:'Recebidos'}],columns:[{id:ids.text,name:'Descricao',type:'text',required:true},{id:ids.number,name:'Quantidade',type:'number'}]},publicOrigin:base,drawer:draw,modal:draw,icons(){lucide.createIcons();},toast(message){document.getElementById('toast').textContent=message;},audit(){}});
    },{ids,base});
    await page.locator('[data-form-action="new"]').click();
    assert.equal(await page.locator('#atlas-form-publication-label').textContent(),'Salvar rascunho');
    assert.equal(await page.locator('[name="active"]').isChecked(),false);
    await page.locator('[name="title"]').fill('Formulario construido no Atlas');
    await page.locator('[form="atlas-public-form-editor"]').click();
    await page.waitForFunction(()=>document.getElementById('toast').textContent.includes('Rascunho salvo'));
    const paused=(await db.query('select * from atlas_v2_public_forms where title=$1',['Formulario construido no Atlas'])).rows[0];assert.equal(paused.active,false);
    await assert.rejects(()=>rpc('atlas_v2_public_form_definition',{p_token:paused.token}),/indisponivel/);
    assert.equal(await page.locator('[data-form-action="copy-draft"]').isDisabled(),true);
    assert.match(await page.locator('.atlas-form-publication-status').textContent(),/Pausado/);
    await page.locator('[name="active"]').check();
    assert.equal(await page.locator('#atlas-form-publication-label').textContent(),'Publicar formulário');
    await page.locator('[name="label-0"]').fill('Descreva a solicitacao');
    await page.locator('[data-form-action="preview"]').click();
    assert.equal(await page.getByLabel('Descreva a solicitacao').count(),1);
    await page.locator('[data-form-action="return-editor"]').click();
    assert.equal(await page.locator('[name="label-0"]').inputValue(),'Descreva a solicitacao');
    assert.equal(await page.locator('#atlas-form-publication-label').textContent(),'Publicar formulário');
    assert.match(await page.locator('.atlas-form-publication-status').textContent(),/Pausado/);
    assert.equal(await page.locator('[data-form-action="copy-draft"]').isDisabled(),true);
    assert.equal((await db.query('select active from atlas_v2_public_forms where id=$1',[paused.id])).rows[0].active,false);
    const bounds=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth}));assert(bounds.scroll<=bounds.width+1);
    await page.screenshot({path:path.join(root,'test-results/forms-builder-mobile.png'),fullPage:true});
    await page.locator('[form="atlas-public-form-editor"]').click();
    await page.waitForFunction(()=>document.getElementById('toast').textContent.includes('publicado'));
    const saved=(await db.query('select * from atlas_v2_public_forms where title=$1',['Formulario construido no Atlas'])).rows[0];assert(saved.active);assert.equal(saved.fields[0].label,'Descreva a solicitacao');
    assert.equal(saved.id,paused.id);assert.equal(saved.token,paused.token);
    assert.equal(await page.locator('[data-form-action="copy-draft"]').isDisabled(),false);
    assert.match(await page.locator('.atlas-form-publication-status').textContent(),/Publicado/);
    await page.locator('[name="submissionMode"][value="existing"]').check();
    assert.equal(await page.locator('[name="nameLabel"]').count(),0);
    await page.locator('[data-form-action="preview"]').click();
    assert.equal(await page.getByText('Elemento de exemplo',{exact:true}).count(),1);
    assert.equal(await page.getByText('Subelemento de exemplo',{exact:true}).count(),1);
    await page.locator('[data-form-action="return-editor"]').click();
    await page.locator('[form="atlas-public-form-editor"]').click();
    await page.waitForFunction(()=>document.getElementById('toast').textContent.includes('publicado'));
    assert.equal((await db.query('select submission_mode from atlas_v2_public_forms where id=$1',[saved.id])).rows[0].submission_mode,'existing');
    await page.locator('[name="submissionMode"][value="manage"]').check();
    await page.locator('[data-form-action="preview"]').click();
    assert.equal(await page.locator('.atlas-forms-preview .form-board-add').count(),1);
    await page.locator('.atlas-forms-preview [name="__action__"][value="edit_element"][data-target="preview-element"]').check();
    assert.equal(await page.locator('.atlas-forms-preview [data-record-action="edit_element"]').isVisible(),true);
    assert.equal(await page.locator('.atlas-forms-preview [data-record-action="create_element"]').isVisible(),false);
    await page.locator('[data-form-action="return-editor"]').click();
    await page.locator('[form="atlas-public-form-editor"]').click();
    await page.waitForFunction(()=>document.getElementById('toast').textContent.includes('publicado'));
    assert.equal((await db.query('select submission_mode from atlas_v2_public_forms where id=$1',[saved.id])).rows[0].submission_mode,'manage');
    await page.locator('[name="active"]').uncheck();
    assert.equal(await page.locator('#atlas-form-publication-label').textContent(),'Pausar e salvar');
    await page.locator('[name="active"]').check();
    await page.setViewportSize({width:320,height:844});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true);
    await page.locator('[name="title"]').fill('Nao salvo');
    assert.equal(await page.evaluate(()=>AtlasPublicForms.hasUnsavedDraft()),true);
    await page.locator('[data-form-action="back"]').click();await page.locator('[data-form-action="return-editor"]').click();
    assert.equal(await page.locator('[name="title"]').inputValue(),'Nao salvo');
    await page.close();assert.deepEqual(errors,[]);
    console.log('PASS public forms browser: create/existing submissions, parent/subitem selection, 320/390/1440 layouts, builder preview/save and dirty draft');
  }finally{await browser.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await db.close();}
})().catch(error=>{console.error(error.stack);process.exitCode=1;});
