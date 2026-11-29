// Offline contract and access-control checks. These execute the endpoint code
// with in-memory Supabase/auth/storage stand-ins; they do not test Postgres RLS.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { stripTypeScriptTypes } = require('node:module');
const root = path.join(__dirname, '../supabase/functions');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const strip = source => stripTypeScriptTypes(source, { mode: 'strip' });

let profile, rows, files, calls, rpcResult;
function reset() { profile = {id:'student-one',role:'student',class_level:8,consent_status:'pending'}; rows=[]; files=new Map(); calls=[]; rpcResult=null; }
function query(table) {
  let filters=[], updateData=null;
  return {
    select() { return this; },
    eq(key,value) { filters.push(row=>row[key]===value); return this; },
    neq(key,value) { filters.push(row=>row[key]!==value); return this; },
    order() { return this; }, limit() { return this; },
    update(value) { updateData=value; return this; },
    async insert(value) { calls.push({ op:'insert',table,value }); return {data:null,error:null}; },
    async maybeSingle() {
      const found=rows.find(row=>filters.every(f=>f(row)));
      if (found && updateData) Object.assign(found,updateData);
      return {data:found || null,error:null};
    },
    then(resolve,reject) {
      return Promise.resolve({data:rows.filter(row=>filters.every(f=>f(row))),error:null}).then(resolve,reject);
    },
  };
}
const admin = {
  from(table) { return query(table); },
  rpc(name,args) {
    calls.push({op:'rpc',name,args});
    return {single:async()=>{
      if (name === 'finish_parent_consent') {
        if (rpcResult?.forceFail) return {data:null,error:{message:'replaced'}};
        const row=rows.find(r=>r.id===args.target_request && r.student_id===args.target_student && r.status==='uploading');
        if (!row || rows.some(r=>r.student_id===args.target_student && r.status==='pending')) return {data:null,error:{message:'inactive'}};
        row.status='pending';
        return {data:row,error:null};
      }
      return {data:rpcResult,error:null};
    }};
  },
  storage: { from(bucket) { return {
    download:async(name)=>{ calls.push({op:'download',bucket,name}); return {data:files.get(name)||null,error:null}; },
    remove:async(names)=>{ calls.push({op:'remove',bucket,names}); names.forEach(name=>files.delete(name)); return {error:null}; },
  }; } },
};

function endpoint(name) {
  let handler;
  const source = read(`${name}/index.ts`).replace(/^import .*;\s*$/gm, '');
  const http = read('_shared/http.ts').replace(/export /g, '');
  const shared = read('_shared/portal.ts');
  const staff = shared.match(/export function requireStaff\([\s\S]*?\n\}/)[0].replace('export ', '');
  const filename = shared.match(/export function cleanFilename\([\s\S]*?\n\}/)[0].replace('export ', '');
  const context = vm.createContext({ Request, Response, Headers, Blob, TextDecoder, URL, crypto,
    Deno: {serve:fn=>handler=fn},
    requirePortalUser:async()=>({profile,admin}),
  });
  vm.runInContext(strip(http+'\n'+staff+'\n'+filename+'\n'+source),context);
  return handler;
}
const post = (body={}) => new Request('https://example.test', {method:'POST', headers:{'content-type':'application/json'},body:JSON.stringify(body)});
const get = id => new Request(`https://example.test?request_id=${id}`);
const call = async (fn,req) => {const response=await fn(req); let data; try {data=await response.clone().json();} catch {} return {response,data};};

