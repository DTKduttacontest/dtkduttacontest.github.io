// Offline contract tests. The in-memory adapter emulates the database's AFTER effects;
// PostgreSQL privileges, triggers and cron require separate integration testing.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {studioClient} from '../portal/workbook-client.js';
import {handle} from '../supabase/functions/workbook-studio/studio.js';
import {letter, worker} from '../supabase/functions/workbook-studio/mail.js';

const slots=JSON.parse(readFileSync(new URL('../supabase/functions/workbook-studio/slots.json',import.meta.url),'utf8'));
const origin='https://storage.example.invalid';
const now='2026-12-25T17:00:00.000Z';
const proposal={title:'Biology',i:0,weeks:2,target:3,topic:'Water in plants',idea:'Compare drawings of two leaves.'};
const ok=data=>({data,error:null});
const fail=code=>({error:{code,message:'internal database detail'},data:null});
const uuid=()=>crypto.randomUUID();

function reservationError(rows,slot,except){
  const others=rows.filter(p=>p.id!==except);
  if(others.some(p=>p.title===slot.title)){
    return {data:null,error:{code:'23505',message:'duplicate key value violates unique constraint "studio_one_subject"'}};
  }
  if(others.some(p=>p.starts<=slot.ends&&p.ends>=slot.starts))return fail('23P01');
}

// Stand in for the SQL transaction so the handler contract can be exercised offline.
// A conflict must leave the old reservation and any associated documents untouched.
function ownerAction(db,{book_id,actor_id,expected_turn,expected_rev,operation,details}){
  const t=db.tables,p=t.studio_projects.find(row=>row.id===book_id);
  if(!p)return fail('P0002');
  const admin=t.profiles.some(u=>u.id===actor_id&&u.role==='admin');
  if(p.owner!==actor_id&&!(operation==='delete'&&admin))return fail('42501');
  if(p.turn!==expected_turn||p.rev!==expected_rev)return fail('40001');
  let keep=p.turn;
  if(operation==='edit'){
    const {restart,...changes}=details;
    const issue=reservationError(t.studio_projects,changes,p.id);
    if(issue)return issue;
    if(restart)keep=0;
    if(changes.title!==p.title)t.studio_reviewers=t.studio_reviewers.filter(r=>r.project!==book_id);
    Object.assign(p,changes);
  }else if(operation==='rewind'){
    keep=details.keep;
    if(!Number.isInteger(keep)||keep<0||keep>=p.turn)return fail('40001');
    p.revision_note=details.reason;
  }else if(operation==='delete'){
    keep=0;
    t.studio_projects=t.studio_projects.filter(row=>row.id!==book_id);
  }else return fail('42501');
  if(keep<p.turn||operation==='delete'){
    for(const [key,n] of [['studio_documents','n'],['studio_feedback','draft']]){
      t[key]=t[key].filter(row=>{
        if(row.project!==book_id||row[n]<keep)return true;
        if(row.path)t.studio_cleanup.push({path:row.path});
        return false;
      });
    }
    t.studio_mail=t.studio_mail.filter(m=>m.project!==book_id||m.turn<=keep);
    t.studio_hidden=t.studio_hidden.filter(h=>h.project!==book_id);
    if(!keep)t.studio_reviewers=t.studio_reviewers.filter(r=>r.project!==book_id);
    Object.assign(p,{turn:keep,done:false,changed_at:now});
  }
  if(operation!=='delete')p.rev++;
  return ok({id:book_id});
}

// Minimal Supabase query builder. Authorization is intentionally NOT implemented
// here so a handler that forgets an ownership check will fail the tests.
class Query {
  constructor(db,name){Object.assign(this,{db,name,op:'read',filters:[],columns:'*'});}
  select(columns){this.columns=columns;return this;}
  insert(row){this.op='insert';this.row=row;return this;}
  update(row){this.op='update';this.row=row;return this;}
  upsert(row){this.op='upsert';this.row=row;return this;}
  delete(){this.op='delete';return this;}
  where(fn){this.filters.push(fn);return this;}
  eq(key,val){return this.where(row=>row[key]===val);}
  gt(key,val){return this.where(row=>row[key]>val);}
  lte(key,val){return this.where(row=>row[key]<=val);}
  in(key,set){return this.where(row=>set.includes(row[key]));}
  order(key,{ascending=true}={}){this.sort=(a,b)=>(a[key]<b[key]?-1:a[key]>b[key]?1:0)*(ascending?1:-1);return this;}
  limit(count){this.max=count;return this;}
  single(){return this.run('single');}
  maybeSingle(){return this.run('optional');}
  then(resolve,reject){return this.run().then(resolve,reject);}
  async run(mode){
    const {db,name,op,row}=this,t=db.tables,table=t[name];
    assert.ok(table,'Unexpected query '+name);
    let rows=table.filter(r=>this.filters.every(f=>f(r)));
    if(op==='delete')t[name]=table.filter(r=>!rows.includes(r));
    if(op==='update')rows.forEach(r=>Object.assign(r,row,name==='studio_reviewers'?{changed_at:now+'-'+uuid()}:{}));
    if(op==='upsert'){
      const keys={studio_hidden:['project','key'],studio_cleanup:['path'],studio_health:['singleton']}[name];
      const existing=table.find(r=>keys.every(k=>r[k]===row[k]));
      if(existing)Object.assign(existing,row);else table.push({...row});
      rows=[row];
    }
    if(op==='insert'){
      const item={...row,created_at:now};
      if(name==='studio_reviewers')Object.assign(item,{changed_at:now});
      if(name==='studio_feedback')Object.assign(item,{id:uuid()});
      if(name==='studio_projects'){
        const issue=reservationError(table,row);
        if(issue)return issue;
        Object.assign(item,{id:uuid(),changed_at:now,turn:0,rev:0,done:false});
      }
      if(name==='studio_mail')Object.assign(item,{id:uuid(),status:'queued',attempts:0,due_at:'2000-01-01T00:00:00Z'});
      if(name==='studio_documents'){
        if(db.docError)return fail(db.docError);
        const p=t.studio_projects.find(p=>p.id===item.project);
        p.turn++;p.changed_at=now;p.done=item.n>=7&&item.n%2===1&&!item.changes;
        for(const m of t.studio_mail)if(m.project===p.id&&m.status==='queued')m.status='cancelled';
        if(p.turn%2)await db.from('studio_mail').insert({project:p.id,turn:p.turn,kind:'Ready'});
      }
      table.push(item);rows=[item];
    }
    if(this.sort)rows.sort(this.sort);
    if(this.max)rows=rows.slice(0,this.max);
    const data=rows.map(r=>this.columns==='*'?{...r}:Object.fromEntries(this.columns.split(',').map(k=>[k,r[k]])));
    if(mode)return data.length===1?ok(data[0]):!data.length&&mode==='optional'?ok(null):fail('PGRST116');
    return ok(data);
  }
}

