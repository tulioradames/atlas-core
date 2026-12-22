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
      return route.fulfill({ contentType: 'application/javascript', body: source.replace('window.__ATLAS_TEST__ = {', 'window.__ATLAS_TEST__ = { board: () => findBoard().board, groups: () => findBoard().board.groups.map(g => g.name),') });
    });
    await page.goto(`${pathToFileURL(path.join(root, 'index.html')).href}?atlasTest=1`, { waitUntil: 'load' });
    await page.locator('[data-action="open-sidebar"]').click();
    await page.locator('.atlas-v2-module-row[data-action="toggle-module"]').first().click();
    await page.locator('.atlas-v2-board-row[data-action="open-board"]').first().click();
    page.setDefaultTimeout(4500);
    await page.locator('.atlas-v2-toolbar-main [data-action="import"]').click();
    await page.evaluate(()=>{
      const b=window.__ATLAS_TEST__.board();
      b.columns=[{type:'text',id:'t',name:'Descrição'}];
      b.groups[0].items=[{id:'demo',groupId:b.groups[0].id,name:'Macau',values:{t:'Anterior'},subitems:[]}];
    });
    const open=async()=>{
      await page.locator('.atlas-v2-toolbar-main [data-action="import"]').click();
      await page.locator('#atlas-folder-open').click();
    };
    const pick=async(mode='normal')=>{
      await page.evaluate(mode=>{
        const input=document.querySelector('.atlas-folder-import input');
        const files=[];
        function add(path,text,type){
          const f=new File([text],path.split('/').pop(),{type});
          Object.defineProperty(f,'webkitRelativePath',{value:path});
          files.push(f);
        }
        add('Obras/MACAU/info.txt','Descrição da obra','text/plain');
        add('Obras/MACAU/foto.jpg','foto','image/jpeg');
        add('Obras/Teste/nota.md','Obra nova','text/markdown');
        if(mode==='blocked') add('Obras/Teste/bloqueado.exe','exe','');
        if(mode==='duplicate') add('Obras/Outra/Macau/a.txt','outra','text/plain');
        if(mode==='document') add('Obras/Teste/documento.pdf','PDF','application/pdf');
        Object.defineProperty(input,'files',{value:files,configurable:true});
        input.dispatchEvent(new Event('change',{bubbles:true}));
      },mode);
      await page.waitForFunction(()=>!document.querySelector('.atlas-folder-import input').disabled);
    };
    await page.locator('#atlas-folder-open').click();
    const alert=page.locator('.atlas-folder-import [role=alert]');
    await pick('blocked');
    assert.match(await alert.innerText(),/bloqueado/);
    await pick('duplicate');
    assert.match(await alert.innerText(),/Duas pastas/);
    await pick('document');
    assert.equal(await page.locator('.atlas-folder-map [name=file]').inputValue(),'new');
    await pick();
    assert.equal(await alert.innerText(),'');
    assert.match(await page.locator('.atlas-folder-import [role=status]').innerText(),/1 novo.*1 atualiza/);
    await page.setViewportSize({width:360,height:780});
    assert(await page.locator('.atlas-v2-modal').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await page.locator('#folder-confirm').click();
    await page.locator('#folder-confirm').waitFor({state:'detached'});
    const state=await page.evaluate(()=>{
      const b=window.__ATLAS_TEST__.board(), rows=b.groups[0].items;
      const col=b.columns.find(c=>c.type==='image');
      return [rows.length,rows[0].values.t,rows[1].values.t,rows[0].values[col.id][0].name,col.settings.group_id===b.groups[0].id];
    });
    assert.deepEqual(state,[2,'Anterior\n\nDescrição da obra','Obra nova','foto.jpg',true]);
    await page.setViewportSize({width:1280,height:800});
    await open(); await pick();
    assert.equal(await alert.innerText(),'');
    assert(await page.locator('#folder-confirm').isDisabled());
    assert.deepEqual(errors,[]);
    console.log('PASS folder import: types, scope, create/update, duplicates, blocked files and mobile');
  } finally { await browser.close(); }
})().catch(error => {console.error(error);process.exitCode=1;});
