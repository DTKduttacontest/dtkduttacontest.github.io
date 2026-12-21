// Disposable, in-memory PostgreSQL. No network, credentials or live database.
// Install @electric-sql/pglite@0.6.3 locally beside this script.
// Run node check-flower-db.mjs <base portal schema.sql> <flower migration.sql> <reading-list import.sql>
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
const db = new PGlite({extensions: {pgcrypto}});
if (process.argv.length !== 5) throw new Error('Pass the portal schema, flower migration and reading-list import.');
const schema = await readFile(process.argv[2],'utf8');
const migration = await readFile(process.argv[3],'utf8');
let key;
const id = n=>'00000000-0000-0000-0000-'+(''+n).padStart(12,'0');
const val = async (sql,params=[]) => Object.values((await db.query(sql,params)).rows[0])[0];
const sw = async n=>{
  await db.exec("reset role; select set_config('request.jwt.claim.sub', '"+(n?id(n):'')+"', false); set role "+(n?'authenticated':'anon')+';');
};
const save=(status='accepted', expected=0, comment='Example', k=key)=>val('select public.save_flower_review($1,$2,$3,$4)',[k,status,comment,expected]);
const log=()=>val('select public.flower_reviews()');
const show=()=>val('select public.flower_statuses()');
const denied = async (action,code='42501')=>{
 await db.exec('savepoint test_case');
 await assert.rejects(action,err=>err.code===code);
 await db.exec('rollback to savepoint test_case; release savepoint test_case');
};
try {
 await db.exec(`create role anon; create role authenticated; create role service_role;
 create schema auth;
 create table auth.users (id uuid primary key);
 create function auth.uid() returns uuid language sql stable as $$
   select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
 $$;
 grant usage on schema auth to anon,authenticated;`);
 await db.exec(schema);
 await db.exec(migration);
 await db.exec(migration);
 await db.exec('begin');
 key=await val('select min(flower_key) from private.flower_catalogue where active');
 assert(key,'Missing catalogue');
 await db.exec(`insert into auth.users(id) values ${[1,2,3,4,5,6,7].map(n=>"('"+id(n)+"')").join(',')};
 insert into public.profiles(id,display_name,role,approved_at) values
 ('${id(1)}','Mentor A','mentor',now()),
 ('${id(2)}','Mentor B','mentor',now()),
 ('${id(7)}','Portal Admin','admin',now()),
 ('${id(3)}','Unapproved','mentor_pending',null),
 ('${id(4)}','No approval timestamp','mentor',null);
 insert into public.profiles(id,display_name,role,school,class_level,section)
 values ('${id(5)}','A pupil','student','Don Bosco Bhagalpur',8,'A');`);
 for (const n of [0,3,4,5,6,7]) {
   await sw(n);
   assert.deepEqual(await show(),[]);
   await denied(()=>save());
   await denied(()=>log());
   await denied(()=>db.query('select * from private.flower_review_events'));
   await denied(()=>db.query('delete from private.flower_catalogue'));
   await denied(()=>db.query('select private.flower_reviews()'));
   await denied(()=>db.query('select private.save_flower_review($1,$2,$3,$4)',[key,'accepted','',0]));
   assert.equal(await val("select has_table_privilege(current_user, 'flower_access.public_decisions', 'UPDATE,INSERT,DELETE')"),false);
 }
 await sw(1);
 await denied(()=>db.query('select * from private.flower_review_events'));
 await denied(()=>db.query('delete from private.flower_review_events'));
 await denied(()=>save('unrecognised'),'22023');
 await denied(()=>save('accepted',0,'a'.repeat(2001)),'22023');
 await denied(()=>save('rejected',0,'note','TOI-999999-0000000000000001'),'22023');
 await denied(()=>save(null),'22023');
 await denied(()=>save('accepted',null),'22023');
 await denied(()=>save('accepted',-1),'22023');
 const one=await save('accepted',0,'  for mentors only  ');
 assert.deepEqual(one,{key,rev:1,at:one.at,status:'accepted',reviewer:'Mentor A',comment:'for mentors only'});
 assert(Date.parse(one.at));
 await sw(0);
 assert.deepEqual(await show(),[{key,status:'accepted',reviewer:'Mentor A',at:one.at,rev:1}]);
 await sw(2);
 await denied(()=>save('rejected',0),'PT409');
 const two=await save('rejected',1,'why');
 assert.equal(two.reviewer,'Mentor B');
 await sw(7);
 assert.deepEqual(await show(),[{key,status:'rejected',reviewer:null,at:null,rev:2}]);
 await denied(()=>log());
 await denied(()=>save('accepted',2));
 await sw(5);
 assert.deepEqual(await show(),[{key,status:'rejected',reviewer:null,at:null,rev:2}]);
 await denied(()=>log());
 await sw(1);
 const three=await save('pending',2,null);
 assert.deepEqual(await log(),[three,two,one]);
 assert.deepEqual(await show(),[]);
 assert.equal((await save('accepted',3,'a'.repeat(2000))).rev,4);
 await db.exec('reset role;');
 assert.equal(await val('select mentor_id from private.flower_review_events where revision=2'),id(2));
 await db.exec(`update public.profiles set role='mentor_pending',approved_at=null where id='${id(1)}';`);
 await sw(1);
 await denied(()=>save('accepted',4));
 await denied(()=>log());
 assert.equal((await show())[0].reviewer,null);
 await db.exec('reset role;');
 await db.exec(`insert into private.flower_catalogue(flower_key)
  select 'TOI-'||lpad(n::text,8,'0')||'-0000000000000000' from generate_series(2,1034) n;
 insert into private.flower_review_events(flower_key, revision, decision, mentor_id,mentor_name,mentor_comment)
 select flower_key,1,'accepted','${id(2)}','Mentor B','test' from private.flower_catalogue where flower_key like 'TOI-0000____-0000000000000000' and flower_key <> '${key}';`);
 await sw(2);
 assert.equal((await show()).length,1034);
 assert.equal((await log()).length,1037);
 await db.exec('rollback');
 const prior=await readFile(process.argv[4],'utf8');
 await db.exec(prior);
 await db.exec(prior);
 await db.exec('begin');
 assert.equal(await val('select count(*)::int from private.flower_catalogue'),1034);
 await db.exec(`insert into auth.users(id) values ('${id(1)}'), ('${id(3)}');
 insert into public.profiles(id,display_name,role,approved_at) values
 ('${id(1)}','Mentor A','mentor',now()), ('${id(3)}','Unapproved','mentor_pending',null);`);
 await sw(0);
 const initial=await show();
 assert.equal(initial.length,34);
 assert(initial.every(x=>x.origin==='reading_list'&&x.status==='accepted'&&!x.at&&!x.reviewer&&x.rev===1&&!('comment' in x)));
 key=initial[0].key;
 await denied(()=>log()); await denied(()=>save('rejected',1));
 await sw(3);await denied(()=>log());await denied(()=>save('rejected',1));
 await sw(1);assert.equal((await log()).length,34);await denied(()=>save('rejected',0),'PT409');
 await save('rejected',1,'private note');
 const updated=(await show()).find(x=>x.key===key);
 assert(updated.status==='rejected'&&!updated.reviewer&&!updated.at&&updated.origin==='mentor'&&!('comment' in updated));
 await save('pending',2);assert.equal((await show()).length,33);
 await save('accepted',3);assert.equal((await show()).find(x=>x.key===key).reviewer,'Mentor A');
 await db.exec('rollback');
 console.log('PASS: 34 historic reviews, no invented dates or individuals, mentor overrides and restores, import idempotent');
 console.log('PASS: existing migration + flower migration applied twice, mentor-only access, admin blocked, validation, revisions, pending, author, redaction, revocation, >1000 entries');
} catch(e) {console.error(e.message,e.code,e.detail,e.where);process.exitCode=1} finally {await db.close();}