function setup(){
  const users=Object.fromEntries(['mentor','peer','admin','student','pending'].map(key=>[key,{
    id:uuid(),display_name:key+' User',role:['pending','peer'].includes(key)?'mentor':key,
    approved_at:key==='pending'?null:now
  }]));
  const tables={profiles:Object.values(users),studio_projects:[],studio_documents:[],studio_mail:[],studio_hidden:[],
    studio_reviewers:[],studio_feedback:[],studio_tickets:[],studio_cleanup:[],studio_health:[],studio_relay:[]};
  const blobs=new Map(),signatures=[],account={email:'mentor@example.invalid',email_confirmed_at:now};
  const db={tables,from:name=>new Query(db,name),async rpc(name,params){
    if(name==='studio_delete_upload'){
      const {book_id,actor_id,expected_turn,expected_rev,file_index,note_id}=params;
      const p=tables.studio_projects.find(p=>p.id===book_id);
      if(!p||p.turn!==expected_turn||p.rev!==expected_rev)return fail('40001');
      if(note_id){
        const note=tables.studio_feedback.find(n=>n.id===note_id&&n.project===p.id&&n.author===actor_id);
        if(!note?.path)return fail('P0002');
        if(note.body)Object.assign(note,{name:null,path:null});
        else tables.studio_feedback=tables.studio_feedback.filter(n=>n!==note);
        return ok({removed:true,reopened:false});
      }
      const d=tables.studio_documents.find(d=>d.project===p.id&&d.n===file_index&&d.actor===actor_id);
      if(!d?.path||d.text_content!=null)return fail('P0002');
      for(const note of tables.studio_feedback.filter(n=>n.project===p.id&&n.draft===file_index)){
        Object.assign(note,{withdrawn_draft:note.draft,draft:null});
      }
      const reopened=p.turn===file_index+1;
      if(reopened){
        tables.studio_documents=tables.studio_documents.filter(row=>row!==d);
        p.turn--;p.done=false;
      }else Object.assign(d,{path:null,withdrawn_at:now,name:'File withdrawn'});
      p.rev++;
      return ok({removed:true,reopened});
    }
    assert.equal(name,'studio_owner_action');
    return ownerAction(db,params);
  },auth:{
    getClaims:async key=>ok({claims:{sub:users[key].id,aal:'aal2'}}),
    getUser:async key=>users[key]?ok({user:{id:users[key].id}}):fail('invalid'),
    admin:{getUserById:async id=>{assert.equal(id,users.mentor.id);return ok({user:account});}}
  },storage:{from(bucket){
    assert.equal(bucket,'workbook-studio');
    return {
      async upload(path,bytes,opts){
        assert.equal(opts.upsert,false);
        assert.equal(opts.contentType,'application/octet-stream');
        assert.ok(!blobs.has(path));blobs.set(path,bytes);return ok({});
      },
      async createSignedUrl(path,ttl,opts){
        signatures.push({path,ttl,opts});
        if(!blobs.has(path))return fail('missing');
        return ok({signedUrl:origin+'/storage/v1/object/sign/'+bucket+'/'+path+'?token=test'});
      },
      async remove(paths){for(const path of paths)blobs.delete(path);return ok({});}
    };
  }}};
  const post=(key,body,headers={})=>handle(new Request(origin+'/workbook-studio',{
    method:'POST',headers:{...(key?{Authorization:'Bearer '+key}:{}),...headers},
    body:body instanceof FormData?body:JSON.stringify(body)
  }),db,slots);
  async function request(key,action,payload={},expected=200){
    const {file,...fields}=payload;
    let body={...fields,action};
    if(file){const form=new FormData();form.set('payload',JSON.stringify(body));form.set('file',file);body=form;}
    const result=await post(key,body),data=await result.json();
    assert.equal(result.status,expected,key+' '+action+' '+JSON.stringify(data).slice(0,230));
    assert.equal(result.headers.get('cache-control'),'no-store');
    if(expected!==200){assert.ok(data.error);assert.doesNotMatch(data.error,/internal database detail/);}
    return data;
  }
  function client(key){
    return studioClient({auth:{getSession:async()=>ok({session:{access_token:key,user:{id:users[key].id}}})},
      functions:{invoke:async(name,{body,headers})=>{
        assert.equal(name,'workbook-studio');
        const res=await post(null,body,headers);
        return res.ok?ok(await res.json()):{error:{context:res}};
      }}},users[key].id,origin);
  }
  async function start(){return (await request('mentor','propose',proposal)).id;}
  function ticket(probe=false,expires_at='2099-01-01T00:00:00Z'){
    const id=uuid();tables.studio_tickets.push({id,probe,expires_at});return id;
  }
  return {users,db,tables,blobs,signatures,post,request,client,start,ticket,account};
}

test('only authenticated admins and approved mentors can use the studio',async()=>{
  const {request,tables}=setup();
  for(const [actor,status] of [[null,401],['unknown',401],['student',403],['pending',403]]){
    for(const action of ['list','propose'])await request(actor,action,{...proposal,role:'admin',approved_at:now},status);
  }
  for(const who of ['mentor','admin']){
    const {busy,items,mailReady}=await request(who,'list');
    assert.deepEqual({busy,items},{busy:[],items:[]});
    assert.equal(mailReady,false,'no mail authorization is configured in this fixture');
  }
  assert.equal(tables.studio_projects.length,0);
});

test('server selects the authenticated owner and curriculum dates, and rejects overlapping reservations',async()=>{
  const {request,users,tables}=setup();
  const {id}=await request('mentor','propose',{...proposal,owner:users.peer.id,starts:'2020-01-01',ends:'2099-01-01',chapter:'Forged',done:true,turn:6});
  const row=tables.studio_projects[0];
  assert.equal(row.id,id);assert.equal(row.owner,users.mentor.id);
  assert.deepEqual([row.starts,row.ends,row.chapter],slots['Biology|0|2']);
  assert.equal(row.turn,0);assert.equal(row.done,false);
  const overlap=Object.keys(slots).find(k=>!k.startsWith('Biology|')&&slots[k][0]<=row.ends&&slots[k][1]>=row.starts);
  const [title,i,weeks]=overlap.split('|');
  await request('peer','propose',{...proposal,title,i:+i,weeks:+weeks},409);
  for(const bad of [{title:'None'},{i:-1},{i:'0'},{weeks:3},{target:0},{target:5},{target:'3'},
    {topic:' '},{idea:'\0'},{topic:'a'.repeat(161)},{idea:'a'.repeat(12001)}]){
    await request('mentor','propose',{...proposal,...bad},400);
  }
  assert.equal(tables.studio_projects.length,1);
});

test('the studio accepts Chemistry proposals and refuses retired subjects',async()=>{
  const {request,tables}=setup();
  for(const title of ['General Knowledge','Hindi Grammar']){
    await request('mentor','propose',{...proposal,title},400);
  }
  await request('mentor','propose',{...proposal,title:'Chemistry',topic:'Matter',idea:'Compare mass and volume.'});
  assert.equal(tables.studio_projects.length,1);
  const {starts,ends,chapter}=tables.studio_projects[0];
  assert.deepEqual([starts,ends,chapter],['2027-04-02','2027-04-15','Matter']);
});

test('a peer can discover the chapter without private proposal, document or message access',async()=>{
  const {request,start,users,signatures,tables}=setup(),id=await start();
  await request('admin','submit',{id,n:0,text:'Secret questionnaire'});
  await request('admin','message',{id,n:1,body:'Private information'});
  const peer=await request('peer','list',{owner:users.mentor.id,role:'admin'});
  assert.deepEqual(peer.items,[]);assert.equal(peer.busy.length,1);
  assert.equal(peer.busy[0].a,Date.parse(slots['Biology|0|2'][0])/86400000);
  for(const field of ['topic','idea','owner','name','path','messages','files'])assert.ok(!(field in peer.busy[0]));
  for(const action of ['download','submit','message','hide','edit','rewind','delete']){
    await request('peer',action,{id,index:0,n:1,text:'forged',role:'admin',owner:users.mentor.id},404);
  }
  for(const action of ['message','hide'])await request('mentor',action,{id,n:1,body:'no',key:'prompt-0',hidden:true},403);
  assert.equal(signatures.length,0);assert.equal(tables.studio_documents.length,1);
  const [mine]=(await request('mentor','list')).items;
  assert.equal(mine.files[0].text,'Secret questionnaire');assert.deepEqual(mine.messages,[]);
  assert.ok(!('path' in mine.files[0]));
  const [view]=(await request('admin','list')).items;
  assert.equal(view.owner,users.mentor.id);assert.equal(view.mentor,users.mentor.display_name);
  assert.ok(view.messages.some(m=>m.body.includes('Private information')));
});

