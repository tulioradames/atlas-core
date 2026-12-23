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
      return route.fulfill({ contentType: 'application/javascript', body: source.replace('window.__ATLAS_TEST__ = {', 'window.__ATLAS_TEST__ = { board: () => findBoard().board, redraw: () => renderBoardContent(findBoard().board),') });
    });
    await page.goto(`${pathToFileURL(path.join(root, 'index.html')).href}?atlasTest=1`, { waitUntil: 'load' });
    await page.locator('[data-action="open-sidebar"]').click();
    await page.locator('.atlas-v2-module-row[data-action="toggle-module"]').first().click();
    await page.locator('.atlas-v2-board-row[data-action="open-board"]').first().click();
    page.setDefaultTimeout(4500);
    const frames = await page.evaluate(async () => {
      const api=window.__ATLAS_TEST__, board=api.board();
      const frame=()=>new Promise(resolve=>requestAnimationFrame(()=>resolve()));
      const table=()=>document.querySelector('.atlas-v2-table-wrap');
      const head=()=>document.querySelector('.atlas-v2-table-sticky-head');
      const scroll=document.getElementById('atlas-v2-workspace-viewport');
      const read=()=>[table().scrollLeft,head().scrollLeft,scroll.scrollTop];
      const group=board.groups.find(g=>g.items.length);
      const base=group.items[0];
      board.groups=[group];
      board.columns=Array.from({length:18},(_,i)=>({name:'Campo '+i,type:'text',id:'field'+i}));
      group.items=Array.from({length:100},(_,i)=>({...base,id:'row'+i,name:'Linha '+i,values:{},subitems:[]}));
      api.redraw();
      await frame(); await frame();
      scroll.scrollTop=1550;
      table().scrollLeft=1200;
      await frame();
      const before=read();
      api.redraw();
      await frame();
      const first=read();
      table().dispatchEvent(new WheelEvent('wheel',{deltaY:160,bubbles:true,cancelable:true}));
      await frame(); await frame();
      const after=read();
      table().scrollLeft=table().scrollWidth;
      await frame();
      return {before,first,after,end:read()};
    });
    console.log(frames);
    assert.deepEqual(frames.before,[1200,1200,1550]);
    assert.deepEqual(frames.first,frames.before);
    assert.deepEqual(frames.after,[1360,1360,1550]);
    assert.equal(frames.end[0],frames.end[1]);
    const x = () => page.locator('.atlas-v2-table-wrap').first().evaluate(t=>[t.scrollLeft,t.previousElementSibling.scrollLeft]);
    await page.mouse.move(750,480);
    await page.mouse.down({button:'right'});
    await page.mouse.move(850,480,{steps:5});
    await page.evaluate(()=>window.__ATLAS_TEST__.redraw());
    await page.mouse.move(950,480,{steps:5});
    await page.mouse.up({button:'right'});
    assert.deepEqual(await x(),[frames.end[0]-200,frames.end[0]-200]);
    assert.deepEqual(errors,[]);
  } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
