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
      window.AtlasHelp.start({getToken: () => 'test', boardId: () => document.querySelector('.atlas-v2-board-row.is-active')?.dataset.boardId, prepare: window.__ATLAS_TEST__.prepareAssistantAction});
      const original = window.fetch;
      window.fetch = (url, opts) => url === '/atlas-api/v1/help/ask'
        ? Promise.resolve(Response.json({answer:'Confira', proposal:{action:'group', name:'Vistorias ABC'}}))
        : original(url, opts);
      document.querySelector('#atlas-help-toggle').click();
    });
    await page.locator('#atlas-help input[type=checkbox]').check();
    for (const label of ['Cancelar','Confirmar','Confirmar']) {
      await page.locator('#atlas-help-question').fill('Crie um setor chamado Vistorias ABC');
      await page.locator('#atlas-help button[type=submit]').click();
      await page.locator('#atlas-help').getByRole('button',{name:label, exact:true}).click();
      const count = await page.evaluate(() => window.__ATLAS_TEST__.groups().filter(name => name === 'Vistorias ABC').length);
      assert.equal(count, label === 'Cancelar' ? 0 : 1);
    }
    await page.locator('#atlas-help input[type=checkbox]').uncheck();
    const ids = await page.evaluate(() => {
      const board = window.__ATLAS_TEST__.board();
      board.columns.push({id:'pop', name:'Nome POP', type:'text'});
      const rows = board.groups.flatMap(g => g.items).filter(row => row.name.startsWith('TestePlanilha'));
      rows.forEach((row, i) => {
        row.name = i < 2 ? 'Cidade A' : i < 4 ? 'Cidade B' : 'Cidade C';
        row.values.pop = i === 3 ? '' : 'POP ' + i;
      });
      return rows.slice(0,2).map(row => row.id);
    });
    for (const label of ['Cancelar','Confirmar']) {
      await page.locator('#atlas-help-question').fill('quero que voce unifique toda a coluna registro que estiverem o mesmo nome. E a coluna nome pop fique como sub elemento');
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
    assert.match(await (await ask('Some a coluna Valor dos selecionados')).innerText(),/Valor: 30/);
    assert.match(await (await ask('Qual a média de Valor dos selecionados?')).innerText(),/Valor: 15/);
    for (const step of ['cancel','stale','apply']) {
      const card = await ask('Altere o status dos selecionados para Fechado');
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
    await page.locator('#atlas-help input[type=checkbox]').check();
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
    assert.deepEqual(errors, []);
    console.log('PASS: status CSV no quadro');
  } finally { await browser.close(); }
})().catch(error => {console.error(error);process.exitCode=1;});