test('authenticated frontend sends multipart uploads and requests a scoped, short-lived document download',async()=>{
  const {client,request,blobs,signatures,tables}=setup();
  const mentor=client('mentor'),admin=client('admin');
  const {id}=await mentor.request('propose',proposal);
  await admin.request('submit',{id,n:0,text:'',changes:false,file:new File(['document'],'Unit 1.pdf')});
  const {items}=await mentor.request('list');
  assert.equal(items[0].files[0].name,'Unit 1.pdf');assert.equal(items[0].files[0].label,'Questionnaire');
  assert.equal(items[0].files[0].text,'');
  for(const index of [-1,1,'0',0.5])await request('mentor','download',{id,index},400);
  for(const party of [mentor,admin]){
    const result=await party.request('download',{id,index:0,path:'unrelated'});
    assert.equal(result.name,'Unit 1.pdf');assert.equal(new URL(result.url).origin,origin);
  }
  const {path}=tables.studio_documents[0];assert.equal(await blobs.get(path).text(),'document');
  assert.deepEqual(signatures,Array(2).fill({path,ttl:90,opts:{download:true}}));
  await assert.rejects(client('peer').request('download',{id,index:0}),/not found/);
});

test('document input validation, wrong role, stale turn and conflict cleanup leave no orphan file',async()=>{
  const {start,request,db,blobs,tables}=setup(),id=await start();
  await request('mentor','submit',{id,n:0,text:'No',role:'admin'},403);
  await request('admin','submit',{id,n:1,text:'No'},409);
  for(const fields of [{text:' '},{text:'x'.repeat(200001)},{text:'abc',changes:true},
    {file:new File([],'empty.pdf')},{file:new File(['data'],'file.exe')},
    {file:new File(['data'],'file.txt'),text:'either'},{file:new File([new Uint8Array(15*1024*1024+1)],'huge.pdf')}]){
    await request('admin','submit',{id,n:0,...fields},400);
  }
  db.docError='23505';
  await request('admin','submit',{id,n:0,text:'Conflict'},409);
  assert.equal(blobs.size,0);assert.equal(tables.studio_documents.length,0);
  db.docError=null;
  await request('admin','submit',{id,n:0,text:'Questionnaire'});
  await request('admin','submit',{id,n:0,text:'late duplicate'},409);
  await request('admin','submit',{id,n:1,text:'cannot answer on behalf of mentor'},403);
  await request('mentor','submit',{id,n:1,text:'Corrections',changes:true},400);
  assert.equal(blobs.size,1);assert.equal(tables.studio_projects[0].turn,1);
});

test('questionnaire, three reviews, corrections and approval alternate actors and close once',async()=>{
  const {client,request,users,tables}=setup();
  const {id}=await client('mentor').request('propose',proposal);
  const labels=['Questionnaire','Completed questionnaire','Draft 1','Review 1','Draft 2','Review 2','Final draft','Requested corrections','Corrected final draft','Final approval'];
  for(const [n,label] of labels.entries()){
    const actor=n%2?'mentor':'admin';
    const text=n===9?'Approved':'Text for '+label;
    if(n===7||n===9){
      for(const bad of [{file:new File(['corrections'],'review.pdf')},{text:'Please fix this'},
        {text:'Please fix this',changes:false},{text:'Approved'},{text:'Approved',changes:'true'},{text:'Approved',changes:null}]){
        await request('mentor','submit',{id,n,...bad},400);
        assert.equal(tables.studio_projects[0].turn,n);
        assert.equal(tables.studio_projects[0].done,false);
      }
    }
    await client(actor).request('submit',{id,n,text,changes:n===7,actor:users.peer.id});
    const doc=tables.studio_documents[n];assert.equal(doc.actor,users[actor].id);assert.equal(doc.label,label);
    const row=(await client('mentor').request('list')).items[0];
    assert.deepEqual(row.files.map(f=>f.label),labels.slice(0,n+1));
    assert.equal(row.files[n].changes,n===7);
    if(n%2)await request('admin','message',{id,n,body:'Stale message'},409);
  }
  assert.equal(tables.studio_projects[0].done,true);
  await request('admin','submit',{id,n:10,text:'Reopen'},409);
  await request('mentor','submit',{id,n:9,text:'Approved'},409);
});

test('only a valid message or prompt can be hidden, without deleting the reservation or documents',async()=>{
  const {request,start,tables}=setup(),id=await start();
  await request('admin','submit',{id,n:0,text:'Questionnaire'});
  await request('admin','message',{id,n:1,body:'Please send your questionnaire.'});
  const mid=tables.studio_mail.at(-1).id;
  for(const key of ['prompt-1','prompt-2','random',uuid()])await request('admin','hide',{id,key,hidden:true},400);
  for(const key of ['prompt-0',mid])await request('admin','hide',{id,key,hidden:true});
  const [item]=(await request('admin','list')).items;
  assert.deepEqual(item.removed,['prompt-0',mid]);assert.ok(!item.messages.some(m=>m.key===mid));
  assert.equal(item.files.length,1);
  await request('admin','hide',{id,key:'prompt-0',hidden:false});
  assert.deepEqual((await request('admin','list')).items[0].removed,[mid]);
  await request('admin','delete',{id},409);
  await request('admin','delete',{id,n:0,rev:0},409);
  await request('admin','delete',{id,n:1,rev:0});assert.equal(tables.studio_projects.length,0);
});

