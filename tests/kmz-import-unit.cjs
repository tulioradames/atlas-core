const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

// PLAYWRIGHT_PACKAGE aponta para uma instalacao fora do projeto (o CI instala
// a versao fixada em uma pasta temporaria, sem mexer no lockfile).
const { chromium } = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');

function kmz(xml) {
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
  const directoryOffset = local.length + name.length + compressed.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(directoryOffset, 16);
  return Buffer.concat([local, name, compressed, central, name, end]);
}

(async () => {
  const executablePath = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'].find(fs.existsSync);
  const browser = await chromium.launch({ headless: true, executablePath });
  try {
    const page = await browser.newPage({ hasTouch: true, deviceScaleFactor: 1.25 });
    await page.goto('file:///' + path.resolve(__dirname, '..', 'index.html').replace(/\\/g, '/'));
    await page.addScriptTag({ path: path.resolve(__dirname, '..', 'js', 'kmz-import.js') });
    const xml = '<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Folder><name>Obras</name><Folder><name>Trecho A</name><Placemark><name>Poste 1</name><description>Inspecao</description><Point><coordinates>-35.2,-5.1,0</coordinates></Point><ExtendedData><Data name="Protocolo"><value>123</value></Data></ExtendedData></Placemark><Placemark><name>Linha</name><LineString><coordinates>-35,-5 -36,-6</coordinates></LineString></Placemark></Folder></Folder></Document></kml>';
    const result = await page.evaluate(async ({ xml, bytes }) => {
      const kmlFile = new File([xml], 'teste.kml');
      const kmzFile = new File([new Uint8Array(bytes)], 'teste.kmz');
      return {
        kml: await window.AtlasKmzImport.read(kmlFile),
        kmz: await window.AtlasKmzImport.read(kmzFile),
        invalid: await window.AtlasKmzImport.read(new File(['bad'], 'bad.kmz')).catch((error) => error.message),
      };
    }, { xml, bytes: Array.from(kmz(xml)) });
    assert.deepEqual(result.kmz, result.kml);
    assert.equal(result.kml.rows.length, 2);
    assert.equal(result.kml.rows[0]['Setor'], 'Obras');
    assert.equal(result.kml.rows[0]['Elemento pai'], 'Trecho A');
    assert.equal(result.kml.rows[0]['Localização'], '-5.1, -35.2');
    assert.equal(result.kml.rows[0]['Protocolo'], '123');
    assert.equal(result.kml.rows[1]['Geometria'], 'LineString');
    assert.match(result.invalid, /KMZ inválido/);
    const grouping = await page.evaluate(() => {
      const rows = [
        { Nome: 'CTO 1', Localização: '-5.1000001, -35.2000001' },
        { Nome: 'Poste 1', Localização: '-5.1, -35.2' },
        { Nome: 'Poste 2', Localização: '-6, -36' },
        { Nome: 'CTO 2', Localização: '-6, -36' },
        { Nome: 'CTO sem poste', Localização: '-7, -37' },
      ];
      return window.AtlasKmzImport.plan(rows, ['CTO', 'Poste', 'Poste', 'CTO', 'CTO'], 'Poste')
        .map(({ index, parentIndex }) => ({ index, parentIndex }));
    });
    assert.deepEqual(grouping, [
      { index: 1, parentIndex: -1 },
      { index: 2, parentIndex: -1 },
      { index: 0, parentIndex: 1 },
      { index: 3, parentIndex: 2 },
      { index: 4, parentIndex: -1 },
    ]);
    const typedXml = '<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Folder><name>Poste</name><Placemark><name>P1</name><Point><coordinates>-35.2,-5.1</coordinates></Point></Placemark></Folder><Folder><name>CTO</name><Placemark><name>C1</name><Point><coordinates>-35.2,-5.1</coordinates></Point></Placemark></Folder></Document></kml>';
    const typed = await page.evaluate(async ({ xml, bytes }) => window.AtlasKmzImport.read(new File([new Uint8Array(bytes)], 'tipos.kmz')),
      { xml: typedXml, bytes: Array.from(kmz(typedXml)) });
    assert.deepEqual(typed.types, ['Poste', 'CTO']);
    await page.route('https://tile.openstreetmap.org/**', route => route.abort());
    const source = fs.readFileSync(path.resolve(__dirname, '..', 'js/v2.js'), 'utf8');
    const extract = name => source.match(new RegExp('  (?:async )?function ' + name + '\\([\\s\\S]*?\\n  }'))[0];
    await page.addScriptTag({ content: `(() => {
      const runtime = { assetLoads: new Map() }, ATLAS_BUILD = 'test';
      const storageConnection = () => null, storageForContext = () => null;
      ${['loadAssetScript', 'mapAttachmentType', 'openAttachmentMap', 'atlasFilesLegacyLinkId', 'attachmentPreviewMarkup'].map(extract).join('\n')}
      window.previewTest = async entry => {
        document.body.innerHTML = attachmentPreviewMarkup(entry, {type:'file'});
        await openAttachmentMap(document.querySelector('.atlas-attachment-map'), { entry });
      };
    })();` });
    const mixed = xml.replace('</Document>', '<Placemark><Polygon><outerBoundaryIs><LinearRing><coordinates>-35,-5 -35,-6 -36,-6 -35,-5</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></Document>');
    const entry = { name: 'Mapa.KMZ', dataUrl: 'data:application/octet-stream;base64,' + kmz(mixed).toString('base64') };
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 720 });
      await page.evaluate(data => window.previewTest(data), entry);
      const canvas = page.locator('.atlas-attachment-map canvas:not(.atlas-cable-tile)');
      await canvas.waitFor({ timeout: 4000 });
      await page.waitForFunction(() => {
        const c = document.querySelector('canvas:not(.atlas-cable-tile)');
        const pixels = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        return [[145,54,173]].every(([r,g,b]) =>
          pixels.some((v,i) => i % 4 === 0 && v === r && pixels[i+1] === g && pixels[i+2] === b));
      }, null, { timeout: 4000 });
      assert.equal(await page.locator('.atlas-network-pin[data-type="POSTE"] svg').count(), 1);
      const cable = await page.evaluateHandle(() => Array.from(document.querySelectorAll('.atlas-cable-tile')).find(tile => {
        const data = tile.getContext('2d').getImageData(0, 0, tile.width, tile.height).data;
        return data.some((v,i) => i % 4 === 0 && v === 9 && data[i+1] === 98 && data[i+2] === 203);
      }));
      const cableStart = await cable.boundingBox();
      const originalPixels = await cable.evaluate(tile => tile.toDataURL());
      const checkCable = async () => {
        assert.equal(await cable.evaluate(tile => tile.toDataURL()), originalPixels);
        const box = await cable.boundingBox();
        assert.ok(Math.abs(box.x - cableStart.x - 160) < 2);
        assert.equal(box.width, cableStart.width);
      };
      const pane = page.locator('.leaflet-map-pane');
      const start = await pane.boundingBox();
      if (width > 600) {
        await page.mouse.move(100, 300);
        await page.mouse.down();
        for (const x of [105, 106, 107, 108]) {
          await page.mouse.move(x, 300);
          const offset = ((await cable.boundingBox()).x - cableStart.x) * 1.25;
          assert.ok(Math.abs(offset - Math.round(offset)) < 0.001, 'Cabo entre pixels físicos');
          assert.ok(Math.abs(offset - (x - 100) * 1.25) <= 0.501);
        }
        await page.mouse.move(260, 300, { steps: 8 });
        await checkCable();
        await page.mouse.up();
      } else {
        const session = await page.context().newCDPSession(page);
        const touch = (type, x) => session.send('Input.dispatchTouchEvent', {
          type, touchPoints: x ? [{ x, y: 300 }] : []
        });
        await touch('touchStart', 100);
        for (let x = 120; x <= 260; x += 20) await touch('touchMove', x);
        await checkCable();
        await touch('touchEnd');
        await session.detach();
      }
      const release = await pane.boundingBox();
      assert.ok(Math.abs(release.x - start.x - 160) < 2, 'O mapa deve acompanhar o arraste');
      await page.waitForTimeout(500);
      assert.deepEqual(await pane.boundingBox(), release, 'O mapa deve parar ao soltar');
      await checkCable();
      await page.locator('.leaflet-control-zoom-in').click();
      await page.locator('button.atlas-map-fit').click();
    }
    const types = ['CTO','CEO','POSTE','POP','RESERVA','FALHA','PONTO'];
    const pins = '<kml><Document>' + [...types, 'CEO'].map((type,i) =>
      '<Folder><name>' + type + 's</name><Placemark><name>Local ' + i + '</name><Point><coordinates>' +
      (i % 7) + ',0</coordinates></Point></Placemark></Folder>').join('') + '</Document></kml>';
    await page.evaluate(data => window.previewTest(data), {name:'rede.kmz',dataUrl:'data:application/octet-stream;base64,' + kmz(pins).toString('base64')});
    assert.deepEqual(await page.locator('.atlas-network-pin').evaluateAll(nodes => nodes.map(n => n.dataset.type)), types);
    assert.equal(await page.locator('.atlas-network-pin b').innerText(), '2');
    await page.locator('.atlas-network-pin').first().click({timeout:3000});
    assert.match(await page.locator('.leaflet-popup-content').innerText(), /Local 7/);
    const categories = [
      ['Caixas de emenda (17)', 'CE123456 96f', 'CEO'],
      ['Estações (1)', 'ES123456', 'POP'],
      ['Terminais de atendimento (232)', 'TA123456', 'CTO'],
      ['Caixa de emenda', 'Poste 123', 'CEO'],
      ['Terminal de atendimento', 'Equipamento 1', 'CTO'],
      ['Estação', 'Local 2', 'POP'],
      ['Postes', 'CTO 11', 'POSTE'],
      ['Diversos', 'Escola', 'PONTO']
    ];
    const network = '<kml xmlns="http://www.opengis.net/kml/2.2"><Document>' +
      categories.map(([folder, title], i) => '<Folder><name>' + folder + '</name><Placemark><name>' + title +
        '</name><styleUrl>#estilo123</styleUrl><Point><coordinates>' + i + ',0</coordinates></Point></Placemark></Folder>').join('') +
      '</Document></kml>';
    await page.evaluate(data => window.previewTest(data), {name:'export.kmz',dataUrl:'data:application/octet-stream;base64,' + kmz(network).toString('base64')});
    assert.deepEqual(await page.locator('.atlas-network-pin').evaluateAll(nodes => nodes.map(n => n.dataset.type)), categories.map(row => row[2]));
    const styled = '<kml xmlns="http://www.opengis.net/kml/2.2"><Document>' +
      '<Style id="red"><LineStyle><color>ff0000ff</color></LineStyle></Style>' +
      '<StyleMap id="pair"><Pair><key>normal</key><styleUrl>#red</styleUrl></Pair></StyleMap>' +
      ['<styleUrl>#pair</styleUrl>',
       '<styleUrl>#red</styleUrl><Style><LineStyle><color>80fe51ae</color></LineStyle></Style>',
       '<Style><LineStyle><color>bad</color></LineStyle></Style>'].map((style, i) =>
        '<Placemark>' + style + '<LineString><coordinates>0,' + i + ' 1,' + i +
        '</coordinates></LineString></Placemark>').join('') + '</Document></kml>';
    const colors = await page.evaluate(async bytes => {
      const doc = await AtlasKmzImport.mapDocument(new Uint8Array(bytes).buffer, true);
      const host = document.createElement('div');
      host.style.cssText = 'width:360px;height:320px';
      document.body.append(host);
      const map = AtlasKmzViewer.draw(host, doc);
      const lines = [];
      map.eachLayer(layer => {
        for (const cable of layer.cables || []) lines.push([cable.options.color, cable.options.opacity]);
      });
      host.remove();
      return lines;
    }, Array.from(kmz(styled)));
    assert.deepEqual(colors, [['#ff0000', 1], ['#ae51fe', 128 / 255], ['#0962cb', 1]]);
    await page.evaluate(() => window.previewTest({name:'falha.kmz', dataUrl:'data:,invalid'}));
    assert.match(await page.locator('.atlas-attachment-map').innerText(), /KMZ inválido/);
    await page.evaluate(() => window.previewTest({name:'falha.kml', dataUrl:'data:,%3C!DOCTYPE%20kml%3E%3Ckml/%3E'}));
    assert.match(await page.locator('.atlas-attachment-map').innerText(), /entidades externas/);
    console.log('KMZ/KML: estrutura, coordenadas, campos extras e arquivo invalido OK');
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
