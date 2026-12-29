// Run with node _tests/check-flower-synopses.mjs and @electric-sql/pglite@0.6.3.
// All data, roles and sessions live in this isolated in-memory database.
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

const dir = new URL('../supabase/migrations/', import.meta.url);
const files = await readdir(dir);
async function migration(suffix) {
  const matches = files.filter(name => name.endsWith('_' + suffix + '.sql'));
  assert.equal(matches.length, 1, 'Expected one migration for ' + suffix);
  return readFile(new URL(matches[0], dir), 'utf8');
}

const db = new PGlite({ extensions: { pgcrypto } });
const val = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
const id = n => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
async function as(n, aal = 'aal2') {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claims', $1, false)",
    [JSON.stringify({ sub: n ? id(n) : null, aal })]);
  await db.exec(n ? 'set role authenticated' : 'set role anon');
}
async function denied(call, code = '42501') {
  await db.exec('savepoint attempt');
  await assert.rejects(call, { code });
  await db.exec('rollback to attempt; release attempt');
}
const visible = () => val('select public.flower_synopses()');
const staff = () => val('select public.flower_synopses(p_staff => true)');
const save = (key, text, expected) => val(
  'select public.save_flower_synopsis(p_key => $1, p_summary => $2, p_expected => $3)',
  [key, text, expected]);
const review = (key, decision, rev, note, share) => val(
  'select public.save_flower_review_v2($1, $2, $3, $4, $5)', [key, decision, note, rev, share]);
const snapshot = async key => ({
  decisions: await val('select public.flower_statuses()'),
  reviews: await val('select public.flower_reviews()'),
  comments: await val('select public.flower_comments($1)', [key])
});

