const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
const root = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'js/v2.js'), 'utf8');
const group = src.slice(src.indexOf('  function groupSlaNotifications('), src.indexOf('  async function refreshNotifications('));
const ui = src.slice(src.indexOf('  function renderNotificationDot('), src.indexOf('  async function markAllNotificationsRead('));
(async () => {
  const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}) });
  try {
    for (const width of [390, 1440]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.setContent('<button><span class="atlas-v2-notification-dot"></span></button><aside id="drawer"></aside>');
      await page.addStyleTag({ path: path.join(root, 'css/v2.css') });
      await page.addStyleTag({ content: '#drawer { max-width: 420px; margin: auto; padding: 12px; }' });
      await page.addScriptTag({ content: `
        const seed = { type:'sla', userId:'u', boardId:'b', itemId:'i', title:'Prazo próximo: POP (01 POP)', message:'2d restante no quadro Status da Rede.', data:{level:'warning',dias:2}, readAt:null, createdAt:'2026-11-29T10:10:00Z' };
        const updates = [];
        const runtime = { notificationFilter:'all', remoteMode:true, data:{notifications:[
          ...Array.from({length:6},(_,i)=>({...seed,id:'copy'+i})),
          {...seed,id:'other',itemId:'different'},
          {...seed,id:'late',data:{level:'late',dias:-1},title:'Prazo vencido: POP (01 POP)'},
          {...seed,id:'mention',type:'mention',title:'Mencao'}
        ]}, authClient:{ from:()=>({update:()=>({in:async(_key,ids)=>{updates.push(ids);return {error:null};}})}) } };
        const refreshNotifications = async()=>{};
        const escapeHtml = s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
        const attr = escapeHtml;
        const formatDateTime = s=>s;
        const openDrawer = options=>{document.querySelector('#drawer').innerHTML='<h2>'+options.title+'</h2><p>'+options.subtitle+'</p>'+options.body;};
        const closeOverlay=()=>{}; const toast=()=>{}; const openBoard=()=>{};
        ${group}
        ${ui}
        window.runTest = async()=>{renderNotificationDot();await openNotificationsDrawer();};
        window.readTest = async()=>{await markNotificationRead('copy0');await openNotificationsDrawer();return updates;};
        window.unreadTest = async()=>{runtime.notificationFilter='unread';await openNotificationsDrawer();};
      ` });
      assert.deepEqual(errors, []);
      await page.evaluate(() => window.runTest());
      assert.equal(await page.locator('.atlas-v2-notification-card').count(), 4);
      assert.equal(await page.locator('.atlas-v2-notification-dot').getAttribute('data-count'), '4');
      const updates = await page.evaluate(() => readTest());
      assert.equal(updates[0].length, 6);
      assert.equal(await page.locator('.atlas-v2-notification-dot').getAttribute('data-count'), '3');
      await page.evaluate(() => unreadTest());
      assert.equal(await page.locator('.atlas-v2-notification-card').count(), 3);
      assert.deepEqual(errors, []);
      console.log('PASS notification drawer ' + width + ': 6 duplicates become 1; count/filter/read update all 6 IDs; distinct alerts retained');
      await page.close();
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