test('review deadlines start at each delivery and only the questionnaire depends on the chosen weeks',()=>{
  for(const target of [1,2,3,4]){
    const p={...proposal,target,chapter:'Transport in Plants'};
    for(const [turn,days] of [[1,target*7],[3,7],[5,4],[7,2],[9,2],[11,2]]){
      const sent=new Date(Date.UTC(2027,0,turn*3,19,15));
      const due=new Date(sent.getTime()+days*86400000);
      const stamp=new Intl.DateTimeFormat('en-IN',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Kolkata'}).format(due);
      for(const kind of ['Ready','Reminder']){
        const msg=letter(p,{turn,kind},sent.toISOString(),'Mentor Account');
        assert.ok(msg.body.includes(stamp+' IST'),msg.body);
      }
    }
  }
});

test('email text distinguishes each current document and ties the target to the questionnaire handoff',()=>{
  const p={...proposal,chapter:'Transport in Plants'};
  for(const [turn,task] of [[1,'completed questionnaire'],[3,'first review'],[5,'second review'],[7,'final review'],[9,'final review']]){
    const msg=letter(p,{turn,kind:'Reminder'},now,'Mentor Account');
    for(const word of [task,'Friday at 5 pm EST',proposal.topic,p.chapter,'?workbook=studio'])assert.ok(msg.body.includes(word),word);
    const deadline=({1:'15 Jan 2027',3:'1 Jan 2027',5:'29 Dec 2026',7:'27 Dec 2026',9:'27 Dec 2026'})[turn];
    assert.ok(msg.body.includes(deadline),msg.body);
    assert.match(msg.body,/due by .* IST/);
  }
});

test('one-use worker ticket, verified recipient, stale handoff and unconfirmed account handling',async t=>{
  const {db,tables,start,request,ticket,account}=setup(),id=await start();
  const calls=[];
  const old=globalThis.Deno;
  globalThis.Deno={env:{get:name=>({RESEND_API_KEY:'mock',WORKBOOK_FROM_EMAIL:'studio@example.invalid'})[name]}};
  t.after(()=>{if(old===undefined)delete globalThis.Deno;else globalThis.Deno=old;});
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    calls.push({url,mail:JSON.parse(opts.body),headers:opts.headers});return new Response('{}',{status:200});
  });
  await request('admin','submit',{id,n:0,text:'Questionnaire'});
  await request('admin','message',{id,n:1,body:'Return the document.',to:'other@example.invalid'});
  assert.equal(await worker(db,ticket(false,'2000-01-01T00:00:00Z')),false);
  assert.equal(await worker(db,ticket(true)),true);assert.equal(calls.length,0);
  const key=ticket();assert.equal(await worker(db,key),true);assert.equal(await worker(db,key),false);
  assert.equal(calls.length,2);
  assert.equal((await request('admin','list')).mailReady,true);
  for(const call of calls){
    assert.deepEqual(call.mail.to,[account.email]);assert.ok(call.mail.text.includes(proposal.topic));
    assert.ok(call.headers['Idempotency-Key']);
  }
  assert.notEqual(calls[0].headers['Idempotency-Key'],calls[1].headers['Idempotency-Key']);
  assert.ok(tables.studio_mail.every(m=>m.status==='sent'));
  await request('admin','message',{id,n:1,body:'Now stale'});
  tables.studio_projects[0].turn=2;
  await worker(db,ticket());assert.equal(tables.studio_mail.at(-1).status,'cancelled');
  tables.studio_projects[0].turn=1;
  await request('admin','message',{id,n:1,body:'Unverified'});
  account.email_confirmed_at=null;
  await worker(db,ticket());assert.equal(tables.studio_mail.at(-1).status,'cancelled');
  assert.equal(calls.length,2);
});

test('a super mentor can submit their own proposal and sign off through the same client',async()=>{
  const {client,users,request,tables}=setup();
  const staff=client('admin');
  const {id}=await staff.request('propose',{...proposal,owner:users.mentor.id});
  assert.equal(tables.studio_projects[0].owner,users.admin.id);
  for(let n=0;n<8;n++){
    if(n===7)await request('mentor','submit',{id,n,text:'Approved',changes:false},404);
    await staff.request('submit',{id,n,text:n===7?'Approved':'Content '+n,changes:false});
  }
  const [entry]=(await staff.request('list')).items;
  assert.equal(entry.files.at(-1).label,'Final approval');assert.equal(tables.studio_projects[0].done,true);
  assert.equal(tables.studio_documents[7].actor,users.admin.id);
});

test('size, multi-part structure, missing project and stale list errors never upload files',async()=>{
  const {start,post,request,tables,blobs}=setup(),id=await start();
  assert.equal((await post('admin',{}, {'content-length':'1400000'})).status,413);
  const form=new FormData();form.set('payload','{');
  assert.equal((await post('admin',form)).status,400);
  await request('admin','download',{id:'not-an-id',index:0},400);
  await request('admin','download',{id:uuid(),index:0},404);
  await request('admin','message',{id,n:0,body:'No current handoff'},409);
  await request('mentor','propose',{...proposal,file:new File(['text'],'test.docx')},400);
  tables.studio_projects[0].turn=1;
  await request('mentor','list',{},409);
  assert.equal(blobs.size,0);
});

const relayURL='https://script.google.com/macros/s/FAKE_WORKBOOK_DEPLOYMENT/exec';
function setupRelay(t,acknowledge=true){
  const fixture=setup();
  fixture.tables.studio_relay.push({url:relayURL});
  const old=globalThis.Deno;
  globalThis.Deno={env:{get:()=>undefined}};
  t.after(()=>{if(old===undefined)delete globalThis.Deno;else globalThis.Deno=old;});
  // Never connect to the configured URL. Pass each callback to the in-process handler.
  const calls=[],probes=[],fault={};
  const deliver=token=>fixture.post(null,{},{'x-studio-delivery':token});
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    const data=JSON.parse(opts.body);
    if(data.probe===true){
      probes.push(data);
      if(fault.probe==="offline")throw Error("offline");
      if(fault.probe==="html")return new Response("<html>Sign in again</html>");
      return Response.json({ok:fault.probe!=="paused"});
    }
    const row=fixture.tables.studio_mail.find(m=>m.relay_token===data.ticket);
    const call={url,method:opts.method,data,inFlight:row?.status};
    calls.push(call);
    if(fault.before)throw Error("offline before callback");
    const callback=await deliver(data.ticket);
    call.response=await callback.json();
    call.status=callback.status;
    if(fault.after)throw Error("acknowledgement lost");
    return Response.json({ok:acknowledge&&callback.ok&&!!call.response.to});
  });
  return {...fixture,calls,deliver,probes,fault};
}

test('relay receives only a one-time delivery ticket and resolves the verified owner in the callback',async t=>{
  const {db,tables,start,request,ticket,account,calls,deliver}=setupRelay(t);
  const id=await start();
  await request('admin','submit',{id,n:0,text:'Questionnaire document, not email content'});
  await request('admin','message',{id,n:1,body:'Please send answers.',to:'forged@example.invalid'});
  const job=ticket();
  assert.equal(await worker(db,job),true);
  assert.equal(calls.length,2);
  assert.equal(new Set(calls.map(c=>c.data.ticket)).size,2);
  for(const call of calls){
    assert.equal(call.url,relayURL);assert.equal(call.method,'POST');
    assert.deepEqual(Object.keys(call.data),['ticket']);
    assert.match(call.data.ticket,/^[0-9a-f-]{36}$/i);
    assert.notEqual(call.data.ticket,job);
    assert.equal(call.inFlight,'sending');
    assert.equal(call.status,200);
    assert.deepEqual(Object.keys(call.response).sort(),['body','subject','to']);
    assert.equal(call.response.to,account.email);
    assert.match(call.response.subject,/Biology/);
    assert.ok(call.response.body.includes(proposal.topic));
    assert.doesNotMatch(call.response.body,/Questionnaire document, not email content/);
    const replay=await deliver(call.data.ticket);
    assert.ok(!replay.ok);
    assert.doesNotMatch(await replay.text(),/mentor@example|Water in plants/);
  }
  assert.ok(calls.some(c=>c.response.body.includes('Please send answers.')));
  assert.ok(tables.studio_mail.every(row=>row.status==='sent'&&!row.relay_token));
  assert.equal((await request('admin','list')).mailReady,true);
});

test('delivery callback rejects expired, cancelled, stale and no-longer-verified handoffs',async t=>{
  const {tables,start,request,account,users,deliver,calls}=setupRelay(t);
  const id=await start();
  await request('admin','submit',{id,n:0,text:'Questionnaire'});
  const message=tables.studio_mail[0],project=tables.studio_projects[0];
  const blocked=async token=>{
    const response=await deliver(token);
    assert.ok(!response.ok,'Expected delivery callback to decline stale work');
    assert.doesNotMatch(await response.text(),/mentor@example|Water in plants/);
  };
  const issue=()=>{
    Object.assign(message,{relay_token:uuid(),status:'sending',last_attempt:new Date().toISOString()});
    return message.relay_token;
  };
  await blocked(uuid());
  let key=issue();message.status='cancelled';await blocked(key);
  key=issue();message.last_attempt='2000-01-01T00:00:00Z';await blocked(key);
  key=issue();project.turn=2;await blocked(key);project.turn=1;
  key=issue();project.done=true;await blocked(key);project.done=false;
  key=issue();users.mentor.approved_at=null;await blocked(key);users.mentor.approved_at=now;
  key=issue();account.email_confirmed_at=null;await blocked(key);
  assert.equal(calls.length,0,'a callback must never initiate another outbound request');
});