(async()=>{
  const review=endpoint('review-student-consent'), view=endpoint('get-student-consent');
  const start=endpoint('start-consent-upload'), finish=endpoint('finish-consent-upload');
  const list=endpoint('list-student-consents');

  reset();
  let x=await call(review,post({request_id:'r1',decision:'approved'}));
  assert.notEqual(x.response.status,200,'student cannot approve');
  assert.equal(calls.length,0,'unauthorized approval makes no database call');
  x=await call(list,post()); assert.notEqual(x.response.status,200,'student cannot list other forms');
  profile.role='mentor_pending'; x=await call(review,post({request_id:'r1',decision:'approved'})); assert.notEqual(x.response.status,200);
  profile.role='mentor';
  x=await call(review,post({request_id:'r1',decision:'changes_requested',note:' '})); assert.equal(x.response.status,400);
  x=await call(review,post({request_id:'r1',decision:'invalid'})); assert.equal(x.response.status,400);
  x=await call(review,post({request_id:'r1',decision:'approved',note:'x'.repeat(1001)})); assert.equal(x.response.status,400);
  assert.equal(calls.length,0,'invalid review makes no mutation');
  rpcResult={status:'approved'};
  x=await call(review,post({request_id:'r1',decision:'approved',note:'checked'})); assert.equal(x.response.status,200);
  assert.equal(calls[0].args.reviewer,profile.id); assert.equal(calls[0].args.target_request,'r1');

  reset();
  rows=[{id:'r1',student_id:'student-two',storage_path:'other.pdf',status:'pending'}];
  files.set('other.pdf',new Blob(['%PDF-contents'],{type:'application/pdf'}));
  x=await call(view,get('r1')); assert.equal(x.response.status,403,'student cannot view another student form');
  assert.equal(calls.filter(c=>c.op==='download').length,0,'denial precedes storage read');
  profile.role='mentor_pending'; x=await call(view,get('r1')); assert.equal(x.response.status,403);
  profile.role='mentor'; x=await call(view,get('r1')); assert.equal(x.response.status,200);
  assert.equal(x.response.headers.get('content-type'),'application/pdf'); assert.equal(x.response.headers.get('cache-control'),'private, no-store');
  profile.role='student'; profile.id='student-two'; x=await call(view,get('r1')); assert.equal(x.response.status,200,'owner can view own form');
  rows[0].status='uploading'; x=await call(view,get('r1')); assert.equal(x.response.status,404,'unfinished file is not viewable');

  reset();
  for (const [size,mime] of [[0,'application/pdf'],[10485761,'application/pdf'],[10,'image/png'],[1.5,'application/pdf']]) {
    x=await call(start,post({byte_size:size,mime_type:mime,original_filename:'test.pdf'})); assert.equal(x.response.status,400);
  }
  assert.equal(calls.length,0,'invalid uploads do not allocate records');
  profile.consent_status='approved'; x=await call(start,post({byte_size:10,mime_type:'application/pdf'})); assert.equal(x.response.status,403);
  profile.consent_status='legacy'; x=await call(start,post({byte_size:10,mime_type:'application/pdf'})); assert.equal(x.response.status,403);
  profile.consent_status='pending'; profile.class_level=9;
  x=await call(start,post({byte_size:10,mime_type:'application/pdf'})); assert.equal(x.response.status,403,'Class 9 cannot submit the Class 8 form');
  x=await call(finish,post({request_id:'r1'})); assert.equal(x.response.status,403,'Class 9 cannot finish a Class 8 form');
  profile.class_level=8;
  profile.consent_status='pending'; rpcResult={id:'r1',storage_path:'student-one/r1.pdf'};
  x=await call(start,post({byte_size:10,mime_type:'application/pdf',original_filename:'test.pdf'})); assert.equal(x.response.status,200);
  assert.equal(x.data.storage_path,'student-one/r1.pdf');

  reset();
  rows=[{id:'r1',student_id:'student-two',status:'uploading',storage_path:'file.pdf',byte_size:9}];
  files.set('file.pdf',new Blob(['%PDF-data']));
  x=await call(finish,post({request_id:'r1'})); assert.equal(x.response.status,404,'student cannot finish another student upload');
  assert.equal(calls.filter(c=>c.op==='download').length,0);
  rows[0].student_id='student-one'; files.set('file.pdf',new Blob(['NOT-A-PDF']));
  x=await call(finish,post({request_id:'r1'})); assert.equal(x.response.status,400); assert.equal(rows[0].status,'uploading');
  assert.ok(calls.some(c=>c.op==='remove'),'bad PDF is removed');
  files.set('file.pdf',new Blob(['%PDF-short-but-wrong-size']));
  x=await call(finish,post({request_id:'r1'})); assert.equal(x.response.status,400,'size mismatch rejected');
  files.set('file.pdf',new Blob(['%PDF-data']));
  rpcResult={forceFail:true};
  x=await call(finish,post({request_id:'r1'})); assert.equal(x.response.status,409,'a replaced upload cannot be finalized');
  assert.equal(rows[0].status,'uploading');
  rpcResult=null;
  x=await call(finish,post({request_id:'r1'})); assert.equal(x.response.status,200); assert.equal(rows[0].status,'pending');
  const finishRpc=calls.findLast(c=>c.op==='rpc' && c.name==='finish_parent_consent');
  assert.equal(finishRpc.args.target_student,profile.id);
  assert.equal(finishRpc.args.target_request,'r1');

  // Inspect the migration as well as the handler contract: these are static
  // checks, not a replacement for concurrency tests on real PostgreSQL.
  const migration=fs.readFileSync(path.join(__dirname,'../supabase/migrations/202611290001_parent_consent.sql'),'utf8');
  function checkFunctionQuotes(sql) {
    const functionHeaders=[...sql.matchAll(/create or replace function\s+([a-z_][a-z0-9_.]*)\s*\(/gi)];
    assert.ok(functionHeaders.length>0,'migration has function definitions to inspect');
    for (let i=0; i<functionHeaders.length; i++) {
      const header=functionHeaders[i];
      const end=i+1<functionHeaders.length ? functionHeaders[i+1].index : sql.length;
      const definition=sql.slice(header.index,end);
      const open=definition.match(/\bas\s+(\$[a-z0-9_]*\$)/i);
      assert.ok(open, `${header[1]} must open a valid dollar-quoted body`);
      const closeAt=definition.indexOf(open[1]+';',open.index+open[0].length);
      assert.notEqual(closeAt,-1, `${header[1]} must close its dollar-quoted body with the same tag`);
    }
  }
  checkFunctionQuotes(migration);
  assert.throws(()=>checkFunctionQuotes(migration.replace(/as \$\$/i,'as $')),/must open/);
  assert.throws(()=>checkFunctionQuotes(migration.replace(/\$\$;/,'$;')),/must close/);
  assert.match(migration,/create unique index one_active_parent_consent_per_student[\s\S]*?where status in \('uploading', 'pending'\)/);
  const finalize=migration.match(/create or replace function public\.finish_parent_consent[\s\S]*?\$\$;/)?.[0] || '';
  assert.match(finalize,/pg_advisory_xact_lock/);
  assert.match(finalize,/status = 'uploading'/);
  assert.match(migration,/revoke all on function public\.finish_parent_consent\(uuid, uuid\) from public, anon, authenticated/);

  const shared=read('_shared/portal.ts');
  const accessFn=shared.match(/export function studentHasPortalAccess\([\s\S]*?\n\}/)[0].replace('export ', '');
  const access=vm.runInNewContext(strip(accessFn+'\nstudentHasPortalAccess'));
  assert.equal(access({role:'student',class_level:8,consent_status:'pending'}),false,'new Class 8 student remains gated');
  assert.equal(access({role:'student',class_level:8,consent_status:'approved'}),true,'approved Class 8 student has access');
  assert.equal(access({role:'student',class_level:8,consent_status:'legacy'}),true,'existing Class 8 student retains access');
  assert.equal(access({role:'student',class_level:9,consent_status:'pending'}),true,'Class 9 keeps access without any consent approval');
  assert.equal(access({role:'student',class_level:null,consent_status:'pending'}),false,'unknown class fails closed');
  assert.equal(access({role:'mentor_pending',class_level:9,consent_status:'pending'}),false,'Class 9 does not grant staff access');
  console.log('Consent backend offline checks passed.');
})().catch(error=>{ console.error(error); process.exitCode=1; });
