const path = require('node:path');
const fs = require('node:fs');
const zlib = require('node:zlib');
const { pathToFileURL } = require('node:url');

function testKmz(xml) {
  const name = Buffer.from('doc.kml');
  const data = Buffer.from(xml);
  const compressed = zlib.deflateRawSync(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + compressed.length, 16);
  return Buffer.concat([local, name, compressed, central, name, end]);
}
// PLAYWRIGHT_PACKAGE aponta para uma instalacao fora do projeto (o CI instala
// a versao fixada em uma pasta temporaria, sem mexer no lockfile).
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
const versaoPacote = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version;
// Capturas vao para test-results/ (ignorado no git), nunca para tests/.
const capturas = path.join(__dirname, '..', 'test-results');
fs.mkdirSync(capturas, { recursive: true });

(async () => {
  const root = path.resolve(__dirname, '..');
  // Versao esperada lida das fontes, nao escrita a mao aqui.
  const versaoEsperada = (fs.readFileSync(path.join(root, 'js/v2.js'), 'utf8')
    .match(/window\.__ATLAS_VERSION__\s*=\s*'([^']+)'/) || [])[1];
  const rodapeEsperado = (fs.readFileSync(path.join(root, 'config/config.js'), 'utf8')
    .match(/V2_VERSION:\s*"([^"]+)"/) || [])[1];
  if (!versaoEsperada || !rodapeEsperado) {
    throw new Error('Nao consegui ler a versao de js/v2.js ou config/config.js.');
  }
  const configuredTarget = String(process.env.ATLAS_BROWSER_TARGET || '').trim();
  const configuredBase = configuredTarget.replace(/\/+$/, '');
  const target = configuredTarget
    ? `${configuredBase}/?auditSmoke=${Date.now()}`
    : `${pathToFileURL(path.join(root, 'index.html')).href}?atlasTest=1`;
  const browserExecutable = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ].find((candidate) => fs.existsSync(candidate));
  const browser = await chromium.launch({
    headless: true,
    executablePath: browserExecutable,
  });
  const errors = [];
  const assertNoHorizontalOverflow = async (page, label) => {
    const result = await page.evaluate(() => {
      const viewportWidth = window.innerWidth;
      const offenders = [...document.querySelectorAll('body *')]
        .filter((element) => {
          const rect = element.getBoundingClientRect();
          return rect.right > viewportWidth + 1 || rect.left < -1;
        })
        .slice(0, 8)
        .map((element) => ({
          tag: element.tagName.toLowerCase(),
          className: String(element.className || '').slice(0, 100),
          left: Math.round(element.getBoundingClientRect().left),
          right: Math.round(element.getBoundingClientRect().right),
        }));
      return {
        viewportWidth,
        documentWidth: document.documentElement.scrollWidth,
        bodyWidth: document.body.scrollWidth,
        offenders,
      };
    });
    if (result.documentWidth > result.viewportWidth + 1 || result.bodyWidth > result.viewportWidth + 1) {
      throw new Error(`Overflow horizontal em ${label}: ${JSON.stringify(result)}`);
    }
  };

  try {
    for (const viewport of [
      { name: 'desktop', width: 1440, height: 900 },
      { name: 'mobile-320', width: 320, height: 720 },
      { name: 'mobile-375', width: 375, height: 812 },
      { name: 'mobile-390', width: 390, height: 844 },
      { name: 'mobile-430', width: 430, height: 932 },
    ]) {
      const page = await browser.newPage({ viewport: { width: viewport.width, height: viewport.height } });
      page.on('pageerror', (error) => errors.push(`${viewport.name}: ${error.message}`));
      await page.goto(target, { waitUntil: 'load' });
      if (configuredTarget) {
        await page.waitForFunction(() => typeof window.__ATLAS_VERSION__ === 'string' && window.__ATLAS_VERSION__.length > 0);
        await page.waitForSelector('#atlas-v2-auth-root:not([hidden])');
        const publishedState = await page.evaluate(() => ({
          version: window.__ATLAS_VERSION__,
          testApiExposed: Boolean(window.__ATLAS_TEST__),
          authText: document.querySelector('#atlas-v2-auth-root')?.innerText || '',
          footerText: document.querySelector('#atlas-v2-footer-version')?.textContent || '',
        }));
        // Mesma podridao do trecho abaixo, e neste ramo ela passou despercebida
        // ainda mais tempo: so roda com ATLAS_BROWSER_TARGET definido.
        if (publishedState.version !== versaoEsperada
          || publishedState.testApiExposed
          || !publishedState.footerText.includes(rodapeEsperado)
          || !publishedState.authText.trim()) {
          throw new Error(`Publicacao remota inconsistente em ${viewport.name}: ${JSON.stringify(publishedState)}`);
        }
        await assertNoHorizontalOverflow(page, `${viewport.name}/auth-remoto`);
        if (viewport.name === 'desktop' || viewport.name === 'mobile-390') {
          await page.screenshot({
            path: path.join(capturas, `smoke-remote-${viewport.name}.png`),
            fullPage: false,
          });
        }
        await page.close();
        continue;
      }
      await page.waitForSelector('#atlas-v2-board-content');
      await page.waitForFunction(() => typeof window.__ATLAS_VERSION__ === 'string' && window.__ATLAS_VERSION__.length > 0);
      const cacheValidation = await page.evaluate(() => ({
        rejectsDemo: !window.__ATLAS_TEST__.isRemoteBootstrapSnapshot({
          schemaVersion: 2,
          workspaces: [{ id: 'workspace-operacoes', modules: [] }],
        }),
        acceptsRemote: window.__ATLAS_TEST__.isRemoteBootstrapSnapshot({
          schemaVersion: 2,
          workspaces: [{ id: '11111111-1111-4111-8111-111111111111', modules: [] }],
        }),
      }));
      if (!cacheValidation.rejectsDemo || !cacheValidation.acceptsRemote) {
        throw new Error(`Validador de cache remoto incorreto em ${viewport.name}.`);
      }
      if (viewport.name === 'desktop' || viewport.name === 'mobile-390') {
        await page.screenshot({
          path: path.join(capturas, `smoke-${viewport.name}.png`),
          fullPage: true,
        });
      }
      const state = await page.evaluate(() => ({
        version: window.__ATLAS_VERSION__,
        bodyText: document.body.innerText,
        width: document.documentElement.scrollWidth,
      }));
      // Esta conferencia ficou presa em '2.4.0 HOMOLOGACAO' e passou a falhar
      // sozinha a partir da 2.4.3, escondendo o resto do smoke. Agora a versao
      // esperada vem das proprias fontes (js/v2.js e config/config.js), entao
      // ela acompanha cada publicacao em vez de apodrecer.
      if (state.version !== versaoEsperada) {
        throw new Error(`Versao incorreta em ${viewport.name}: esperava "${versaoEsperada}", veio "${state.version}".`);
      }
      if (!state.bodyText.includes(rodapeEsperado)) throw new Error(`Rodape ausente em ${viewport.name}.`);
      if (state.width < viewport.width) throw new Error(`Layout invalido em ${viewport.name}.`);

      if (viewport.name === 'desktop') {
        const homeUpdates = await page.evaluate(() => {
          const list = document.querySelector('.atlas-v2-home-changelog-list');
          const topics = [...document.querySelectorAll('.atlas-v2-update-topic')];
          return {
            expected: Number(list?.dataset.updateCount || 0),
            rendered: topics.reduce((total, topic) => total + topic.querySelectorAll('li').length, 0),
            topics: topics.length,
            initiallyOpen: topics.filter((topic) => topic.open).length,
            semTopico: topics.filter((topic) => topic.dataset.updateTopic === 'other')
              .reduce((total, topic) => total + topic.querySelectorAll('li').length, 0),
          };
        });
        // Antes esta conferencia exigia 5 topicos ou mais, o que era um retrato
        // do changelog da 2.4.0 e nao uma propriedade do Atlas: a 2.4.3 tratou
        // de um tema so e caiu legitimamente num topico unico. O que precisa
        // valer sempre: toda nota declarada aparece na tela, nada comeca
        // aberto, e nenhuma nota cai na vala comum 'Outras melhorias' - isso
        // ultimo denuncia nota publicada sem o prefixo do tema.
        if (homeUpdates.topics < 1
          || homeUpdates.expected !== homeUpdates.rendered
          || homeUpdates.initiallyOpen !== 0
          || homeUpdates.semTopico > 0) {
          throw new Error(`Novidades agrupadas incorretamente: ${JSON.stringify(homeUpdates)}`);
        }
        await page.locator('.atlas-v2-update-topic > summary').first().click();
        if (!await page.locator('.atlas-v2-update-topic').first().evaluate((topic) => topic.open)) {
          throw new Error('Topico de novidades nao expandiu ao clicar.');
        }
        await page.screenshot({
          path: path.join(capturas, 'smoke-desktop-home-updates.png'),
          fullPage: false,
        });
      }

      // A tela inicial agora e o painel "Inicio" (dashboard), nao mais um
      // quadro - e preciso expandir um modulo e abrir um quadro antes de
      // interagir com controles especificos de quadro (selecao, colunas etc).
      if (viewport.name === 'desktop') {
        const sidebarStartsClosed = await page.evaluate(() => document.body.classList.contains('atlas-v2-sidebar-collapsed'));
        if (!sidebarStartsClosed) throw new Error('O menu lateral deveria iniciar recolhido no desktop.');
      }
      await page.locator('[data-action="open-sidebar"]').click();
      await page.waitForSelector('.atlas-v2-sidebar', { state: 'visible' });
      if (viewport.name === 'desktop') {
        const glassSurfaces = await page.evaluate(() => {
          const sidebar = document.querySelector('.atlas-v2-sidebar');
          const fixture = document.createElement('div');
          fixture.innerHTML = '<section class="atlas-v2-image-viewer"></section><aside class="atlas-v2-version-history"></aside>';
          document.body.append(fixture);
          const viewer = fixture.querySelector('.atlas-v2-image-viewer');
          const history = fixture.querySelector('.atlas-v2-version-history');
          const read = (element) => {
            const style = getComputedStyle(element);
            return {
              backdrop: style.backdropFilter || style.webkitBackdropFilter,
              background: style.backgroundImage,
              backgroundColor: style.backgroundColor,
              color: style.color,
            };
          };
          const originalTheme = document.documentElement.dataset.theme;
          document.documentElement.dataset.theme = 'light';
          const lightViewer = read(viewer);
          const lightHistory = read(history);
          document.documentElement.dataset.theme = 'dark';
          const darkViewer = read(viewer);
          const darkHistory = read(history);
          if (originalTheme) document.documentElement.dataset.theme = originalTheme;
          else delete document.documentElement.dataset.theme;
          const result = {
            sidebar: read(sidebar),
            viewer: darkViewer,
            history: darkHistory,
            themes: { lightViewer, lightHistory, darkViewer, darkHistory },
          };
          fixture.remove();
          return result;
        });
        for (const name of ['sidebar', 'viewer', 'history']) {
          const surface = glassSurfaces[name];
          if (!surface.backdrop.includes('blur') || surface.backgroundColor === 'rgba(0, 0, 0, 0)') {
            throw new Error(`Superficie translucida ausente em ${name}: ${JSON.stringify(surface)}`);
          }
        }
        if (glassSurfaces.themes.lightViewer.color === glassSurfaces.themes.darkViewer.color
          || glassSurfaces.themes.lightViewer.backgroundColor === glassSurfaces.themes.darkViewer.backgroundColor
          || glassSurfaces.themes.lightHistory.backgroundColor === glassSurfaces.themes.darkHistory.backgroundColor) {
          throw new Error(`Visualizador nao acompanha os temas claro e escuro: ${JSON.stringify(glassSurfaces.themes)}`);
        }
      }
      const openedInitialBoard = await page.evaluate(() => {
        const moduleToggle = document.querySelector('.atlas-v2-module-row[data-action="toggle-module"]');
        moduleToggle?.click();
        return Boolean(moduleToggle);
      });
      if (!openedInitialBoard) throw new Error(`Nenhum modulo disponivel na navegacao em ${viewport.name}.`);
      await page.waitForSelector('.atlas-v2-board-row[data-action="open-board"]');
      const openedBoard = await page.evaluate(() => {
        const boardButton = document.querySelector('.atlas-v2-board-row[data-action="open-board"]');
        boardButton?.click();
        return Boolean(boardButton);
      });
      if (!openedBoard) throw new Error(`Nenhum quadro disponivel para abrir em ${viewport.name}.`);
      // No mobile o quadro abre em "Modo de campo" (cartoes), sem checkboxes
      // de selecao - so a visao Tabela (desktop) tem select-item.
      const boardReadySelector = viewport.name === 'desktop' ? '[data-action="select-item"]' : '.atlas-v2-field-card';
      try {
        await page.waitForSelector(boardReadySelector, { timeout: 10000 });
      } catch (error) {
        const diagnostic = await page.evaluate((selector) => ({
          bodyClass: document.body.className,
          activeBoard: document.querySelector('#atlas-v2-board-title')?.textContent,
          selectorCount: document.querySelectorAll(selector).length,
          viewportRect: document.querySelector('.atlas-v2-workspace-viewport')?.getBoundingClientRect().toJSON(),
          contentRect: document.querySelector('#atlas-v2-board-content')?.getBoundingClientRect().toJSON(),
          contentText: document.querySelector('#atlas-v2-board-content')?.innerText.slice(0, 240),
        }), boardReadySelector);
        throw new Error(`Quadro nao ficou visivel em ${viewport.name}: ${JSON.stringify(diagnostic)}. Erros da pagina: ${errors.join(' | ') || 'nenhum'}. ${error.message}`);
      }

      if (viewport.name === 'desktop') {
        const compactToolbar = await page.evaluate(() => ({
          shareInSecondary: Boolean(document.querySelector('.atlas-v2-toolbar-secondary [data-action="share-board"]')),
          settingsInSecondary: Boolean(document.querySelector('.atlas-v2-toolbar-secondary [data-action="board-settings"]')),
          legacyHeaderActions: document.querySelectorAll('.atlas-v2-board-title-row > .atlas-v2-board-actions:not(.atlas-v2-mobile-board-actions)').length,
          labeledCompactCommands: [...document.querySelectorAll('.atlas-v2-toolbar-icon-command')]
            .filter((entry) => entry.textContent.trim()).length,
        }));
        if (!compactToolbar.shareInSecondary || !compactToolbar.settingsInSecondary || compactToolbar.legacyHeaderActions || compactToolbar.labeledCompactCommands) {
          throw new Error(`Barra compacta incorreta: ${JSON.stringify(compactToolbar)}`);
        }
        await page.screenshot({
          path: path.join(capturas, 'smoke-desktop-board-toolbar.png'),
          fullPage: false,
        });

        const tableScroll = await page.evaluate(() => {
          const table = document.querySelector('.atlas-v2-table-wrap');
          const sticky = table?.closest('.atlas-v2-group')?.querySelector('.atlas-v2-table-sticky-head');
          if (!table || !sticky) return { available: false };
          const headerCells = [...sticky.querySelectorAll('th')].slice(0, 2);
          const row = table.querySelector('.atlas-v2-item-row');
          const selectCell = row?.querySelector('.atlas-v2-select-cell');
          const itemCell = row?.querySelector('.atlas-v2-item-cell');
          const actions = itemCell?.querySelector('.atlas-v2-row-actions-inline');
          const chatButton = actions?.querySelector('[data-action="item-chat"]');
          const chatBadge = chatButton?.querySelector('b');
          const frozenBefore = [selectCell, itemCell].map((entry) => entry?.getBoundingClientRect().left);
          if (table.scrollWidth <= table.clientWidth) table.style.width = '520px';
          table.scrollLeft = 0;
          table.dispatchEvent(new WheelEvent('wheel', { deltaY: 180, bubbles: true, cancelable: true }));
          table.dispatchEvent(new Event('scroll', { bubbles: true }));
          const frozenAfter = [selectCell, itemCell].map((entry) => entry?.getBoundingClientRect().left);
          const itemRect = itemCell?.getBoundingClientRect();
          const actionsRect = actions?.getBoundingClientRect();
          const badgeRect = chatBadge?.getBoundingClientRect();
          return {
            available: true,
            overflow: table.scrollWidth > table.clientWidth,
            tableLeft: table.scrollLeft,
            stickyLeft: sticky.scrollLeft,
            tableClientWidth: table.clientWidth,
            tableScrollWidth: table.scrollWidth,
            stickyClientWidth: sticky.clientWidth,
            stickyScrollWidth: sticky.scrollWidth,
            frozenOrder: headerCells.map((entry) => entry.className),
            frozenBefore,
            frozenAfter,
            actionsColumnCount: document.querySelectorAll('.atlas-v2-actions-cell').length,
            inlineActions: Boolean(actions && itemRect && actionsRect && actionsRect.right <= itemRect.right + 1),
            chatBadgeFits: !chatBadge || Boolean(itemRect && badgeRect && badgeRect.top >= itemRect.top && badgeRect.bottom <= itemRect.bottom),
          };
        });
        if (!tableScroll.available || !tableScroll.overflow || tableScroll.tableLeft <= 0 || tableScroll.stickyLeft !== tableScroll.tableLeft) {
          throw new Error(`Rolagem horizontal contextual incorreta: ${JSON.stringify(tableScroll)}`);
        }
        const expectedFrozenOrder = ['atlas-v2-select-cell', 'atlas-v2-item-cell'];
        const frozenMoved = tableScroll.frozenBefore.some((left, index) => Math.abs(left - tableScroll.frozenAfter[index]) > 1);
        if (JSON.stringify(tableScroll.frozenOrder) !== JSON.stringify(expectedFrozenOrder)
          || frozenMoved || tableScroll.actionsColumnCount || !tableScroll.inlineActions || !tableScroll.chatBadgeFits) {
          throw new Error(`Registro e acoes compactas incorretos: ${JSON.stringify(tableScroll)}`);
        }

        const workspace = page.locator('#atlas-v2-workspace-viewport');
        const boardHead = page.locator('.atlas-v2-board-head');
        await page.evaluate(() => {
          document.querySelector('#atlas-v2-board-content').style.minHeight = '1600px';
          const firstGroup = document.querySelector('.atlas-v2-group');
          if (firstGroup) firstGroup.style.minHeight = '520px';
        });
        const workspaceBox = await workspace.boundingBox();
        const boardHeadBefore = await boardHead.boundingBox();
        if (!workspaceBox || !boardHeadBefore) throw new Error('Area principal indisponivel para validar a rolagem vertical.');
        await page.mouse.move(boardHeadBefore.x + 20, boardHeadBefore.y + Math.min(20, boardHeadBefore.height / 2));
        await page.mouse.wheel(0, 220);
        await page.waitForTimeout(80);
        const verticalScroll = await page.evaluate(() => ({
          scrollTop: document.querySelector('#atlas-v2-workspace-viewport')?.scrollTop || 0,
          boardTop: document.querySelector('.atlas-v2-board-head')?.getBoundingClientRect().top,
          viewportTop: document.querySelector('#atlas-v2-workspace-viewport')?.getBoundingClientRect().top,
        }));
        if (verticalScroll.scrollTop <= 0 || verticalScroll.boardTop >= verticalScroll.viewportTop) {
          throw new Error(`Cabecalho principal permaneceu fixo: ${JSON.stringify(verticalScroll)}`);
        }
        const stickyPosition = await page.evaluate(() => {
          const viewportElement = document.querySelector('#atlas-v2-workspace-viewport');
          const firstGroup = document.querySelector('.atlas-v2-group');
          const sticky = firstGroup?.querySelector('.atlas-v2-table-sticky-head');
          const groupHead = firstGroup?.querySelector('.atlas-v2-group-head');
          if (!viewportElement || !sticky || !groupHead) return { available: false };
          viewportElement.scrollTop += Math.max(90, sticky.getBoundingClientRect().top - viewportElement.getBoundingClientRect().top + 40);
          return {
            available: true,
            stickyTop: sticky.getBoundingClientRect().top,
            groupHeadTop: groupHead.getBoundingClientRect().top,
            viewportTop: viewportElement.getBoundingClientRect().top,
          };
        });
        if (!stickyPosition.available || Math.abs(stickyPosition.stickyTop - stickyPosition.viewportTop) > 2 || stickyPosition.groupHeadTop >= stickyPosition.viewportTop) {
          throw new Error(`Titulo das colunas nao permaneceu fixo no grupo: ${JSON.stringify(stickyPosition)}`);
        }
        await page.screenshot({
          path: path.join(capturas, 'smoke-desktop-sticky.png'),
          fullPage: false,
        });
        await page.evaluate(() => { document.querySelector('#atlas-v2-workspace-viewport').scrollTop = 0; });

        const selectableRows = await page.locator('[data-action="select-item"]').count();
        await page.locator('[data-action="select-all-items"]').click();
        await page.waitForSelector('#atlas-v2-selection-bar:not([hidden])');
        const selectedRows = await page.locator('[data-action="select-item"]:checked').count();
        if (!selectableRows || selectedRows !== selectableRows) {
          throw new Error(`Selecao total incompleta: ${selectedRows} de ${selectableRows}.`);
        }
        await page.locator('[data-action="bulk-edit"]').click();
        await page.waitForSelector('#atlas-v2-bulk-edit-form');
        if (!await page.locator('#atlas-v2-bulk-edit-form [name="fieldId"]').count()) {
          throw new Error('Editor em massa sem seletor de campo.');
        }
        await page.locator('[data-action="close-overlay"]').first().click();
        await page.locator('[data-action="clear-selection"]').click();

        await page.locator('.atlas-v2-toolbar-main [data-action="import"]').click();
        await page.setInputFiles('#atlas-v2-import-form input[name="file"]', path.join(root, 'tests', 'fixtures', 'import-universal-irregular.csv'));
        await page.locator('button[form="atlas-v2-import-form"]').click();
        await page.waitForSelector('#atlas-v2-import-confirm-form');
        const importText = await page.locator('.atlas-v2-modal').innerText();
        if (!importText.includes('cabeçalho na linha 3') || !importText.includes('Elemento pai')) {
          throw new Error(`Importador universal nao detectou a estrutura irregular: ${importText.slice(0, 500)}`);
        }
        // V2.4.2 pos uma guarda aqui de proposito: fechar a revisao da
        // importacao NAO descarta o mapeamento em silencio - abre uma
        // confirmacao (openImportDiscardModal). Este teste foi escrito antes
        // disso e continuou clicando uma vez so, entao ficava preso com a
        // confirmacao por cima interceptando o clique seguinte. Fechar de
        // verdade agora exige a escolha explicita - que e justamente o
        // comportamento que a V2.4.2 quis, e que este trecho passa a cobrir.
        await page.locator('[data-action="close-overlay"]').first().click();
        await page.waitForSelector('[data-action="import-discard"]');
        if (!(await page.locator('[data-action="import-resume"]').count())) {
          throw new Error('A confirmacao de saida da importacao nao ofereceu "Continuar revisando".');
        }
        await page.locator('[data-action="import-discard"]').click();
        await page.waitForSelector('#atlas-v2-import-confirm-form', { state: 'detached' });

        await page.locator('.atlas-v2-toolbar-main [data-action="import"]').click();
        await page.setInputFiles('#atlas-v2-import-form input[name="file"]', {
          name: 'estrutura.kml',
          mimeType: 'application/vnd.google-earth.kml+xml',
          buffer: Buffer.from('<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Folder><name>Expansao</name><Placemark><name>Local de teste</name><Point><coordinates>-35.2,-5.1,0</coordinates></Point></Placemark></Folder><Folder><name>Outra pasta</name><Placemark><name>Mesmo local</name><Point><coordinates>-35.2,-5.1,0</coordinates></Point></Placemark><Placemark><name>Local distante</name><Point><coordinates>-36,-6,0</coordinates></Point></Placemark></Folder></Document></kml>'),
        });
        await page.locator('button[form="atlas-v2-import-form"]').click();
        await page.waitForSelector('#atlas-v2-import-confirm-form');
        const kmlPreview = await page.locator('.atlas-v2-modal').innerText();
        if (!kmlPreview.includes('Local de teste') || !kmlPreview.includes('-5.1, -35.2') || !kmlPreview.includes('Expansao')) {
          throw new Error(`Previa KML incompleta: ${kmlPreview.slice(0, 500)}`);
        }
        if (await page.locator('#atlas-v2-import-confirm-form [name="sameGroup"]').count()
          || await page.locator('#atlas-v2-import-confirm-form [name="mainType"]').count()) {
          throw new Error('Opcoes exclusivas de KMZ apareceram na previa KML.');
        }
        await page.locator('button[form="atlas-v2-import-confirm-form"]').click();
        await page.waitForSelector('.atlas-v2-item-row [data-item-name][value="Mesmo local"]');
        const parentAndChild = await page.evaluate(() => ({
          parent: Boolean(document.querySelector('.atlas-v2-item-row:not(.is-subitem) [data-item-name][value="Local de teste"]')),
          child: Boolean(document.querySelector('.atlas-v2-item-row:not(.is-subitem) [data-item-name][value="Mesmo local"]')),
          folderGroup: [...document.querySelectorAll('.atlas-v2-group-head')].some((entry) => entry.textContent.includes('Outra pasta')),
        }));
        if (!parentAndChild.parent || !parentAndChild.child || !parentAndChild.folderGroup) {
          throw new Error(`Importacao KML incorreta: ${JSON.stringify(parentAndChild)}`);
        }
        await page.locator('.atlas-v2-toolbar-main [data-action="sort"]').click();
        await page.waitForSelector('#atlas-v2-location-sort-form');
        await page.locator('#atlas-v2-location-sort-form [name="reference"]').fill('-5.1, -35.2');
        await page.locator('#atlas-v2-location-sort-form [name="direction"]').selectOption('far');
        await page.locator('button[form="atlas-v2-location-sort-form"]').click();
        const sortedNames = await page.locator('.atlas-v2-item-row:not(.is-subitem) [data-item-name]').evaluateAll((entries) => entries.map((entry) => entry.value));
        if (sortedNames.indexOf('Local distante') < 0 || sortedNames.indexOf('Local distante') > sortedNames.indexOf('Mesmo local')) {
          throw new Error(`Ordenacao por distancia incorreta: ${sortedNames.join(', ')}`);
        }
        await page.locator('[data-action="clear-board-filters"]').click();
        await page.locator('.atlas-v2-toolbar-main [data-action="import"]').click();
        const typedKml = '<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Folder><name>Poste</name><Placemark><name>Poste KMZ 1</name><Point><coordinates>-35.2,-5.1</coordinates></Point></Placemark></Folder><Folder><name>CTO</name><Placemark><name>CTO KMZ 1</name><Point><coordinates>-35.2,-5.1</coordinates></Point></Placemark></Folder></Document></kml>';
        await page.setInputFiles('#atlas-v2-import-form input[name="file"]', {
          name: 'tipos.kmz', mimeType: 'application/vnd.google-earth.kmz', buffer: testKmz(typedKml),
        });
        await page.locator('button[form="atlas-v2-import-form"]').click();
        await page.waitForSelector('#atlas-v2-import-confirm-form [name="mainType"]');
        const typeOptions = await page.locator('#atlas-v2-import-confirm-form [name="mainType"] option').evaluateAll((entries) => entries.map((entry) => entry.value));
        if (!typeOptions.includes('Poste') || !typeOptions.includes('CTO')) throw new Error(`Tipos KMZ ausentes: ${typeOptions.join(', ')}`);
        await page.locator('#atlas-v2-import-confirm-form [name="mainType"]').selectOption('Poste');
        await page.locator('button[form="atlas-v2-import-confirm-form"]').click();
        await page.waitForSelector('.atlas-v2-item-row.is-subitem [data-item-name][value="CTO KMZ 1"]');
        if (!await page.locator('.atlas-v2-item-row:not(.is-subitem) [data-item-name][value="Poste KMZ 1"]').count()) {
          throw new Error('Poste do KMZ não foi criado como item principal.');
        }
        await page.setViewportSize({ width: 590, height: 900 });
        await page.locator('.atlas-v2-toolbar-main [data-action="import"]').click();
        const importLayout = await page.evaluate(() => {
          const modal = document.querySelector('.atlas-v2-modal');
          const rollback = modal?.querySelector('.atlas-v2-import-rollback');
          return { overflow: modal.scrollWidth - modal.clientWidth, rollback: Boolean(rollback),
            rollbackWidth: rollback?.getBoundingClientRect().width, modalWidth: modal?.getBoundingClientRect().width };
        });
        if (importLayout.overflow > 1 || !importLayout.rollback || importLayout.rollbackWidth > importLayout.modalWidth) {
          throw new Error(`Modal de importacao cortado: ${JSON.stringify(importLayout)}`);
        }
        await page.locator('[data-action="close-overlay"]').first().click();
        await page.setViewportSize({ width: 1440, height: 900 });

        const sourceMoveState = await page.evaluate(() => ({
          boardId: document.querySelector('[data-board-id]')?.dataset.boardId || '',
          itemId: document.querySelector('.atlas-v2-item-row')?.dataset.itemId || '',
          itemName: document.querySelector('.atlas-v2-item-row [data-item-name]')?.value || '',
        }));
        const moveButton = page.locator('.atlas-v2-item-row [data-action="item-move-board"]').first();
        if (!sourceMoveState.itemId || !await moveButton.count()) {
          throw new Error(`Movimentacao entre modulos sem item de origem: ${JSON.stringify(sourceMoveState)}`);
        }
        await moveButton.click();
        await page.waitForSelector('#atlas-v2-cross-board-move-form');
        const destinationOptions = await page.locator('#atlas-v2-cross-board-move-form select[name="destination"] option:not([disabled])').count();
        if (!destinationOptions) throw new Error('Movimentacao entre modulos sem destino disponivel.');
        await page.locator('#atlas-v2-cross-board-move-form select[name="destination"]').selectOption({ index: 0 });
        await page.locator('button[form="atlas-v2-cross-board-move-form"]').click();
        await page.waitForFunction((itemId) => Boolean(document.querySelector(`.atlas-v2-item-row[data-item-id="${itemId}"]`)), sourceMoveState.itemId);
        const destinationMoveState = await page.evaluate((expected) => ({
          boardTitle: document.querySelector('#atlas-v2-board-title')?.textContent || '',
          itemName: document.querySelector(`.atlas-v2-item-row[data-item-id="${expected.itemId}"] [data-item-name]`)?.value || '',
        }), sourceMoveState);
        if (destinationMoveState.itemName !== sourceMoveState.itemName) {
          throw new Error(`Movimentacao entre modulos nao preservou o registro: ${JSON.stringify({ sourceMoveState, destinationMoveState })}`);
        }

        const openedWorksBoard = await page.evaluate(() => {
          const boardButton = [...document.querySelectorAll('.atlas-v2-board-row')]
            .find((entry) => entry.textContent.includes('Obras de Documenta'));
          boardButton?.click();
          return Boolean(boardButton);
        });
        if (!openedWorksBoard) throw new Error('Quadro de Obras de Documentacao ausente.');
        await page.waitForTimeout(100);
        await page.locator('[data-action="change-view"][data-view="works"]').first().click();
        await page.waitForTimeout(100);
        for (const sectorName of ['POP', 'CEO', 'CTO']) {
          let sector = page.locator(`.atlas-v2-work-sector[data-work-sector="${sectorName}"]`);
          if (!await sector.count()) throw new Error(`Setor ${sectorName} ausente na visualizacao Obras.`);
          if (await sector.evaluate((element) => element.classList.contains('is-collapsed'))) {
            await sector.locator('[data-action="toggle-work-sector"]').click();
            await page.waitForTimeout(80);
          }
          sector = page.locator(`.atlas-v2-work-sector[data-work-sector="${sectorName}"]`);
          const rowsBefore = await sector.locator('.atlas-v2-item-row').count();
          await sector.locator('[data-action="add-work-element"]').click();
          await page.waitForTimeout(120);
          sector = page.locator(`.atlas-v2-work-sector[data-work-sector="${sectorName}"]`);
          const rowsAfter = await sector.locator('.atlas-v2-item-row').count();
          const createdName = await sector.locator('[data-item-name]').last().inputValue();
          if (rowsAfter !== rowsBefore + 1 || createdName !== 'Novo elemento') {
            throw new Error(`Criacao de elemento em ${sectorName} falhou: ${rowsBefore} -> ${rowsAfter}, ${createdName}`);
          }
        }

        await page.locator('[data-action="user-menu"]').click();
        await page.locator('[data-action="open-administration"]').click();
        await page.locator('.atlas-v2-admin-tabs [data-action="admin-tab"][data-admin-tab="system"]').click();
        await page.waitForSelector('.atlas-v2-admin-storage-row');
          if (await page.locator('[data-action="admin-new-storage"], [data-action="admin-edit-storage"]').count()) {
            throw new Error('Configuração individual de armazenamento ainda aparece.');
        }
        await page.screenshot({
          path: path.join(capturas, 'smoke-admin-drive.png'),
          fullPage: false,
        });
      }
      if (viewport.name.startsWith('mobile')) {
        await assertNoHorizontalOverflow(page, `${viewport.name}/table`);
        const mobileColumns = await page.evaluate(() => ({
          expected: window.__ATLAS_TEST__.activeBoardColumnCount(),
          rendered: document.querySelectorAll('.atlas-v2-field-card:first-of-type .atlas-v2-field-card-fields > label').length,
        }));
        if (mobileColumns.rendered !== mobileColumns.expected) {
          throw new Error(`Campos incompletos em ${viewport.name}: ${JSON.stringify(mobileColumns)}`);
        }
        const fieldActions = await page.evaluate(() => {
          const actions = document.querySelector('.atlas-v2-field-actions');
          const firstCard = document.querySelector('.atlas-v2-field-card');
          if (!actions || !firstCard) return null;
          const actionsRect = actions.getBoundingClientRect();
          const cardRect = firstCard.getBoundingClientRect();
          return {
            position: getComputedStyle(actions).position,
            actionsBottom: Math.round(actionsRect.bottom),
            cardTop: Math.round(cardRect.top),
          };
        });
        if (fieldActions && (fieldActions.position === 'fixed' || fieldActions.actionsBottom > fieldActions.cardTop)) {
          throw new Error(`Barra de acoes sobrepondo campos em ${viewport.name}: ${JSON.stringify(fieldActions)}`);
        }
        for (const view of ['works', 'kanban', 'gantt', 'table']) {
          const tab = page.locator(`[data-action="change-view"][data-view="${view}"]`);
          if (!await tab.count()) continue;
          await tab.first().click();
          await page.waitForTimeout(80);
          await assertNoHorizontalOverflow(page, `${viewport.name}/${view}`);
          if (viewport.name === 'mobile-390' && view !== 'table') {
            await page.screenshot({
              path: path.join(capturas, `smoke-mobile-${view}.png`),
              fullPage: false,
            });
          }
        }
        if (viewport.name === 'mobile-390') {
          const openedWorksBoard = await page.evaluate(() => {
            const boardButton = [...document.querySelectorAll('.atlas-v2-board-row')]
              .find((entry) => entry.textContent.includes('Obras de Documenta'));
            boardButton?.click();
            return Boolean(boardButton);
          });
          if (openedWorksBoard) {
            await page.waitForTimeout(100);
            const worksTab = page.locator('[data-action="change-view"][data-view="works"]');
            if (await worksTab.count()) {
              await worksTab.first().click();
              await page.waitForTimeout(100);
              await assertNoHorizontalOverflow(page, `${viewport.name}/works`);
              await page.screenshot({
                path: path.join(capturas, 'smoke-mobile-works.png'),
                fullPage: false,
              });
            }
          }
        }
      }
      await page.close();
    }
    const manual = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    manual.on('pageerror', (error) => errors.push(`manual: ${error.message}`));
    await manual.goto(configuredTarget
      ? `${configuredBase}/manual.html?auditSmoke=${Date.now()}`
      : pathToFileURL(path.join(root, 'manual.html')).href, { waitUntil: 'load' });
    await manual.waitForSelector('#guide-nav a');
    const manualState = await manual.evaluate(() => ({
      title: document.title,
      text: document.body.innerText,
      sections: document.querySelectorAll('section.section').length,
    }));
    // O manual e a unica porta de entrada de quem nao acompanhou as versoes.
    // Esta conferencia estava presa em 'V2.4.0' e por isso nao acusou o manual
    // ficar para tras na 2.4.2 e de novo na 2.4.3. Agora ela compara com a
    // versao publicada (config/config.js) - se falhar, o manual e que precisa
    // ser atualizado, nao esta linha.
    const versaoDoManual = rodapeEsperado.replace(/^V/, '').split(' ')[0];
    if (!manualState.title.includes(versaoDoManual)) {
      throw new Error(`Manual desatualizado: titulo diz "${manualState.title}", a versao publicada e ${rodapeEsperado}.`);
    }
    if (!manualState.text.includes('Recursos da V2.1')) throw new Error('Novidades ausentes do manual.');
    if (manualState.sections < 10) throw new Error('Manual interativo incompleto.');
    await manual.screenshot({
      path: path.join(capturas, 'smoke-manual.png'),
      fullPage: false,
    });
    await manual.close();
    if (errors.length) throw new Error(errors.join('\n'));
    console.log(`Atlas V${versaoPacote}: smoke visual aprovado.`);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