test('a successful callback consumes its token before the worker marks the email sent',async t=>{
  const {tables,start,request,deliver}=setupRelay(t);
  const id=await start(),key=uuid();
  await request('admin','submit',{id,n:0,text:'Questionnaire'});
  const message=tables.studio_mail[0];
  Object.assign(message,{relay_token:key,status:'sending',last_attempt:new Date().toISOString()});
  const attempts=await Promise.all([deliver(key),deliver(key)]);
  assert.equal(attempts.filter(response=>response.ok).length,1);
  assert.equal(message.relay_token,null);
  assert.equal(message.status,'sending');
});

test('HTTP 200 with a negative delivery acknowledgement is not a successful send',async t=>{
  const {db,tables,start,request,ticket,calls}=setupRelay(t,false);
  const id=await start();
  await request('admin','submit',{id,n:0,text:'Questionnaire'});
  await worker(db,ticket());
  assert.equal(calls.length,1);
  assert.equal(calls[0].status,200);
  assert.equal(tables.studio_mail[0].status,'failed');
  assert.equal(tables.studio_health[0].provider,'mail_paused');
  assert.ok(!tables.studio_mail[0].sent_at);
});

test('peer requests, membership and feedback are independent of the official review',async()=>{
  const {users,request,start,signatures,tables,client}=setup(),id=await start();
  const view=async key=>(await request(key,'list')).reviews.find(r=>r.id===id);
  const inbox=async key=>(await request(key,'list')).items.find(r=>r.id===id);
  const decision=async(status,key='mentor',expected=200,revision)=>request(key,'reviewDecision',{
    id,reviewer:users.peer.id,status,revision:revision??(await view('peer')).revision
  },expected);
  const free=await view('peer');
  assert.equal(free.status,'none');assert.equal(free.chapter,slots['Biology|0|2'][2]);
  for(const k of ['topic','idea','mentor','owner','files','reviewers','feedback','sent'])assert.ok(!(k in free));
  for(const who of ['pending','student','mentor'])await request(who,'joinReview',{id},403);
  await request('peer','joinReview',{id,status:'approved',reviewer:users.student.id});
  const first=await view('peer');assert.equal(first.status,'pending');
  assert.equal((await inbox('mentor')).reviewers[0].name,users.peer.display_name);
  await request('peer','joinReview',{id},409);
  await decision('approved','admin',403);
  await decision('approved','peer',403);
  await decision('declined');
  await decision('approved','mentor',409,first.revision);
  await request('peer','joinReview',{id},409);
  await decision('approved');
  assert.equal((await view('peer')).draft,null);
  await request('admin','submit',{id,n:0,text:'private questions'});
  await request('mentor','submit',{id,n:1,text:'private answers'});
  await request('peer','peerFeedback',{id,draft:0,text:'wrong draft'},409);
  await request('admin','submit',{id,n:2,text:'First draft'});
  const active=await view('peer');assert.equal(active.draft,2);
  assert.equal(active.due,Date.parse(now)+7*86400000);assert.equal(active.topic,proposal.topic);assert.ok(!JSON.stringify(active).includes('private'));
  for(const index of [0,1,3])await request('peer','download',{id,index},404);
  await request('peer','download',{id,index:2});
  assert.equal(signatures.length,1);
  const progress=JSON.stringify([tables.studio_projects,tables.studio_documents,tables.studio_mail]);
  await request('peer','submit',{id,n:3,text:'spoof'},404);
  await request('peer','peerFeedback',{id,draft:2,text:'  '},400);
  await request('peer','peerFeedback',{id,draft:2,file:new File(['x'],'x.html')},400);
  await client('peer').request('peerFeedback',{id,draft:2,text:'p. 4',file:new File(['pdf'],'notes.pdf'),author:users.mentor.id});
  assert.equal(JSON.stringify([tables.studio_projects,tables.studio_documents,tables.studio_mail]),progress);
  const notes=(await inbox('mentor')).feedback;
  assert.deepEqual([notes[0].by,notes[0].body,notes[0].name],[users.peer.display_name,'p. 4','notes.pdf']);
  assert.ok(!('path' in notes[0]));assert.deepEqual((await inbox('admin')).feedback,notes);
  for(const who of ['peer','admin','mentor'])await request(who,'feedbackDownload',{id,note:notes[0].id});
  await decision('removed');
  await request('peer','download',{id,index:2},403);
  await request('peer','feedbackDownload',{id,note:notes[0].id},403);
  await request('peer','peerFeedback',{id,draft:2,text:'no longer permitted'},403);
  await decision('approved');
  await request('mentor','submit',{id,n:3,text:'Owner review'});
  await request('peer','download',{id,index:3},404);
  await request('admin','submit',{id,n:4,text:'Second draft'});
  await request('peer','download',{id,index:2},404);
  await request('peer','peerFeedback',{id,draft:2,text:'stale'},409);
  await request('peer','peerFeedback',{id,draft:4,text:'different draft'});
  await request('mentor','submit',{id,n:5,text:'Review 2'});
  await request('admin','submit',{id,n:6,text:'Final'});
  await request('peer','submit',{id,n:7,text:'Approved',changes:false},404);
  await request('mentor','submit',{id,n:7,text:'Approved',changes:false});
  assert.equal(await view('peer'),undefined);
  await request('peer','download',{id,index:6},404);
  await request('peer','peerFeedback',{id,draft:6,text:'closed'},403);
  await request('peer','joinReview',{id},409);
  assert.equal((await inbox('mentor')).feedback.length,2);
});

test('separate reviewers cannot read one another’s feedback or carry access to another workbook',async()=>{
  const {users,request,start,tables}=setup(),id=await start();
  users.second={...users.peer,id:uuid(),display_name:'Second reviewer'};
  tables.profiles.push(users.second);
  const other=(await request('admin','propose',{...proposal,title:'Physics',i:3})).id;
  for(const project of [id,other]){
    for(let n=0;n<3;n++)await request(project===other||n!==1?'admin':'mentor','submit',{id:project,n,text:'File '+n});
  }
  for(const key of ['peer','second']){
    await request(key,'joinReview',{id});
    const revision=(await request(key,'list')).reviews.find(r=>r.id===id).revision;
    await request('mentor','reviewDecision',{id,reviewer:users[key].id,revision,status:'approved'});
    await request(key,'peerFeedback',{id,draft:2,file:new File([key],key+'.pdf')});
  }
  const mine=(await request('peer','list')).reviews.find(r=>r.id===id);
  assert.deepEqual(mine.sent.map(f=>f.name),['peer.pdf']);
  await request('second','feedbackDownload',{id,note:mine.sent[0].id},404);
  await request('peer','download',{id:other,index:2},403);
  await request('peer','peerFeedback',{id:other,draft:2,text:'different project'},403);
  await request('peer','leaveReview',{id,revision:mine.revision});
  await request('peer','download',{id,index:2},403);
  await request('peer','joinReview',{id,revision:mine.revision},409);
  const again=(await request('peer','list')).reviews.find(r=>r.id===id);
  await request('peer','joinReview',{id,revision:again.revision});
  await request('peer','download',{id,index:2},403);
});

const historyIdea={...proposal,title:'History',i:11,weeks:1,topic:'Divide and rule',idea:'Compare two accounts of the partition of Bengal.'};

