// In-memory PostgreSQL only. Install @electric-sql/pglite@0.6.3 beside this script.
// node check-flower-comments.mjs <portal.sql> <flower-reviews.sql> <reading-list.sql> <visibility.sql> <fallen.sql>
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';

assert.equal(process.argv.length, 7, 'Pass the five SQL files in migration order.');
const [portal, flowers, readingList, visibility, fallenPrivacy] = await Promise.all(
  process.argv.slice(2).map(path => readFile(path, 'utf8'))
);
const db = new PGlite({ extensions: { pgcrypto } });
const val = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
const id = n => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
async function as(n) {
  await db.exec(`reset role;
    select set_config('request.jwt.claim.sub', '${n ? id(n) : ''}', false);
    set role ${n ? 'authenticated' : 'anon'};`);
}
async function denied(call, code = '42501') {
  await db.exec('savepoint attempt');
  await assert.rejects(call, { code });
  await db.exec('rollback to attempt; release attempt');
}
const save = (key, decision, note, rev, visible) =>
  val('select public.save_flower_review_v2(p_key=>$1,p_status=>$2,p_comment=>$3,p_expected=>$4,p_public=>$5)',
    [key, decision, note, rev, visible]);
const edit = (key, rev, note, visible, version = 1) =>
  val('select public.edit_flower_comment(p_key=>$1,p_rev=>$2,p_comment=>$3,p_public=>$4,p_version=>$5)',
    [key, rev, note, visible, version]);
const legacy = key => val("select public.save_flower_review($1,'accepted','Legacy private note',0)", [key]);
const history = () => val('select public.flower_reviews()');
const statuses = () => val('select public.flower_statuses()');
const notes = key => val('select public.flower_comments(p_key=>$1)', [key]);
const project = ({ reviewer, comment, at, edited_at }) => ({ reviewer, comment, at, edited_at });
const onlyFor = async key => (await history()).filter(row => row.key === key);

