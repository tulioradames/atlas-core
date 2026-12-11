const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
// Mesmo pacote do tests/helpers/forms-database.cjs (devDependency); ATLAS_PGLITE_PATH
// aponta para outra copia quando necessario.
const { PGlite } = require(process.env.ATLAS_PGLITE_PATH || '@electric-sql/pglite');
const root = path.resolve(__dirname, '..');
const fixture = fs.readFileSync(path.join(__dirname, 'notification-sla-database.sql'), 'utf8');
const migration = fs.readFileSync(path.join(root, 'server/atlas-api/sql/010_sla_notificacoes_unicas.sql'), 'utf8');
const itemId = '00000000-0000-0000-0000-000000000003';
(async () => {
  const db = new PGlite();
  try {
    // Use the same SQL fixture, without psql commands or its server safety guard.
    await db.exec(fixture.slice(fixture.indexOf('create table public.atlas_v2_sla_estado'), fixture.indexOf('-- The fixture transaction')));
    await db.exec(migration);
    const scenarios = fixture.slice(fixture.indexOf('\nbegin;', fixture.indexOf('\\ir')));
    await db.exec(scenarios);
    console.log('PASS PostgreSQL: duplicated source/recipients, second scan, level transition, silent initialization');

    await db.exec(`insert into public.atlas_v2_sla_estado values
      ('00000000-0000-0000-0000-000000000002','Test','${itemId}','POP','warning',2);`);
    let scan = (await db.query('select * from public.atlas_v2_scan_sla(false)')).rows[0];
    assert.equal(scan.notificados, 1);
    for (let i = 0; i < 10; i++) {
      scan = (await db.query('select * from public.atlas_v2_scan_sla(false)')).rows[0];
      assert.equal(scan.notificados, 0);
    }
    assert.equal(Number((await db.query('select count(*) as n from public.atlas_v2_notifications')).rows[0].n), 1);
    await db.exec(`insert into public.atlas_v2_sla_estado select board_id,board_nome,
      '00000000-0000-0000-0000-000000000004'::uuid,item_nome,level,dias from public.atlas_v2_sla_estado limit 1;`);
    scan = (await db.query('select * from public.atlas_v2_scan_sla(false)')).rows[0];
    assert.equal(scan.notificados, 1, 'Different items with the same name must notify');

    await db.exec(`create or replace function public.atlas_v2_sla_destinatarios(uuid) returns table(user_id uuid)
      language sql as $$ values ('00000000-0000-0000-0000-000000000001'::uuid),
      ('00000000-0000-0000-0000-000000000005'::uuid) $$;`);
    scan = (await db.query('select * from public.atlas_v2_scan_sla(false)')).rows[0];
    assert.equal(scan.notificados, 2, 'Each new recipient receives their own alerts');
    await db.exec(`delete from public.atlas_v2_sla_estado where item_id='${itemId}';`);
    await db.query('select * from public.atlas_v2_scan_sla(false)');
    await db.exec(`insert into public.atlas_v2_sla_estado values
      ('00000000-0000-0000-0000-000000000002','Test','${itemId}','POP','warning',2);`);
    scan = (await db.query('select * from public.atlas_v2_scan_sla(false)')).rows[0];
    assert.equal(scan.notificados, 2, 'A new occurrence after leaving the state must notify');

    await db.exec(`create function public.reject_test_notification() returns trigger language plpgsql as $$
      begin raise exception 'test insertion failure'; end $$;
      create trigger reject_test_notification before insert on public.atlas_v2_notifications
      for each row execute function public.reject_test_notification();
      update public.atlas_v2_sla_estado set level='late',dias=-1;`);
    await assert.rejects(db.query('select * from public.atlas_v2_scan_sla(false)'), /test insertion failure/);
    assert.equal(Number((await db.query("select count(*) as n from public.atlas_v2_sla_marks where level='late'")).rows[0].n), 0);
    await db.exec('drop trigger reject_test_notification on public.atlas_v2_notifications');
    scan = (await db.query('select * from public.atlas_v2_scan_sla(false)')).rows[0];
    assert.equal(scan.notificados, 4, 'Retry after failed notification must not lose alerts');
    await db.exec(migration);
    scan = (await db.query('select * from public.atlas_v2_scan_sla(false)')).rows[0];
    assert.equal(scan.notificados, 0, 'Reapplying migration must preserve marks');
    console.log('PASS PostgreSQL: ten repeated scans, same-name items, recipient isolation, recurrence, failed insertion rollback/retry and migration reapplication');
  } finally { await db.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
