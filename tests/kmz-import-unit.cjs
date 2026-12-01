const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

let chromium;
try { ({ chromium } = require('playwright')); }
catch (_) {
  ({ chromium } = require(path.join(process.env.USERPROFILE || '', '.cache', 'codex-runtimes', 'codex-primary-runtime', 'dependencies', 'node', 'node_modules', 'playwright')));
}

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
    const page = await browser.newPage();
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
    console.log('KMZ/KML: estrutura, coordenadas, campos extras e arquivo invalido OK');
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
