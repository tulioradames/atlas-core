const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

let chromium;
try { ({ chromium } = require('playwright')); }
catch (_) { ({ chromium } = require(path.join(process.env.USERPROFILE, '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'))); }

const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'v2.js'), 'utf8');
const start = source.indexOf('  function handleDragStart(');
const end = source.indexOf('\n  function handleKeydown(', start);
assert(start >= 0 && end > start);
const handlers = source.slice(start, end);
const executablePath = ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe']
  .find((candidate) => fs.existsSync(candidate));

(async () => {
  const browser = await chromium.launch({ headless: true, executablePath });
  try {
    const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setContent(`<style>.atlas-v2-group{margin:10px}.atlas-v2-item-row{height:60px}.atlas-v2-drag-handle{display:inline-block;width:50px;height:30px;background:#ddd;cursor:grab}</style>
      <section class="atlas-v2-group" data-group-id="g1"><header class="atlas-v2-group-head" draggable="true">Grupo 1</header>
        <div data-drop-group="g1"><table><tbody>
          <tr class="atlas-v2-item-row" data-item-id="a"><td><span class="atlas-v2-drag-handle" draggable="true">Mover A</span><input value="A"></td></tr>
          <tr class="atlas-v2-item-row" data-item-id="b"><td><span class="atlas-v2-drag-handle" draggable="true">Mover B</span></td></tr>
          <tr class="atlas-v2-item-row" data-item-id="c"><td><span class="atlas-v2-drag-handle" draggable="true">Mover C</span></td></tr>
          <tr class="atlas-v2-item-row" data-item-id="s1"><td><span class="atlas-v2-drag-handle" draggable="true">Mover S1</span></td></tr>
          <tr class="atlas-v2-item-row" data-item-id="s2"><td><span class="atlas-v2-drag-handle" draggable="true">Mover S2</span></td></tr>
        </tbody></table></div></section>
      <section class="atlas-v2-group" data-group-id="g2"><header class="atlas-v2-group-head" draggable="true">Grupo 2</header>
        <div data-drop-group="g2"><table><tbody><tr class="atlas-v2-item-row" data-item-id="d"><td><span class="atlas-v2-drag-handle" draggable="true">Mover D</span></td></tr></tbody></table></div></section>`);
    await page.addScriptTag({ content: `
      const runtime={drag:null};
      const board={groups:[{id:'g1',items:[{id:'a',subitems:[{id:'s1'},{id:'s2'}]},{id:'b'},{id:'c'}]},{id:'g2',items:[{id:'d'}]}],columns:[]};
      window.calls=[];
      function findBoard(){return {board};}
      function findItem(_,id){for(const group of board.groups){const visit=(collection,parent=null)=>{for(const item of collection){if(item.id===id)return {item,group,parent,collection};const child=visit(item.subitems||[],item);if(child)return child;}return null;};const found=visit(group.items);if(found)return found;}return null;}
      function hasPermission(){return true;}
      function reorderItemWithinBoard(...args){window.calls.push(['reorder',...args]);}
      function moveItems(...args){window.calls.push(['move',...args]);}
      function toast(message){window.calls.push(['toast',message]);}
      function saveData(){} function render(){}
      ${handlers}
      document.addEventListener('dragstart',handleDragStart);
      document.addEventListener('dragover',handleDragOver);
      document.addEventListener('drop',handleDrop);
      document.addEventListener('dragend',handleDragEnd);
    ` });
    await page.locator('[data-item-id="a"] .atlas-v2-drag-handle').dragTo(page.locator('[data-item-id="c"]'), { targetPosition: { x: 90, y: 48 } });
    assert.deepEqual(await page.evaluate(() => window.calls[0]), ['reorder', 'a', 'c', true]);
    await page.locator('[data-item-id="s1"] .atlas-v2-drag-handle').dragTo(page.locator('[data-item-id="s2"]'), { targetPosition: { x: 90, y: 48 } });
    assert.deepEqual(await page.evaluate(() => window.calls[1]), ['reorder', 's1', 's2', true]);
    await page.locator('[data-item-id="b"] .atlas-v2-drag-handle').dragTo(page.locator('[data-item-id="d"] .atlas-v2-drag-handle'), { targetPosition: { x: 25, y: 15 } });
    assert.deepEqual(await page.evaluate(() => window.calls[2]), ['move', ['b'], 'g2']);
    assert.deepEqual(errors, []);
    await page.close();
    console.log('PASS item reorder browser: table rows, subitems and cross-group drop');
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