test('Biology after exams is selectable, but a second Biology workbook requires releasing the first',async()=>{
  const {request,tables}=setup();
  const biology={...proposal,i:2,topic:'Reproduction in Humans',idea:'Explain the sequence of events using a labelled drawing.'};
  const {id}=await request('mentor','propose',{...biology,weeks:1,starts:'2027-07-01',ends:'2027-07-07'});
  const p=tables.studio_projects[0];
  assert.deepEqual([p.starts,p.ends,p.chapter],['2027-07-12','2027-07-18','Reproduction in Humans']);
  const {busy}=await request('peer','list');
  assert.deepEqual([busy[0].title,busy[0].i,busy[0].weeks],['Biology',2,1]);
  for(const key of ['mentor','peer','admin']){
    const duplicate=await request(key,'propose',{...proposal,i:5},409);
    assert.match(duplicate.error,/subject|biology/i);
  }
  await request('mentor','edit',{...biology,id,n:0,rev:0,restart:false});
  assert.deepEqual([p.starts,p.ends],['2027-07-12','2027-07-25']);
  await request('mentor','delete',{id,n:0,rev:1});
  assert.deepEqual((await request('peer','list')).busy,[]);
  const replacement=await request('peer','propose',{...proposal,i:5});
  assert.notEqual(replacement.id,id);
});

test('owner can lengthen History and adjust the return target while keeping files and rejecting stale submissions',async()=>{
  const {request,tables,users}=setup();
  const {id}=await request('mentor','propose',historyIdea);
  await request('admin','submit',{id,n:0,text:'Read both accounts.'});
  const before=(await request('mentor','list')).items[0];
  assert.equal(before.rev,0);
  const edit={...historyIdea,id,n:1,rev:0,weeks:2,target:4,restart:false};
  await request('admin','edit',edit,403);
  await request('admin','rewind',{id,n:1,rev:0,keep:0,reason:'Wrong user'},403);
  for(const op of ['edit','delete','rewind']){
    await request('mentor',op,{...edit,rev:undefined,keep:0},409);
    await request('mentor',op,{...edit,n:undefined,keep:0},409);
  }
  await request('mentor','edit',{...edit,n:0},409);
  await request('mentor','edit',{...edit,owner:users.peer.id,starts:'2030-01-01',ends:'2031-01-01',chapter:'Wrong'});
  const p=tables.studio_projects[0];
  assert.deepEqual([p.starts,p.ends,p.chapter],slots['History|11|2']);
  assert.deepEqual([p.owner,p.rev,p.turn,p.target,p.weeks],[users.mentor.id,1,1,4,2]);
  const after=(await request('mentor','list')).items[0];
  assert.equal(after.rev,1);
  assert.deepEqual(after.files,before.files);
  await request('mentor','edit',edit,409);
  await request('mentor','delete',{id,n:1,rev:0},409);
  await request('mentor','rewind',{id,n:1,rev:0,keep:0},409);
  await request('mentor','submit',{id,n:1,rev:0,text:'Stale answer'},409);
  await request('mentor','submit',{id,n:1,text:'Missing revision'},409);
  await request('admin','hide',{id,key:'prompt-0',hidden:true,rev:0},409);
  await request('admin','hide',{id,key:'prompt-0',hidden:true,rev:1});
  await request('admin','message',{id,n:1,rev:0,body:'Obsolete'},409);
  await request('admin','message',{id,n:1,rev:1,body:'Please review.'});
  assert.equal(tables.studio_mail.at(-1).project_rev,1);
  await request('mentor','submit',{id,n:1,rev:1,text:'Current answer'});
  assert.equal(p.turn,2);
  assert.equal(p.rev,1);
});

test('failed rescheduling or moving to a reserved subject preserves the original proposal and files',async()=>{
  const {request,tables}=setup();
  const {id}=await request('mentor','propose',historyIdea);
  await request('admin','submit',{id,n:0,text:'History questions'});
  await request('peer','propose',{...proposal,title:'English Grammar',i:33,weeks:1});
  const snapshot=structuredClone(tables);
  const edit={...historyIdea,id,n:1,rev:0,restart:false};
  await request('mentor','edit',{...edit,weeks:2},409);
  await request('mentor','edit',{...edit,title:'English Grammar',i:0,restart:true},409);
  await request('mentor','edit',{...edit,weeks:3},400);
  await request('mentor','edit',{...edit,i:999,restart:true},400);
  assert.deepEqual(tables,snapshot);
});

test('owner can reject a questionnaire, restart the topic, then withdraw the reservation and reclaim the subject',async()=>{
  const {request,tables}=setup();
  const {id}=await request('mentor','propose',historyIdea);
  await request('admin','submit',{id,n:0,text:'Unsuitable questionnaire'});
  await request('mentor','rewind',{id,n:1,rev:0,keep:0,reason:'Ask about the original documents.'});
  const state=async()=>(await request('mentor','list')).items[0];
  const reset=await state();
  assert.deepEqual([reset.id,reset.rev,reset.topic,reset.files.length],[id,1,historyIdea.topic,0]);
  assert.equal((await request('admin','list')).items[0].revisionNote,'Ask about the original documents.');
  assert.equal(tables.studio_mail.filter(m=>m.status==='queued').length,0);
  assert.equal(tables.studio_cleanup.length,1);
  await request('admin','submit',{id,n:0,rev:0,text:'Stale questionnaire'},409);
  await request('admin','submit',{id,n:0,rev:1,text:'New questions'});
  await request('mentor','submit',{id,n:1,rev:1,text:'My answers'});
  await request('peer','joinReview',{id,rev:0},409);
  await request('peer','joinReview',{id,rev:1});
  await request('mentor','edit',{...historyIdea,id,n:2,rev:1,i:8,topic:'The uprising of 1857',idea:'Compare witness accounts.',restart:true});
  const fresh=await state();
  assert.deepEqual([fresh.rev,fresh.i,fresh.topic,fresh.files.length,fresh.reviewers.length],[2,8,'The uprising of 1857',0,0]);
  assert.deepEqual([tables.studio_projects[0].starts,tables.studio_projects[0].ends],slots['History|8|1'].slice(0,2));
  await request('admin','submit',{id,n:0,rev:2,text:'Evidence questions'});
  await request('mentor','delete',{id,n:1,rev:2});
  assert.deepEqual((await request('admin','list')).busy,[]);
  assert.equal(tables.studio_documents.length,0);
  assert.equal(tables.studio_mail.filter(m=>m.status==='queued').length,0);
  await request('mentor','propose',historyIdea);
});

test('approval does not silently reopen the subject, and the author can withdraw the final approval',async()=>{
  const {request,start,tables}=setup();
  const id=await start();
  for(let n=0;n<8;n++)await request(n%2?'mentor':'admin','submit',{id,n,rev:0,text:n===7?'Approved':'Text '+n,changes:false});
  assert.equal(tables.studio_projects[0].done,true);
  await request('peer','propose',{...proposal,i:5},409);
  await request('mentor','rewind',{id,n:8,rev:0,keep:7,reason:'One last correction.'});
  const p=tables.studio_projects[0];
  assert.deepEqual([p.rev,p.turn,p.done,tables.studio_documents.length],[1,7,false,7]);
  await request('mentor','submit',{id,n:7,rev:1,text:'Check the labels.',changes:true});
  assert.equal(p.done,false);
});