try {
  await db.exec(`create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
    $$;
    grant usage on schema auth to anon,authenticated;`);
  for (const sql of [portal, flowers, readingList]) await db.exec(sql);
  // Two approved accounts share a name. Another account has no profile.
  await db.exec(`insert into auth.users(id) values ${[1,2,3,4,5,6,7].map(n => "('" + id(n) + "')").join(',')};
    insert into public.profiles(id,display_name,role,approved_at) values
    ('${id(1)}','Same Name','mentor',now()),
    ('${id(2)}','Same Name','mentor',now()),
    ('${id(3)}','Pending','mentor_pending',null),
    ('${id(4)}','Unapproved','mentor',null),
    ('${id(7)}','Admin','admin',now());
    insert into public.profiles(id,display_name,role,school,class_level,section)
    values ('${id(5)}','Pupil','student','Don Bosco Bhagalpur',8,'A');`);
  const [{ flower_key: key }, { flower_key: second }, { flower_key: third }, { flower_key: prior }] = (await db.query(
    'select flower_key from private.flower_catalogue where active except select flower_key from private.flower_review_events order by 1 limit 4'
  )).rows;
  const imported = (await statuses())[0].key;
  await as(1);
  const old = await legacy(key);
  await db.exec('reset role');
  await db.exec(visibility);
  // A previous client could publish a rejection. No part of it should be
  // visible to visitors after the upgrade, even after a later reopening.
  await as(2);
  const priorApproval = await save(prior, 'accepted', 'Earlier public comment', 0, true);
  await save(prior, 'rejected', 'Older public rejection note', 1, true);
  const before = await statuses();
  await db.exec('reset role');
  await db.exec(fallenPrivacy);
  await db.exec('begin');
  await as(0);
  assert.deepEqual(await statuses(), before);
  assert.deepEqual(await notes(prior), []);
  await as(1);
  assert.equal((await onlyFor(prior))[0].comment, 'Older public rejection note');
  assert.equal((await onlyFor(prior))[0].is_public, false);
  await save(prior, 'pending', '', 2, false);
  await as(0);
  assert.deepEqual(await notes(prior), [project(priorApproval)]);
  assert.deepEqual(await notes(key), []);
  assert.deepEqual(await notes(imported), []);
  for (const n of [0, 3, 4, 5, 6, 7]) {
    await as(n);
    await denied(history);
    await denied(() => edit(key, 1, 'Unauthorized edit', true));
    await denied(() => save(key, 'accepted', 'Unauthorized save', 1, true));
    await denied(() => legacy(second));
    assert.deepEqual(await notes(key), []);
  }
  for (const n of [0, 1, 5]) {
    await as(n);
    for (const table of ['flower_review_events', 'flower_comment_history']) {
      await denied(() => db.query('select * from private.' + table));
      assert.equal(await val(`select has_table_privilege(current_user, c.oid, 'SELECT,UPDATE,INSERT,DELETE')
        from pg_class c join pg_namespace n on n.oid=c.relnamespace
        where n.nspname='private' and c.relname=$1`, [table]), false);
    }
  }
  await as(1);
  const migrated = { ...old, origin: 'mentor', mine: true, is_public: false, version: 1, edited_at: null };
  assert.deepEqual(await onlyFor(key), [migrated]);
  const importedRows = (await history()).filter(row => row.origin === 'reading_list');
  assert.equal(importedRows.length, 34);
  assert(importedRows.every(row => !row.mine && !row.is_public));
  await denied(() => edit(imported, 1, 'Claimed credit', true));
  await legacy(second);
  assert.equal((await onlyFor(second))[0].is_public, false);
  assert.deepEqual(await notes(second), []);
  console.log('PASS: previous and legacy notes stay private, imported reviews protected, read and write permissions checked.');

  await as(2);
  assert.deepEqual(await onlyFor(key), [{ ...migrated, mine: false }]);
  await denied(() => edit(key, 1, 'Same name, different account', true));
  await denied(() => save(key, 'rejected', 'Outdated decision', 0, true), 'PT409');
  const fallen = await save(key, 'rejected', 'Look for another source.', 1, true);
  assert.deepEqual(fallen, { key, status: 'rejected', rev: 2, reviewer: 'Same Name', at: fallen.at,
    comment: 'Look for another source.', origin: 'mentor', mine: true, is_public: false, version: 1, edited_at: null });
  assert(Number.isFinite(Date.parse(fallen.at)));
  const afterDecision = await statuses();
  assert.deepEqual(afterDecision.find(row => row.key === key),
    { key, status: 'rejected', reviewer: null, at: null, rev: 2, origin: 'mentor' });
  for (const n of [0, 1, 5]) {
    await as(n);
    assert.deepEqual(await notes(key), []);
    assert.deepEqual(await notes(second), []);
    assert.deepEqual(await notes(imported), []);
  }
  await as(1);
  await denied(() => edit(key, 2, 'Attempt to hide another author', false));
  await denied(() => edit(key, 1, 'Test', true, null), '22023');
  await denied(() => edit(key, 1, 'Test', true, 0), '22023');
  await denied(() => edit(key, 1, 'x'.repeat(2001), true), '22023');
  const updated = await edit(key, 1, 'What did the interviews reveal?', true);
  assert.deepEqual(updated, { ...migrated, version: 2, edited_at: updated.edited_at,
    comment: 'What did the interviews reveal?', is_public: true });
  assert(Number.isFinite(Date.parse(updated.edited_at)));
  await denied(() => edit(key, 1, 'Stale', false), 'PT409');
  assert.deepEqual(await statuses(), afterDecision);
  assert.deepEqual(await onlyFor(key), [{ ...fallen, mine: false }, updated]);
  await as(0);
  assert.deepEqual(await notes(key), [], 'The latest rejection must suppress even an earlier shared comment.');
  await as(1);
  const hidden = await edit(key, 1, 'Discuss privately', false, 2);
  assert.equal(hidden.version, 3);
  assert.equal(hidden.is_public, false);
  assert.deepEqual(await onlyFor(key), [{ ...fallen, mine: false }, hidden]);
  await as(0);
  assert.deepEqual(await notes(key), []);
  assert.deepEqual(await statuses(), afterDecision);
  await db.exec('reset role');
  assert.deepEqual((await db.query(`select mentor_comment, comment_public from private.flower_comment_history
    where flower_key=$1 and revision=1 order by comment_version`, [key])).rows, [
    { mentor_comment: old.comment, comment_public: false },
    { mentor_comment: updated.comment, comment_public: true }
  ]);
  console.log('PASS: author-only edits, independent conflicts, unchanged decisions, hidden fallen notes, retraction and private edit history.');

  await as(1);
  const reopened = await save(key, 'pending', '  \t\n ', 2, true);
  assert.equal(reopened.is_public, false);
  assert.equal((await statuses()).some(row => row.key === key), false);
  assert.deepEqual(await notes(key), []);
  await as(2);
  const rejectedEdit = await edit(key, 2, 'Updated rejection note', true);
  assert.equal(rejectedEdit.is_public, false, 'A rejection note must stay private after editing.');
  assert.equal((await onlyFor(key))[1].comment, 'Updated rejection note');
  await as(0);
  assert.deepEqual(await notes(key), []);
  await as(1);
  assert.equal((await save(third, 'accepted', 'No affirmative consent', 0, null)).is_public, false);
  assert.deepEqual(await notes(third), []);
  const full = await edit(third, 1, 'अ'.repeat(2000), true);
  assert.deepEqual(await notes(third), [project(full)]);
  assert.equal((await edit(third, 1, '', true, full.version)).is_public, false);
  assert.deepEqual(await notes(third), []);
  await as(2);
  const active = await save(key, 'accepted', 'Share only this one', 3, true);
  await as(0);
  assert.deepEqual(await notes(key), [project(active)]);
  await db.exec(`reset role; update public.profiles set approved_at=null where id='${id(2)}';`);
  await as(2);
  await denied(() => edit(key, 2, 'No longer authorized', true));
  await denied(history);
  await as(0);
  assert.deepEqual(await notes(key), []);
  await as(1);
  await save(second, 'accepted', 'Public until archived', 1, true);
  assert.equal((await notes(second)).length, 1);
  await db.exec('reset role');
  await db.query('update private.flower_catalogue set active=false where flower_key=$1', [second]);
  await as(1);
  await denied(() => edit(second, 2, 'Archived change', true), '22023');
  await denied(() => save(second, 'accepted', 'Archived change', 2, true), '22023');
  await as(0);
  assert.deepEqual(await notes(second), []);
  await db.exec('rollback');
  console.log('PASS: blank comments, missing consent, length limits, approval withdrawal, inactive questions.');
} finally {
  await db.close();
}