try {
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.jwt() returns jsonb language sql stable as $$
      select nullif(current_setting('request.jwt.claims', true), '')::jsonb
    $$;
    create function auth.uid() returns uuid language sql stable as $$
      select (auth.jwt()->>'sub')::uuid
    $$;
    grant usage on schema auth to anon, authenticated;`);
  for (const name of ['portal_schema', 'flower_reviews', 'contest_reading_list_reviews',
                      'flower_comment_visibility', 'hide_fallen_flower_comments']) {
    await db.exec(await migration(name));
  }
  // Skip unrelated workbook functions but use the deployed MFA checks for reviews.
  const mfa = await migration('staff_two_factor_authentication');
  const end = mfa.indexOf('CREATE OR REPLACE FUNCTION private.can_stage_portal_pdf');
  const start = mfa.indexOf('CREATE OR REPLACE FUNCTION private.flower_reviews()');
  assert(end > 0 && start > end);
  await db.exec(mfa.slice(0, end) + mfa.slice(start));
  await db.exec(await migration('flower_synopses'));
  await db.exec('begin');
  await db.exec(`insert into auth.users(id) values ${[1,2,3,4,5,6,7].map(n => "('" + id(n) + "')").join(',')};
    insert into public.profiles(id,display_name,role,approved_at) values
      ('${id(1)}','First mentor','mentor',now()),
      ('${id(2)}','Second mentor','mentor',now()),
      ('${id(3)}','Pending','mentor_pending',null),
      ('${id(4)}','Unapproved','mentor',null),
      ('${id(7)}','Admin','admin',now());
    insert into public.profiles(id,display_name,role,school,class_level,section)
      values ('${id(5)}','Student','student','Don Bosco Bhagalpur',8,'A');`);
  const key = await val(`select flower_key from private.flower_catalogue where active
    except select flower_key from private.flower_review_events order by 1 limit 1`);
  const imported = await val("select flower_key from private.flower_review_events where review_origin='reading_list' limit 1");
  assert(key && imported);

  // Guest, pending, unapproved, student, no profile, admin and incomplete MFA.
  for (const n of [0, 3, 4, 5, 6, 7, 1]) {
    await as(n, n === 1 ? 'aal1' : 'aal2');
    assert.deepEqual(await visible(), []);
    await denied(staff);
    await denied(() => save(key, 'Not authorized', 0));
  }
  await as(1, null);
  await denied(staff);
  await denied(() => save(key, 'Missing MFA', 0));
  for (const n of [0, 1, 5]) {
    await as(n);
    await denied(() => db.query('select * from private.flower_synopsis_revisions'));
    assert.equal(await val(`select has_table_privilege(current_user, c.oid, 'SELECT,INSERT,UPDATE,DELETE')
      from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname='private' and c.relname='flower_synopsis_revisions'`), false);
  }
  await as(1);
  for (const text of [null, '', ' \n\t ', 'x'.repeat(4001)]) {
    await denied(() => save(key, text, 0), '22023');
  }
  for (const version of [null, -1]) await denied(() => save(key, 'Invalid', version), '22023');
  await denied(() => save('TOI-9999-0000000000000000', 'Unknown', 0), '22023');
  assert.deepEqual(await staff(), []);

  const pending = await snapshot(key);
  const first = { key, summary: 'How does rainfall affect crops?', version: 1 };
  assert.deepEqual(await save(key, '  ' + first.summary + '\n', 0), first);
  assert.deepEqual(await snapshot(key), pending, 'Editing a pending flower must not create a review.');
  await as(0);
  assert.deepEqual(await visible(), [first]);
  await as(1);
  await review(key, 'accepted', 0, 'Public note', true);
  await review(key, 'accepted', 1, 'Private note', false);
  await as(2);
  const accepted = await snapshot(key);
  assert.equal(accepted.comments.length, 1);
  await denied(() => save(key, 'Out of date', 0), 'PT409');
  const second = { key, summary: 'भारी बारिश\nRivers & <floods>', version: 2 };
  assert.deepEqual(await save(key, second.summary, 1), second);
  await denied(() => save(key, 'Stale again', 1), 'PT409');
  const reading = { key: imported, summary: 'अ'.repeat(4000), version: 1 };
  assert.deepEqual(await save(imported, reading.summary, 0), reading);
  assert.deepEqual(await snapshot(key), accepted, 'Comments, review credits and decisions must remain intact.');
  for (const n of [0, 5]) {
    await as(n);
    // Each row contains only the latest text, its key and version.
    assert.deepEqual((await visible()).sort((a,b) => a.version-b.version), [reading, second]);
  }
  await db.exec('reset role');
  assert.deepEqual((await db.query(`select version, summary, editor_id
    from private.flower_synopsis_revisions where flower_key=$1 order by version`, [key])).rows, [
    { version: 1, summary: first.summary, editor_id: id(1) },
    { version: 2, summary: second.summary, editor_id: id(2) }
  ]);

  await as(1);
  await review(key, 'rejected', 2, 'Kept private', false);
  const fallen = await snapshot(key);
  const third = { key, summary: 'Ready for a later review', version: 3 };
  assert.deepEqual(await save(key, third.summary, 2), third);
  assert.deepEqual(await snapshot(key), fallen);
  assert.deepEqual((await staff()).find(row => row.key === key), third);
  await as(0);
  assert.deepEqual(await visible(), [reading]);
  assert.deepEqual(await val('select public.flower_synopses(null)'), [reading]);
  await denied(staff);
  await as(2);
  await review(key, 'pending', 3, '', false);
  await as(0);
  assert.deepEqual((await visible()).find(row => row.key === key), third);

  await db.exec('reset role');
  await db.query('update public.profiles set approved_at=null where id=$1', [id(2)]);
  await as(2);
  await denied(staff);
  await denied(() => save(key, 'No longer approved', 3));
  await db.exec('reset role');
  await db.query('update private.flower_catalogue set active=false where flower_key=$1', [key]);
  await as(1);
  await denied(() => save(key, 'Inactive', 3), '22023');
  assert.deepEqual(await staff(), [reading]);
  await as(0);
  assert.deepEqual(await visible(), [reading]);
  await db.exec('rollback');
  console.log('PASS: synopsis permissions, MFA, revisions, visibility and independent reviews and comments.');
} finally {
  await db.close();
}
