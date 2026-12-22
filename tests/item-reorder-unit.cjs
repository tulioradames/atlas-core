const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'js', 'v2.js'), 'utf8');
const start = source.indexOf('  function reorderedItemCollection(');
const end = source.indexOf('\n  function openCreateModal(', start);
assert(start >= 0 && end > start, 'Reorder implementation must be present');
const implementation = source.slice(start, end);

function fixture() {
  const rows = ['a', 'b', 'c'].map((id, order) => ({ id, name: id, order, groupId: 'group' }));
  const group = { id: 'group', items: rows };
  const board = { id: 'board', groups: [group] };
  const runtime = {
    remoteMode: true, authClient: null, remoteRows: { atlas_v2_items: rows.map((entry) => ({
      id: entry.id, board_id: 'board', group_id: 'group', parent_item_id: null,
      nome: entry.name, ordem: entry.order, arquivado: false,
    })) }, columnSort: { scope: { columnId: 'column', dir: 'asc' } },
  };
  const calls = { rpc: [], saves: [], renders: 0, toasts: [], conflicts: false, allow: true, connected: true };
  runtime.authClient = { async rpc(name, payload) {
    calls.rpc.push({ name, payload });
    if (calls.fail) return { error: new Error('Servidor recusou'), data: null };
    return { error: null, data: { success: true, applied: payload.p_changes.atlas_v2_items.length } };
  } };
  const findItem = (_, id) => {
    const item = group.items.find((entry) => entry.id === id);
    return item ? { item, group, parent: null, collection: group.items } : null;
  };
  const sandbox = {
    runtime, console: { error() {} },
    findBoard: () => ({ board }), findItem,
    confirmServerConnection: async () => calls.connected,
    syncRemoteData: async () => true,
    hasPermission: () => calls.allow,
    remoteItemRowForAttachment: (_, found) => ({
      id: found.item.id, board_id: 'board', group_id: 'group', parent_item_id: null,
      nome: found.item.name, ordem: found.item.order, arquivado: false,
    }),
    verifyRemoteSyncConflicts: async () => calls.conflicts ? ['a'] : [],
    replaceRemoteBaselineRow: (_, row) => {
      const index = runtime.remoteRows.atlas_v2_items.findIndex((entry) => entry.id === row.id);
      runtime.remoteRows.atlas_v2_items[index] = row;
    },
    groupFilterScope: () => 'scope',
    saveData: (message, options) => calls.saves.push({ message, options }),
    render: () => { calls.renders += 1; },
    toast: (message) => calls.toasts.push(message),
  };
  vm.createContext(sandbox);
  vm.runInContext(`${implementation}\nthis.reorder = reorderItemWithinBoard; this.plan = reorderedItemCollection;`, sandbox);
  return { group, runtime, calls, reorder: sandbox.reorder, plan: sandbox.plan };
}

(async () => {
  {
    const { group, plan } = fixture();
    assert.equal(plan(group.items, 'c', 'a').map((entry) => entry.id).join(','), 'c,a,b');
    assert.equal(plan(group.items, 'a', 'c', true).map((entry) => entry.id).join(','), 'b,c,a');
    assert.equal(plan(group.items, 'a', null).map((entry) => entry.id).join(','), 'b,c,a');
    assert.equal(plan(group.items, 'a', 'a'), null);
    assert.equal(plan(group.items, 'missing', 'a'), null);
    assert.equal(group.items.map((entry) => entry.id).join(','), 'a,b,c');
  }
  {
    const { group, runtime, calls, reorder } = fixture();
    group.items[0].subitems = [{ id: 'child' }];
    await reorder('a', 'c', true);
    assert.equal(group.items.map((entry) => entry.id).join(','), 'b,c,a');
    assert.equal(group.items[2].subitems[0].id, 'child');
    assert.equal(group.items.map((entry) => entry.order).join(','), '0,1,2');
    assert.equal(calls.rpc.length, 1);
    assert.equal(calls.rpc[0].name, 'atlas_v2_apply_sync_batch');
    assert.equal(calls.rpc[0].payload.p_changes.atlas_v2_items.map((entry) => entry.id).join(','), 'b,c,a');
    assert.equal(runtime.remoteRows.atlas_v2_items.find((entry) => entry.id === 'a').ordem, 2);
    assert.equal(runtime.columnSort.scope, undefined);
    assert.equal(calls.saves[0].options.remote, false);
    assert.equal(calls.renders, 1);
  }
  for (const failure of ['fail', 'conflicts', 'connected', 'allow']) {
    const { group, calls, reorder } = fixture();
    calls[failure] = failure === 'fail' || failure === 'conflicts';
    await reorder('a', 'c', true);
    assert.equal(group.items.map((entry) => entry.id).join(','), 'a,b,c', `${failure} must not change the visible order`);
    assert.equal(calls.saves.length, 0);
    assert.equal(calls.renders, 0);
    assert.equal(calls.toasts.length, 1);
  }
  assert(source.includes('class="atlas-v2-drag-handle" draggable="true"'), 'Only the handle should start a table-row drag');
  assert(source.includes("event.target.closest('.atlas-v2-item-row[data-item-id]')"), 'Dropping must identify the destination row');
  console.log('PASS item reorder: row target, saved positions, hierarchy, permissions and failure safety');
})().catch((error) => { console.error(error); process.exitCode = 1; });
