const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

let chromium;
try { ({ chromium } = require('playwright')); }
catch (_) {
  chromium = require(path.join(process.env.USERPROFILE || '', '.cache', 'codex-runtimes', 'codex-primary-runtime', 'dependencies', 'node', 'node_modules', 'playwright')).chromium;
}

(async () => {
  const root = path.resolve(__dirname, '..');
  const executablePath = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe']
    .find((candidate) => fs.existsSync(candidate));
  const browser = await chromium.launch({ headless: true, executablePath });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    await page.route('**/js/v2.js*', route => {
      const source = fs.readFileSync(path.join(root, 'js/v2.js'), 'utf8');
      return route.fulfill({ contentType: 'application/javascript', body: source.replace('window.__ATLAS_TEST__ = {', 'window.__ATLAS_TEST__ = { prepareAssistantAction, selected: runtime.selectedItems, board: () => findBoard().board, groups: () => findBoard().board.groups.map(g => g.name),') });
    });
    await page.goto(`${pathToFileURL(path.join(root, 'index.html')).href}?atlasTest=1`, { waitUntil: 'load' });
    await page.locator('[data-action="open-sidebar"]').click();
    await page.locator('.atlas-v2-module-row[data-action="toggle-module"]').first().click();
    await page.locator('.atlas-v2-board-row[data-action="open-board"]').first().click();
    page.setDefaultTimeout(4500);
    await page.locator('.atlas-v2-toolbar-main [data-action="import"]').click();
    const values = ['Em vistoria externa', 'Concluído', '0', 'Aguardando <equipe>', 'Em vistoria externa'];
    const csv = ['Nome,Status', ...values.map((value,i) => 'TestePlanilha'+i+','+value)].join('\n');
    await page.setInputFiles('#atlas-v2-import-form [name=file]', { name:'teste.csv', mimeType:'text/csv', buffer:Buffer.from('\uFEFF'+csv) });
    await page.locator('button[form="atlas-v2-import-form"]').click();
    await page.locator('button[form="atlas-v2-import-confirm-form"]').click();
    for (const [i,value] of values.entries()) {
      const row = page.locator('.atlas-v2-item-row').filter({has:page.locator('input[value="TestePlanilha'+i+'"]')});
      const statuses = await row.locator('select.atlas-v2-status').evaluateAll(nodes => nodes.map(node => node.value));
      assert.ok(statuses.includes(value), JSON.stringify({value,statuses,errors}));
    }
    await page.evaluate(() => {
      window.AtlasHelp.start({getToken: () => 'test', boardId: () => document.querySelector('.atlas-v2-board-row.is-active')?.dataset.boardId,
        columns: () => window.__ATLAS_TEST__.board().columns.map(c=>c.name), prepare: window.__ATLAS_TEST__.prepareAssistantAction});
      const original = window.fetch;
      window.fetch = (url, opts) => url === '/atlas-api/v1/help/ask'
        ? Promise.resolve(Response.json({answer:'Confira', proposal:{action:'group', name:'Vistorias ABC'}}))
        : original(url, opts);
      document.querySelector('#atlas-help-toggle').click();
    });
    const provider=page.getByLabel('Modo da Íris');
    const authorization=page.locator('#atlas-help .atlas-help-consent input[type=checkbox]');
    assert.equal(await provider.inputValue(),'groq');
    assert.equal(await authorization.isChecked(),false);
    await provider.selectOption('auto');
    await authorization.check();
    await page.evaluate(()=>{
      window.AtlasHelp.stop();
      window.AtlasHelp.start({getToken: () => 'test', boardId: () => document.querySelector('.atlas-v2-board-row.is-active')?.dataset.boardId,
        columns: () => window.__ATLAS_TEST__.board().columns.map(c=>c.name), prepare: window.__ATLAS_TEST__.prepareAssistantAction});
      document.querySelector('#atlas-help-toggle').click();
    });
    assert.equal(await provider.inputValue(),'groq');
    assert.equal(await authorization.isChecked(),false);
    await provider.selectOption('auto');
    await authorization.check();
    for (const label of ['Cancelar','Confirmar','Confirmar']) {
      await page.locator('#atlas-help-question').fill('Crie um setor chamado Vistorias ABC');
      await page.locator('#atlas-help button[type=submit]').click();
      await page.locator('#atlas-help').getByRole('button',{name:label, exact:true}).click();
      const count = await page.evaluate(() => window.__ATLAS_TEST__.groups().filter(name => name === 'Vistorias ABC').length);
      assert.equal(count, label === 'Cancelar' ? 0 : 1);
    }
    await page.locator('#atlas-help .atlas-help-consent input[type=checkbox]').uncheck();
    const ids = await page.evaluate(() => {
      const board = window.__ATLAS_TEST__.board();
      board.columns.push({id:'nome', name:'Nome', type:'text'}, {id:'cidade', name:'Cidade', type:'text'});
      const rows = board.groups.flatMap(g => g.items).filter(row => row.name.startsWith('TestePlanilha'));
      rows.forEach((row, i) => {
        row.name = i < 2 ? 'Cidade A' : i < 4 ? 'Cidade B' : 'Cidade C';
        row.values.pop = i === 3 ? '' : 'POP ' + i;
      });
      return rows.slice(0,2).map(row => row.id);
    });
    const request = "Quero que voce pegue o campo registro como item e o nome dos pop's sejam sub-itens dele, alem disso cidades com o nome duplicado agrupe em um só";
    const askHierarchy = async q => {
      await page.locator('#atlas-help-question').fill(q);
      await page.locator('#atlas-help button[type=submit]').click();
      await page.locator('#atlas-help button[type=submit]:enabled').waitFor();
      return page.locator('.atlas-help-answer').last().innerText();
    };
    assert.match(await askHierarchy(request), /coluna de POP/i);
    await page.evaluate(() => window.__ATLAS_TEST__.board().columns.push({id:'pop', name:'Nome POP', type:'text'}));
    await page.evaluate(() => window.__ATLAS_TEST__.board().columns.push({id:'other', name:'Nome dos POPs', type:'text'}));
    assert.match(await askHierarchy(request.replace("pop's", 'POP’s')), /mais de uma coluna de POP/i);
    await page.getByLabel('Coluna dos subelementos').last().selectOption({label:'Nome POP'});
    await page.locator('#atlas-help').getByText(/Cidade A → POP 0, POP 1/).last().waitFor();
    await page.locator('#atlas-help').getByRole('button',{name:'Cancelar',exact:true}).click();
    await page.evaluate(() => window.__ATLAS_TEST__.board().columns.pop());
    assert.match(await askHierarchy('Agora faz cada cidade virar pai e os POPs virarem filhos'), /Cidade A → POP 0, POP 1/);
    await page.locator('#atlas-help').getByRole('button',{name:'Cancelar',exact:true}).click();
    assert.match(await askHierarchy('Me mostra se tem registros duplicados'), /Cidade A/);
    for (const label of ['Cancelar','Confirmar']) {
      await page.locator('#atlas-help-question').fill(label === 'Confirmar' ? request :
        'quero que voce unifique toda a coluna registro que estiverem o mesmo nome. E a coluna nome pop fique como sub elemento');
      await page.locator('#atlas-help button[type=submit]').click();
      await page.locator('#atlas-help').getByText(/Cidade A → POP 0, POP 1/).last().waitFor();
      await page.locator('#atlas-help').getByRole('button',{name:label,exact:true}).click();
      const rows = await page.evaluate(() => window.__ATLAS_TEST__.board().groups.flatMap(g => g.items).filter(row => row.name.startsWith('Cidade ')));
      assert.equal(rows.filter(r => r.name === 'Cidade B').length, 2);
      const a = rows.filter(r => r.name === 'Cidade A');
      assert.equal(a.length, label === 'Cancelar' ? 2 : 1);
      if (label === 'Confirmar') {
        assert.deepEqual(a[0].subitems.map(row => row.id), ids);
        assert.deepEqual(a[0].subitems.map(row => row.name), ['POP 0','POP 1']);
      }
    }
    const preview = await askHierarchy('Quero que tansforme a coluna NOME POP no sub-elemento da Coluna Registro');
    assert.match(preview, /Cidade C → POP 4/);
    assert.match(preview, /hierarquia existente/);
    await page.locator('#atlas-help').getByRole('button',{name:'Confirmar',exact:true}).click();
    await page.locator('#atlas-help').getByText(/Agrupamento concluído: 1 principais e 1 subelementos/).waitFor();
    assert.deepEqual(await page.evaluate(() => window.__ATLAS_TEST__.board().groups.flatMap(g => g.items)
      .filter(r=>r.name==='Cidade C').map(r=>r.subitems.map(s=>s.name))), [['POP 4']]);
    await page.evaluate(()=>{
      const board=window.__ATLAS_TEST__.board();
      board.columns.push({id:'state',name:'UF',type:'text'});
      const parent=board.groups.flatMap(g=>g.items).find(r=>r.name==='Cidade A');
      parent.name='Queimadas';
      parent.values={nome:'Manter'};
      parent.subitems=Array.from({length:4},(_,i)=>({...parent.subitems[i%2],id:'test'+i,name:'Ponto '+i,values:{state:i?'BA':'PB'}}));
    });
    await askHierarchy('Quero separar os elementos de Queimadas, um para a Bahia e outro para a Paraíba');
    const editor=page.locator('.iris-split').last();
    assert.equal(await editor.getByLabel('Elemento original').inputValue(),'Queimadas - PB');
    assert.equal(await editor.locator('input:checked').count(),3);
    await editor.getByText('Ver prévia').click();
    await page.locator('#atlas-help').getByRole('button',{name:'Cancelar',exact:true}).click();
    const result=()=>page.evaluate(()=>window.__ATLAS_TEST__.board().groups.flatMap(g=>g.items)
      .filter(r=>r.name.startsWith('Queimadas')).map(r=>[r.name,r.values.nome||'',r.subitems.map(c=>c.id)]));
    assert.deepEqual(await result(),[['Queimadas','Manter',['test0','test1','test2','test3']]]);
    await editor.getByText('Ver prévia').click();
    await page.locator('#atlas-help').getByRole('button',{name:'Confirmar',exact:true}).click();
    await page.getByText(/Separação concluída:/).last().waitFor();
    assert.deepEqual(await result(),[['Queimadas - PB','Manter',['test0']],['Queimadas - BA','',['test1','test2','test3']]]);
    await page.evaluate(()=>{window.__ATLAS_TEST__.board().columns=window.__ATLAS_TEST__.board().columns.filter(c=>c.id!=='state');});
    await askHierarchy('Divida o elemento Queimadas - BA em dois');
    assert.equal(await editor.locator('input:checked').count(),0);
    assert.equal(await editor.getByText('Ver prévia').isDisabled(),true);
    await editor.getByLabel('Novo elemento').fill('Outra cidade');
    await editor.locator('input[type=checkbox]').first().check();
    assert.equal(await editor.getByText('Ver prévia').isEnabled(),true);
    await editor.getByText('Ver prévia').click();
    await page.locator('#atlas-help').getByRole('button',{name:'Cancelar',exact:true}).click();
    assert.equal((await result()).length,2);
    await page.evaluate(() => {
      const api = window.__ATLAS_TEST__, board = api.board();
      const sector = board.groups[0];
      board.columns = [{id:'s',name:'Status',type:'status', options:['Aberto','Fechado']},{id:'v',name:'Valor',type:'number'}];
      sector.items = [10,20].map((v,i)=>({id:'demo'+i,groupId:sector.id,name:'Repetido',values:{v,s:'Aberto'},subitems:[]}));
      sector.items.forEach(r=>api.selected.add(r.id));
    });
    const ask = async q => {
      await page.locator('#atlas-help-question').fill(q);
      await page.locator('#atlas-help button[type=submit]').click();
      await page.locator('#atlas-help button[type=submit]:enabled').waitFor();
      return page.locator('.atlas-help-answer').last();
    };
    assert.match(await (await ask('Analise a seleção')).innerText(),/Repetido × 2/);
    await page.evaluate(()=>{
      const board=window.__ATLAS_TEST__.board();
      board.columns.push({id:'cost',name:'Custo',type:'number'});
      board.groups[0].items.forEach(r=>r.values.cost=7);
      window.beforeLesson=window.fetch;
      window.fetch=async()=>Response.json({ok:true,answer:'Pedido não reconhecido.'});
    });
    await page.locator('#atlas-help .atlas-help-consent input[type=checkbox]').check();
    const missed=await ask('Fecha a conta de Valor');
    await missed.getByLabel('Corrigir interpretação').selectOption('sum');
    await page.locator('#atlas-help button[type=submit]:enabled').waitFor();
    assert.match(await page.locator('.atlas-help-answer').last().innerText(),/Soma de Valor: 30/);
    const learned=await ask('Fecha a conta de Custo');
    assert.match(await learned.innerText(),/Soma de Custo: 14/);
    await learned.getByLabel('Corrigir interpretação').selectOption('clear');
    assert.match(await (await ask('Fecha a conta de Custo')).innerText(),/Pedido não reconhecido/);
    await page.evaluate(()=>{window.fetch=window.beforeLesson;});
    const mode=page.getByLabel('Modo da Íris');
    await mode.selectOption('groq');
    assert.equal(await page.locator('#atlas-help .atlas-help-consent input[type=checkbox]').isChecked(),false);
    await page.evaluate(()=>{
      window.probes=[];
      window.fetch=async(url,opts)=>{
        const body=JSON.parse(opts.body);
        if(body.mode==='memory')return Response.json({ok:true});
        window.probes.push(body);
        return Response.json({provider:'groq',answer:'',proposal:{action:'operation'},contextQuestion:'Some a coluna Custo'});
      };
    });
    await ask('Qual o total geral de Custo?');
    assert.equal(await page.evaluate(()=>window.probes.length),0);
    await page.locator('#atlas-help .atlas-help-consent input[type=checkbox]').check();
    assert.match(await (await ask('Qual o total geral de Custo?')).innerText(),/Soma de Custo: 14/);
    assert.equal(await page.evaluate(()=>window.probes[0].consent),'groq');
    await mode.selectOption('auto');
    await page.evaluate(()=>{window.fetch=window.beforeLesson;});
    await page.locator('#atlas-help .atlas-help-consent input[type=checkbox]').uncheck();
    assert.match(await (await ask('Some a coluna Valor dos selecionados')).innerText(),/Valor: 30/);
    assert.match(await (await ask('Qual a média de Valor dos selecionados?')).innerText(),/Valor: 15/);
    for (const step of ['cancel','stale','apply']) {
      const card = await ask(step === 'cancel' ? 'Quero que você marque os itens selecionados como Fechado.'
        : step === 'stale' ? 'Pode deixar as linhas selecionadas com status Fechado?' : 'Altere o status dos selecionados para Fechado');
      assert.match(await card.innerText(),/Aberto → Fechado/);
      if (step === 'stale') await page.evaluate(()=>window.__ATLAS_TEST__.selected.clear());
      await card.getByText(step === 'cancel' ? 'Cancelar' : 'Confirmar',{exact:true}).click();
      if (step === 'stale') assert.match(await card.innerText(),/expirou/);
      const statuses = await page.evaluate(()=>window.__ATLAS_TEST__.board().groups[0].items.map(r=>{
        window.__ATLAS_TEST__.selected.add(r.id);
        return r.values.s;
      }));
      assert.deepEqual(statuses, Array(2).fill(step==='apply'?'Fechado':'Aberto'));
    }
    await page.evaluate(() => {
      const board = window.__ATLAS_TEST__.board();
      board.columns.push({id:'date',type:'date',name:'Prazo'});
      board.columns[0].options=[{label:'Aberto',done:false},{label:'Fechado',done:true}];
      const [a,b] = board.groups[0].items;
      a.values.date=b.values.date='2020-01-01';
      a.values.s='Aberto';
      a.subitems=[{...a,id:'child-demo',name:'Filho',subitems:[]}];
      window.fetch = async () => Response.json({answer:'Prévia',proposal:{action:'build-dashboard',conditions:['late'],groupBy:'sector'}});
    });
    await page.locator('#atlas-help .atlas-help-consent input[type=checkbox]').check();
    const prompt = 'Crie um dashboard com as obras atrasadas por setor';
    const plan = await ask(prompt);
    assert.match(await plan.innerText(),/Em atraso: 1/);
    await plan.getByText('Confirmar',{exact:true}).click();
    const section = page.locator('.atlas-v2-dashboard-section').first();
    await section.waitFor();
    assert.equal(await section.locator('.atlas-v2-dashboard-number').innerText(),'1');
    assert.equal(await section.locator('.atlas-v2-dashboard-bars b').first().innerText(),'1');
    assert.match(await (await ask(prompt)).innerText(),/já contém/);
    await page.evaluate(()=> {
      window.__ATLAS_TEST__.board().groups[0].items[0].values.s='Fechado';
      document.querySelector('[data-action="change-view"][data-view="dashboard"]').click();
    });
    assert.equal(await section.locator('.atlas-v2-dashboard-number').innerText(),'0');
    const sectionIds = await page.evaluate(()=>{
      const sections=window.__ATLAS_TEST__.board().settings.dashboardSections;
      window.fetch=async (_,opts)=>{
        const body=JSON.parse(opts.body);
        if (!body.memory) throw new Error('Faltou memória');
        if (body.mode==='memory') return Response.json({ok:true});
        return Response.json({answer:'Prévia',proposal:{action:'refine-dashboard',sectionId:sections[0].id,groupBy:'status'}});
      };
      return sections.map(s=>s.id);
    });
    const refine=await ask('Agora separe por status');
    await refine.getByText('Confirmar',{exact:true}).click();
    await page.waitForFunction(()=>window.__ATLAS_TEST__.board().settings.dashboardSections[0].widgets.some(w=>w.breakdown==='status'),null,{timeout:5000});
    assert.deepEqual(await page.evaluate(()=>window.__ATLAS_TEST__.board().settings.dashboardSections.map(s=>s.id)),sectionIds);
    await page.evaluate(()=>{
      window.fetch=async (_,opts)=>{
        const body=JSON.parse(opts.body);
        if (body.history) return Response.json({ok:true,turns:[{id:'1',question:'Importar planilha',answer:'<b>Texto seguro</b>',created_at:new Date()}],more:false});
        return Response.json({ok:true});
      };
    });
    await page.getByRole('button',{name:'Histórico de conversas'}).click();
    assert.equal(await page.locator('.atlas-help-archive article p').innerText(),'<b>Texto seguro</b>');
    assert.equal(await page.locator('.atlas-help-archive b').count(),0);
    await page.getByRole('button',{name:'Histórico de conversas'}).click();
    await page.evaluate(()=>{
      window.fetch=async (_,opts)=>{
        const body=JSON.parse(opts.body);
        if (body.mode==='memory') return Response.json({ok:true});
        if (!body.free || body.plan) throw Error();
        return new Response('{"waiting":true}\n{"text":"Vamos "}\n{"text":"conversar."}\n{"done":true}\n',{headers:{'Content-Type':'application/x-ndjson'}});
      };
    });
    await page.getByRole('combobox',{name:'Modo da Íris'}).selectOption('free');
    assert.equal(await (await ask('Crie um setor chamado Vistorias')).innerText(),'Vamos conversar.');
    const planResult=await page.evaluate(async()=>{
      const api=window.__ATLAS_TEST__, b=api.board();
      const make=(id,value)=>({id,name:id,groupId:'source',values:{phase:value},subitems:[]});
      const items=['Novo','Aguardando','Em rota','Feito',''].map((v,i)=>make('r'+i,v));
      items[0].subitems.push({...make('child','Feito'),parentId:'r0'});
      b.columns=[{id:'phase',name:'Fase',type:'status',settings:{options:[]}}];
      b.groups=[{id:'source',name:'Origem',items},{id:'old',name:'Novo',items:[]}];
      const plan=steps=>api.prepareAssistantAction({action:'plan',steps},b.id,'');
      const rules=items.slice(0,4).map(r=>({op:'move',where:[{field:'Fase',op:'eq',value:r.values.phase}],target:r.values.phase}));
      const catalog=await plan([{op:'catalog',by:'Fase'}]);
      const limited=await plan([{op:'distribute',by:'Fase',existing:true}]);
      const count=await plan([{op:'inspect',by:'Fase',where:[{field:'Registro',op:'contains',value:'r'}]}]);
      const conflict=await plan([...rules,{...rules[0],target:'Outro'}]);
      const missing=await plan([{op:'distribute',by:'Inexistente'}]);
      const stale=await plan(rules);
      api.selected.add('r1');
      const blocked=await stale.run();
      const partial=await plan([{op:'distribute',by:'Fase',scope:'selected'}]);
      api.selected.clear();
      const byField=await plan([{op:'distribute',by:'Fase'}]);
      const preview=await plan([...rules,{op:'create',target:'Novo',name:'Teste'}]);
      const before=[b.groups.length,items.length];
      const done=await preview.run();
      const child=b.groups[1].items[0]?.subitems[0];
      return {catalog:catalog.title,limited:limited.title,count:count.info,
        conflict:conflict.info,missing:missing.info,blocked,partial:partial.title,all:byField.title,
        before,done,child:child?.groupId,groups:b.groups.map(g=>g.items.map(r=>r.name))};
    });
    assert.match(planResult.catalog,/0 elemento.*0 subelemento/);
    assert.match(planResult.limited,/1 elemento.*1 subelemento/);
    assert.match(planResult.limited,/4 elemento.*sem setor correspondente/);
    assert.match(planResult.count,/5 elemento/);
    assert.match(planResult.count,/Sem valor: 1/);
    assert.match(planResult.conflict,/destinos diferentes/);
    assert.match(planResult.missing,/Inexistente/);
    assert.match(planResult.blocked,/mudou/);
    assert.match(planResult.partial,/1 elemento/);
    assert.match(planResult.all,/4 elemento/);
    assert.deepEqual(planResult.before,[2,5]);
    assert.match(planResult.done,/concluído/);
    assert.equal(planResult.child,'old');
    assert.deepEqual(planResult.groups,[['r4'],['r0','Teste'],['r1'],['r2'],['r3']]);
    assert.deepEqual(errors, []);
    console.log('PASS: status CSV no quadro');
  } finally { await browser.close(); }
})().catch(error => {console.error(error);process.exitCode=1;});
