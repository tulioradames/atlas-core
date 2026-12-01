'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = fs.readFileSync(path.join(__dirname, '../js/v2.js'), 'utf8');
const start = source.indexOf('  function locationCoordinates(');
const end = source.indexOf('  function locationPreviewMarkup(', start);
assert.ok(start > 0 && end > start);
const sandbox = {};
vm.runInNewContext(source.slice(start, end) + '\nthis.parse = locationCoordinates; this.url = locationMapUrl;', sandbox);
for (const input of ['-7.12, -35.88', '-7.12; -35.88', '-7.12 -35.88', '-7,12; -35,88']) {
  assert.equal(sandbox.parse(input)?.lat, -7.12);
  assert.equal(sandbox.parse(input)?.lng, -35.88);
}
for (const input of ['', 'Ponto de rede', '91,0', '0,181', '-91,-181', 'NaN,Infinity', '1,2,3', '<script>1,2</script>']) assert.equal(sandbox.parse(input), null);
assert.equal(sandbox.parse('0, 0')?.lat, 0);
assert.equal(sandbox.parse('-90,180')?.lng, 180);
const url = new URL(sandbox.url(sandbox.parse('-7.12,-35.88')));
assert.equal(url.hostname, 'maps.google.com');
assert.equal(url.searchParams.get('q'), '-7.12,-35.88');
assert.equal(url.searchParams.get('output'), 'embed');
const sortStart = source.indexOf('  function sortRowsByColumn(');
const sortEnd = source.indexOf('  function scopeFilterCount(', sortStart);
assert.ok(sortStart > 0 && sortEnd > sortStart);
sandbox.runtime = { locationSort: { boardId: 'board', columnId: 'geo', origin: { lat: 0, lng: 0 }, dir: 'near' }, columnSort: {} };
vm.runInNewContext(source.slice(sortStart, sortEnd) + '\nthis.sort = sortRowsByColumn;', sandbox);
const board = { id: 'board', columns: [{ id: 'geo', type: 'location' }] };
const rows = [
  { name: 'longe', values: { geo: '0, 2' } },
  { name: 'sem local', values: { geo: '' } },
  { name: 'perto', values: { geo: '0, 0.5' } },
];
assert.equal(sandbox.sort(board, 'scope', rows).map((row) => row.name).join(','), 'perto,longe,sem local');
sandbox.runtime.locationSort.dir = 'far';
assert.equal(sandbox.sort(board, 'scope', rows).map((row) => row.name).join(','), 'longe,perto,sem local');
assert.equal(rows[0].name, 'longe', 'A ordem da tabela nao deve alterar os dados salvos.');
console.log('PASS localizacao: coordenadas, limites, zero, texto legado e URL segura');
