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
    await page.goto(`${pathToFileURL(path.join(root, 'index.html')).href}?atlasTest=1`, { waitUntil: 'load' });
    await page.locator('[data-action="open-sidebar"]').click();
    await page.locator('.atlas-v2-module-row[data-action="toggle-module"]').first().click();
    await page.locator('.atlas-v2-board-row[data-action="open-board"]').first().click();
    await page.locator('[data-action="add-view"]').click();
    await page.locator('[data-action="enable-view"][data-view="dashboard"]').click();
    await page.locator('.atlas-v2-dashboard').waitFor();
    const plus = page.locator('.atlas-v2-dashboard-section > header button').first();
    await plus.locator('svg').waitFor();
    const offset = await plus.evaluate(button => {
      const a = button.getBoundingClientRect();
      const b = button.querySelector('svg').getBoundingClientRect();
      return Math.max(Math.abs(a.left + a.right - b.left - b.right), Math.abs(a.top + a.bottom - b.top - b.bottom)) / 2;
    });
    assert.ok(offset <= 1, 'Desvio do ícone: ' + offset);
    await page.locator('[data-action="dashboard-config"]').click();
    await page.locator('[data-action="dashboard-add-section"]').click();
    await page.locator('#atlas-v2-dashboard-section-form [name="title"]').fill('Operação prioritária');
    await page.locator('#atlas-v2-dashboard-section-form [name="description"]').fill('Visão da equipe');
    await page.locator('button[form="atlas-v2-dashboard-section-form"]').click();
    await page.locator('.atlas-v2-dashboard-builder section').filter({ hasText: 'Operação prioritária' }).waitFor();
    await page.locator('.atlas-v2-dashboard-builder section').filter({ hasText: 'Operação prioritária' }).locator('[data-action="dashboard-add-note"]').click();
    await page.locator('#atlas-v2-dashboard-widget-form [name="title"]').fill('Aviso do turno');
    await page.locator('#atlas-v2-dashboard-widget-form [name="text"]').fill('Conferir as entregas de hoje.');
    await page.locator('button[form="atlas-v2-dashboard-widget-form"]').click();
    await page.locator('.atlas-v2-dashboard-builder section').filter({ hasText: 'Operação prioritária' }).locator('[data-action="dashboard-add-widget"]').click();
    await page.locator('#atlas-v2-dashboard-widget-form [name="title"]').fill('Elementos em foco');
    await page.locator('#atlas-v2-dashboard-widget-form [name="type"]').selectOption('item_list');
    await page.locator('#atlas-v2-dashboard-widget-form [name="scope"]').selectOption('items');
    const firstItem = page.locator('[data-dashboard-item-id]').first();
    const selectedName = await firstItem.locator('xpath=..').locator('strong').innerText();
    await firstItem.check();
    await page.locator('button[form="atlas-v2-dashboard-widget-form"]').click();
    await page.locator('.atlas-v2-button[data-action="close-overlay"]').click();
    await page.locator('.atlas-v2-dashboard-section').filter({ hasText: 'Operação prioritária' }).waitFor();
    assert.ok(await page.locator('.atlas-v2-dashboard-note').filter({ hasText: 'Conferir as entregas de hoje.' }).isVisible());
    assert.ok(await page.locator('.atlas-v2-dashboard-records').filter({ hasText: selectedName }).isVisible());
    await page.locator('.atlas-v2-dashboard-widget').filter({ hasText: 'Elementos em foco' }).locator('[data-action="dashboard-edit-widget"]').click();
    await page.locator('[name="level"]').selectOption('children');
    await page.locator('button[form="atlas-v2-dashboard-widget-form"]').click();
    await page.locator('.atlas-v2-button[data-action="close-overlay"]').click();
    await page.locator('.atlas-v2-dashboard-widget').filter({ hasText: 'Somente subelementos' }).waitFor();
    await page.setViewportSize({ width: 375, height: 812 });
    const dimensions = await page.evaluate(() => ({ viewport: innerWidth, document: document.documentElement.scrollWidth }));
    assert.ok(dimensions.document <= dimensions.viewport + 1, `overflow horizontal: ${JSON.stringify(dimensions)}`);
    assert.deepEqual(errors, []);
    console.log('PASS: painel V2.5.7 - criação de setor e observação na interface, sem overflow mobile');
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