test('moving a proposal frees its former subject and dates, with ownership fixed by the portal',async()=>{
  const {start,request,users}=setup(),id=await start();
  await request('mentor','edit',{...historyIdea,id,n:0,rev:0,owner:users.peer.id,restart:true});
  const mine=(await request('mentor','list')).items[0];
  assert.deepEqual([mine.id,mine.owner,mine.title,mine.rev],[id,users.mentor.id,'History',1]);
  const peer=(await request('peer','list')).busy;
  assert.deepEqual(peer.map(p=>[p.title,p.i,p.weeks]),[['History',11,1]]);
  await request('peer','propose',proposal);
  await request('peer','propose',{...historyIdea,i:8},409);
});

test('same filename in two proposals, only the uploader can withdraw the selected Review 1',async()=>{
  const {request,start,tables,blobs,users}=setup();
  const a=await start(),b=(await request('mentor','propose',historyIdea)).id;
  for(const id of [a,b]){
    for(let n=0;n<4;n++)await request(n%2?'mentor':'admin','submit',{id,n,file:new File([id],'review.pdf')});
  }
  const select={id:a,index:3,n:4,rev:0};
  const before=structuredClone(tables);
  const items=(await request('mentor','list')).items;
  assert.deepEqual(items[0].files.map(d=>d.canDelete),[false,true,false,true]);
  await request('admin','deleteUpload',{...select,actor:users.mentor.id},403);
  await request('peer','deleteUpload',select,403);
  await request('mentor','deleteUpload',{...select,rev:1},409);
  await request('mentor','deleteUpload',{...select,index:0},403);
  await request('mentor','deleteUpload',{...select,n:3},409);
  assert.deepEqual(before,tables);
  const chosen=tables.studio_documents.find(x=>x.project===a&&x.n===3);
  const other=tables.studio_documents.find(x=>x.project===b&&x.n===3);
  const res=await request('mentor','deleteUpload',{...select,path:other.path});
  assert.equal(res.reopened,true);
  assert.equal(blobs.has(chosen.path),false);
  assert.ok(blobs.has(other.path));
  assert.equal(blobs.size,7);
  assert.deepEqual((await request('mentor','list')).items.find(x=>x.id===b),items.find(x=>x.id===b));
  await request('mentor','submit',{id:a,n:3,rev:1,file:new File(['new'],'correct.pdf')});
  await request('mentor','deleteUpload',select,409);
  assert.equal(blobs.size,8);
});
test('withdraw an earlier draft without losing subsequent reviews or leaving a download',async()=>{
  const {request,start,blobs}=setup(),id=await start();
  for(let n=0;n<4;n++)await request(n%2?'mentor':'admin','submit',{id,n,file:new File(['copy'],'q.pdf')});
  const result=await request('admin','deleteUpload',{id,n:4,rev:0,index:2});
  assert.equal(result.reopened,false);
  const docs=(await request('mentor','list')).items[0].files;
  assert.equal(docs.length,4);
  assert.equal(docs[2].removed,true);
  assert.ok(docs[3].canDelete);
  assert.equal(blobs.size,3);
  await request('mentor','download',{id,index:2},404);
  await request('mentor','download',{id,index:3});
});
test('a peer can remove their attachment after leaving, keeping text and other participants’ files',async()=>{
  const {request,start,users,tables}=setup(),id=await start();
  for(let n=0;n<3;n++)await request(n%2?'mentor':'admin','submit',{id,n,text:'Step '+n});
  await request('admin','deleteUpload',{id,n:3,rev:0,index:2},403);
  await request('peer','joinReview',{id});
  const review=async()=>(await request('peer','list')).reviews[0];
  await request('mentor','reviewDecision',{id,reviewer:users.peer.id,status:'approved',revision:(await review()).revision});
  await request('peer','peerFeedback',{id,draft:2,text:'Keep me',file:new File(['x'],'notes.pdf')});
  const [note]=(await request('peer','list')).myAttachments;
  assert.equal(note.hasBody,true);
  await request('mentor','deleteUpload',{id,note:note.id},403);
  await request('admin','deleteUpload',{id,note:note.id},403);
  await request('peer','leaveReview',{id,revision:(await review()).revision});
  await request('peer','deleteUpload',{id,note:note.id});
  assert.equal(tables.studio_feedback[0].body,'Keep me');
  assert.equal(tables.studio_feedback[0].path,null);
  assert.equal((await request('peer','list')).myAttachments.length,0);
  assert.equal(tables.studio_documents.length,3);
});


test('approved peers can comment on the blank questionnaire until the designer responds', async()=>{
  const {request,start,users,tables}=setup(),id=await start();
  const view=async()=>(await request('peer','list')).reviews.find(r=>r.id===id);
  await request('peer','joinReview',{id});
  await request('admin','submit',{id,n:0,text:'Blank questions'});
  await request('peer','download',{id,index:0},403);
  await request('mentor','reviewDecision',{id,status:'approved',reviewer:users.peer.id,revision:(await view()).revision});
  const q=await view();
  assert.equal(q.draft,0);
  assert.equal(q.due,Date.parse(now)+proposal.target*7*86400000);
  await request('peer','download',{id,index:0});
  await request('peer','peerFeedback',{id,draft:0,text:'Please clarify the third question.'});
  assert.equal(tables.studio_projects[0].turn,1);
  await request('peer','submit',{id,n:1,text:'Spoofed answers'},404);
  await request('mentor','submit',{id,n:1,text:'Private answers'});
  assert.equal((await view()).draft,null);
  await request('peer','download',{id,index:1},404);
  await request('peer','download',{id,index:0},404);
  await request('peer','peerFeedback',{id,draft:0,text:'Closed'},409);
  assert.doesNotMatch(JSON.stringify(await view()),/Private answers/);
});

test('reviewer mail shares the actual deadline and never requests approval or private answers',()=>{
  const p={...proposal,chapter:'Plant life',id:uuid()};
  for(const [turn,document] of [[1,'questionnaire'],[3,'first draft'],[5,'second draft'],[7,'final draft'],[9,'corrected final draft']]){
    for(const kind of ['Ready','Reminder']){
      const peer=letter(p,{kind,turn,reviewer:uuid(),body:'Never forward this'},now,'Aditi Sharma');
      const lead=letter(p,{kind,turn},now,'Owner');
      assert.match(peer.body,/Hi Aditi,/);
      assert.ok(peer.subject.includes(document));
      assert.ok(peer.body.includes('?workbook=studio&review='+p.id));
      assert.match(peer.body,/Peer reviews/);
      assert.match(peer.body,/5 pm EST/);
      assert.doesNotMatch(peer.body,/Never forward this|submit your completed|Approve the workbook/);
      assert.ok(lead.body.includes(peer.body.match(/shared deadline is (.* IST)\./)[1]));
      assert.ok(!lead.body.includes('&review='));
    }
  }
});

async function setupPeerRelay(t){
  const fixture=setupRelay(t);
  const {db,tables,request,start,users}=fixture;
  const id=await start();
  await request('peer','joinReview',{id});
  const {revision}=(await request('peer','list')).reviews[0];
  await request('mentor','reviewDecision',{id,reviewer:users.peer.id,status:'approved',revision});
  await request('admin','submit',{id,n:0,text:'Private attachment'});
  const original=db.auth.admin.getUserById, peer={email:'peer@example.invalid',email_confirmed_at:now};
  db.auth.admin.getUserById=async key=>key===users.peer.id?ok({user:peer}):original(key);
  // The actual view and trigger behavior are exercised in a rollback-only SQL test.
  tables.studio_peer_tasks=[{project:id,turn:1,delivered_at:now,reviewer:users.peer.id}];
  await db.from('studio_mail').insert({project:id,turn:1,kind:'Ready',reviewer:users.peer.id});
  return {...fixture,id,peer,row:tables.studio_mail.at(-1)};
}

