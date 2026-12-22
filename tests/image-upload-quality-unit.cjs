const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'v2.js'), 'utf8');
const start = source.indexOf('  async function prepareImageForAtlas(');
const end = source.indexOf('\n  async function prepareFileForAtlas(', start);
assert(start >= 0 && end > start, 'Image preparation function must be present');

let validated = 0;
const prepareImageForAtlas = new Function(
  'validateAttachmentFile', 'readFileDataUrl',
  `${source.slice(start, end)}\nreturn prepareImageForAtlas;`,
)(
  (file) => { validated += 1; if (file.size > 30 * 1024 * 1024) throw new Error('Arquivo muito grande.'); },
  async (file) => `data:${file.type};base64,${file.bytes.toString('base64')}`,
);

(async () => {
  for (const type of ['image/jpeg', 'image/png', 'image/webp', 'image/gif']) {
    const bytes = Buffer.from([0, 1, 2, 127, 128, 255]);
    const file = { name: 'original', type, size: bytes.length, bytes };
    const prepared = await prepareImageForAtlas(file);
    assert.equal(prepared.name, file.name);
    assert.equal(prepared.mimeType, type);
    assert.equal(prepared.size, bytes.length);
    assert.deepEqual(Buffer.from(prepared.base64, 'base64'), bytes);
    assert.equal(prepared.dataUrl, `data:${type};base64,${prepared.base64}`);
  }
  assert.equal(validated, 4);
  await assert.rejects(prepareImageForAtlas({ name: 'texto.txt', type: 'text/plain', size: 2, bytes: Buffer.from('x') }), /não é uma imagem válida/);
  await assert.rejects(prepareImageForAtlas({ name: 'enorme.jpg', type: 'image/jpeg', size: 31 * 1024 * 1024 }), /muito grande/);
  console.log('PASS image upload: original bytes, MIME and size preserved for JPEG, PNG, WebP and GIF');
})().catch((error) => { console.error(error); process.exitCode = 1; });
