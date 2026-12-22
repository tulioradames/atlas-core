const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'v2.js'), 'utf8');
const start = source.indexOf('  function dashboardWidgets(boardEntry) {');
const end = source.indexOf('  function calendarMonth(boardEntry) {', start);
assert.ok(start >= 0 && end > start, 'funcoes do painel encontradas');

const parent = { id: 'parent', name: 'Poste', values: { amount: '10', status: 'Feito' }, subitems: [] };
const child = { id: 'child', name: 'CTO', values: { amount: '5', status: 'Aberto' }, subitems: [] };
const other = { id: 'other', name: 'Outro', values: { amount: '', status: 'Aberto' }, subitems: [] };
const group = { id: 'group', name: 'Campo', items: [parent] };
const otherGroup = { id: 'other-group', name: 'Escritorio', items: [other] };
const rows = [
  { item: parent, group, parent: null },
  { item: child, group, parent },
  { item: other, group: otherGroup, parent: null },
];
const board = { id: 'board', name: 'Teste', settings: {}, groups: [group, otherGroup], columns: [
  { id: 'amount', name: 'Valor', type: 'number' },
  { id: 'status', name: 'Status', type: 'status' },
] };
const context = {
  deepClone: (value) => JSON.parse(JSON.stringify(value)),
  flatBoardItems: () => rows,
  hasPermission: () => true,
  findBoard: () => ({ board }),
  columnAppliesToGroup: () => true,
  itemIsCompleted: (_board, item) => item.values.status === 'Feito',
  boardSlaState: () => null,
  formulaColumnValue: () => 0,
  escapeHtml: (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),
  attr: (value) => String(value).replace(/"/g, '&quot;'),
};
vm.runInNewContext(source.slice(start, end) + '\nglobalThis.dashboardTest = { dashboardSections, ensureDashboardSections, dashboardRowsForWidget, dashboardMetricValue, renderDashboardWidget, renderDashboard };', context);
const api = context.dashboardTest;

assert.equal(api.dashboardSections(board).length, 1);
assert.equal(api.dashboardSections(board)[0].widgets[0].type, 'total');
board.settings.dashboardWidgets = [{ id: 'legacy', title: 'Antigo', type: 'total' }];
assert.equal(api.dashboardSections(board)[0].widgets[0].id, 'legacy');
api.ensureDashboardSections(board);
assert.equal(board.settings.dashboardWidgets, undefined);
assert.equal(board.settings.dashboardSections[0].widgets[0].id, 'legacy');

const picked = { scope: 'items', itemIds: ['parent'], includeSubitems: true };
for (const filter of [{}, { scope: 'group', groupId: group.id }, picked, { ...picked, itemIds: ['child'] }, { ...picked, itemIds: ['parent', 'child'] }]) {
  const children = api.dashboardRowsForWidget(board, rows, { ...filter, onlySubitems: true });
  assert.deepEqual(children.map(row => row.item.id), ['child']);
  assert.equal(api.dashboardMetricValue(board, children, { type: 'sum', columnId: 'amount' }), '5');
}
assert.deepEqual(Array.from(api.dashboardRowsForWidget(board, rows, picked), (entry) => entry.item.id), ['parent', 'child']);
assert.deepEqual(Array.from(api.dashboardRowsForWidget(board, rows, { ...picked, includeSubitems: false }), (entry) => entry.item.id), ['parent']);
assert.deepEqual(Array.from(api.dashboardRowsForWidget(board, rows, { scope: 'group', groupId: 'other-group' }), (entry) => entry.item.id), ['other']);
assert.equal(api.dashboardMetricValue(board, rows, { type: 'total' }), 3);
assert.equal(api.dashboardMetricValue(board, rows, { type: 'completed' }), 1);
assert.equal(api.dashboardMetricValue(board, rows, { type: 'sum', columnId: 'amount' }), '15');
assert.equal(api.dashboardMetricValue(board, rows, { type: 'average', columnId: 'amount' }), '7,5');
assert.ok(api.renderDashboardWidget(board, rows, { id: 'note', type: 'note', title: 'Aviso', text: '<script>alert(1)</script>' }).includes('&lt;script&gt;'));
assert.ok(!api.renderDashboardWidget(board, rows, { id: 'note', type: 'note', title: 'Aviso', text: '<script>alert(1)</script>' }).includes('<script>'));
const list = api.renderDashboardWidget(board, rows, { id: 'list', type: 'item_list', title: 'Selecionados', ...picked });
assert.ok(list.includes('Poste') && list.includes('CTO') && !list.includes('Outro'));
assert.ok(api.renderDashboard(board).includes('Visão geral'));

console.log('PASS: painel V2.5.7 - legado, setores, recortes, indicadores e observacoes');