test('peer delivery and owner delivery use separate single-use tickets and personal notes remain private',async t=>{
  const {db,ticket,calls,deliver,account,peer,request,id}=await setupPeerRelay(t);
  await request('admin','message',{id,n:1,body:'Note for lead only',reviewer:'injected'});
  await worker(db,ticket());
  assert.equal(calls.length,3);
  assert.equal(new Set(calls.map(c=>c.data.ticket)).size,3);
  assert.equal(calls.filter(c=>c.response.to===account.email).length,2);
  const msg=calls.find(c=>c.response.to===peer.email);
  assert.ok(msg.response.body.includes('&review='+id));
  assert.doesNotMatch(JSON.stringify(msg.response),/Note for lead only|Private attachment|mentor@example/);
  assert.ok(!(await deliver(msg.data.ticket)).ok);
  const inbox=(await request('admin','list')).items[0].messages;
  assert.equal(inbox.filter(m=>m.recipient==='peer User').length,1);
  assert.ok(!JSON.stringify(inbox).includes('@example.invalid'));
});

test('a peer callback rechecks the open task, verified recipient and queued notice kind',async t=>{
  const {row,tables,deliver,peer,users}=await setupPeerRelay(t);
  async function blocked(){
    Object.assign(row,{status:'sending',relay_token:uuid(),last_attempt:new Date().toISOString()});
    const res=await deliver(row.relay_token);
    assert.equal(res.ok,false);
    assert.doesNotMatch(await res.text(),/peer@example|Water in plants/);
  }
  const active=tables.studio_peer_tasks.pop();
  await blocked();
  tables.studio_peer_tasks.push({...active,delivered_at:'older version'});
  await blocked();
  tables.studio_peer_tasks[0]=active;
  row.kind='Personal';row.body='Private';await blocked();
  delete row.body;row.kind='Reminder';row.reviewer=users.mentor.id;await blocked();
  row.reviewer=users.peer.id;peer.email_confirmed_at=null;await blocked();
  peer.email_confirmed_at=now;users.peer.approved_at=null;await blocked();
  users.peer.approved_at=now;tables.studio_projects[0].done=true;await blocked();
});

test('staff must present their own verified session before studio reads and writes',async()=>{
  const {db,request,tables,users}=setup();
  for(const who of ['admin','mentor']){
    db.auth.getClaims=async()=>ok({claims:{sub:users[who].id,aal:'aal1'}});
    await request(who,'list',{});
    for(const claims of [{sub:users[who].id,aal:'invalid',user_metadata:{aal:'aal2'}},
      {sub:users[who].id},{sub:uuid(),aal:'aal2'},null]){
      db.auth.getClaims=async()=>claims?ok({claims}):fail('unavailable');
      await request(who,'list',{},403);
      await request(who,'propose',proposal,403);
    }
  }
  assert.equal(tables.studio_projects.length,0);
});

test('quota, authorization pages and offline preflight preserve queued owner and reviewer mail until recovery',async t=>{
  const {db,tables,ticket,calls,probes,fault,request}=await setupPeerRelay(t);
  for(const mode of ['paused','html','offline']){
    fault.probe=mode;
    await worker(db,ticket());
    assert.ok(tables.studio_mail.every(m=>m.status==='queued'&&!m.relay_token&&m.attempts===0));
    assert.equal(calls.length,0);
    assert.equal((await request('admin','list')).mailReady,false);
  }
  delete fault.probe;
  await worker(db,ticket());
  assert.deepEqual(probes,Array(4).fill({probe:true}));
  assert.equal(calls.length,2);
  assert.ok(tables.studio_mail.every(m=>m.status==='sent'&&m.attempts===1));
  assert.equal((await request('admin','list')).mailReady,true);
  await worker(db,ticket());
  assert.equal(calls.length,2);
});

test('eligibility is checked after an outage before resuming peer notices',async t=>{
  const {db,tables,ticket,calls,fault,row,account}=await setupPeerRelay(t);
  fault.probe='paused';
  await worker(db,ticket());
  tables.studio_peer_tasks=[];
  delete fault.probe;
  await worker(db,ticket());
  assert.equal(row.status,'cancelled');
  assert.equal(calls.length,1);
  assert.equal(calls[0].response.to,account.email);
});

test('an unused relay ticket is revoked before retry, with backoff and no other claims in that batch',async t=>{
  const {db,tables,ticket,calls,fault,deliver}=await setupPeerRelay(t);
  fault.before=true;
  const before=Date.now();
  await worker(db,ticket());
  const [first,next]=tables.studio_mail;
  assert.equal(first.status,'queued');
  assert.equal(first.attempts,1);
  assert.equal(first.relay_token,null);
  assert.ok(Date.parse(first.due_at)>=before+300000);
  assert.equal(next.attempts,0);
  assert.equal(calls.length,1);
  assert.equal((await deliver(calls[0].data.ticket)).ok,false);
  assert.equal(tables.studio_health[0].provider,'mail_paused');
  delete fault.before;
  await worker(db,ticket());
  assert.equal(next.status,'sent');
  assert.equal(first.attempts,1);
  first.due_at='2000-01-01T00:00:00Z';
  await Promise.all([worker(db,ticket()),worker(db,ticket())]);
  assert.equal(first.status,'sent');
  assert.equal(first.attempts,2);
  assert.equal(calls.length,3);
  assert.notEqual(calls[0].data.ticket,calls[2].data.ticket);
});

test('a lost acknowledgement after consumption never triggers a duplicate or drops the rest of a batch',async t=>{
  const {db,tables,ticket,calls,fault}=await setupPeerRelay(t);
  fault.after=true;
  await worker(db,ticket());
  const [first,next]=tables.studio_mail;
  assert.equal(first.status,'failed');
  assert.equal(first.relay_token,null);
  assert.equal(next.attempts,0);
  assert.equal(tables.studio_health[0].provider,'mail_paused');
  delete fault.after;
  await worker(db,ticket());
  assert.equal(first.status,'failed');
  assert.equal(first.attempts,1);
  assert.equal(next.status,'sent');
  assert.equal(calls.length,2);
  assert.notEqual(calls[0].response.to,calls[1].response.to);
});

test('even safe retries of unused tickets stop after five send attempts',async t=>{
  const {db,tables,ticket,start,request,calls,fault}=setupRelay(t);
  const id=await start();
  await request('admin','submit',{id,n:0,text:'Questionnaire'});
  const row=tables.studio_mail[0];
  fault.before=true;
  for(let i=0;i<6;i++){
    row.due_at='2000-01-01T00:00:00Z';
    const before=Date.now();
    await worker(db,ticket());
    if(i<4)assert.ok(Date.parse(row.due_at)>=before+300000*2**i);
  }
  assert.equal(row.status,'failed');
  assert.equal(row.relay_token,null);
  assert.equal(calls.length,5);
});

test('a diagnostic probe checks quota without claiming letters or processing file cleanup',async t=>{
  const {db,tables,ticket,calls,probes,fault,blobs}=await setupPeerRelay(t);
  tables.studio_cleanup.push({path:'keep-during-probe'});
  blobs.set('keep-during-probe',new Uint8Array([1]));
  for(const mode of ['paused','ok']){
    fault.probe=mode;
    await worker(db,ticket(true));
    assert.equal(tables.studio_health[0].provider,mode==='paused'?'mail_paused':'apps_script');
    assert.equal(calls.length,0);
    assert.ok(tables.studio_mail.every(m=>m.status==='queued'&&m.attempts===0));
    assert.equal(tables.studio_cleanup.length,1);
    assert.ok(blobs.has('keep-during-probe'));
  }
  assert.deepEqual(probes,[{probe:true},{probe:true}]);
});
