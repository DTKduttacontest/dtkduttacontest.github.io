'use strict';
const fs=require('node:fs'), assert=require('node:assert/strict');
const script='async function createFlowerBackend()'+fs.readFileSync(__dirname+'/../tree-of-inquiry/index.html','utf8').split('// The visitor path never reads')[1].split('// Review data stays separate')[0].split('async function createFlowerBackend()')[1]
 .replace('import("../portal/portal-config.js")','Promise.resolve(configModule)')
 .replace('import("https://esm.sh/@supabase/supabase-js@2.120.1")','Promise.resolve(library)');
const instantiate=new Function('location','document','window','fetch','configModule','library',script+'\nreturn createFlowerBackend()');
function simulate({query='?review=1',role='mentor',uid='A',approved=true,apiKey='sb_publishable_demo'}={}){
 const profile={id:uid,role,display_name:'A name',approved_at:approved?'2026-12-20':null};
 let session=uid?{user:{id:uid},access_token:'only-for-tests'}:null;
 const state={client:false,requests:[],callbacks:{},error:null,redirect:'',document:{documentElement:{hidden:false}}};
 const location={search:query,replace(v){state.redirect=v}, reload(){state.reloaded=true}};
 const window={addEventListener(e,f){state.callbacks[e]=f}};
 const config={PORTAL_CONFIG:{supabaseUrl:'https://project.invalid/',supabaseAnonKey:apiKey}};
 const library={createClient(...args){
  state.client=true;
  assert.deepEqual(args[2],{auth:{detectSessionInUrl:false}});
  return {
   auth:{getUser:async()=>({data:{user:session?.user}}),
     getSession:async()=>({data:{session}}),
     onAuthStateChange(f){state.authChange=f}},
   from(table){assert.equal(table,'profiles'); return {
    select(){return this},eq(col,id){assert.equal(col,'id');assert.equal(id,uid);return this},maybeSingle:async()=>({data:profile})
   }}
  };
 }};
 async function fetch(url,opts) {
  const args=JSON.parse(opts.body);
  state.requests.push({url,opts,args});
  if(state.error) return {ok:false,status:state.error.status,json:async()=>({code:state.error.code})};
  if(url.endsWith('/save_flower_review_v2')) return {ok:true,json:async()=>({key:args.p_key,status:args.p_status,rev:args.p_expected+1,reviewer:profile.display_name,mine:true,version:1,comment:args.p_comment,is_public:args.p_public})};
  if(url.endsWith('/edit_flower_comment'))return {ok:true,json:async()=>({key:args.p_key,rev:args.p_rev,reviewer:profile.display_name,mine:true,version:args.p_version+1,comment:args.p_comment,is_public:args.p_public})};
  return {ok:true,json:async()=>[]};
 }
 state.start=()=>instantiate(location,state.document,window,fetch,config,library);
 state.switchUser=()=>{session.user.id='B'};
 return state;
}
(async()=>{
 for(const key of ['eyJ.demo','sb_publishable_demo']){
  const visitor=simulate({query:'',apiKey:key});
  const api=await visitor.start();
  assert.equal(api.staff,false);
  assert.equal(api.name,'');
  assert.equal(visitor.client,false);
  assert.deepEqual(await api.read(),[]);
  assert.equal(visitor.requests[0].opts.headers.Authorization,key==='eyJ.demo'?'Bearer eyJ.demo':undefined);
  assert.equal(visitor.requests[0].url,'https://project.invalid/rest/v1/rpc/flower_statuses');
  await assert.rejects(api.save(),{code:'42501'});
  assert.equal(visitor.requests.length,1);
  assert.deepEqual(await api.comments('flower-key'),[]);
  assert.deepEqual(visitor.requests[1].args,{p_key:'flower-key'});
  assert(visitor.requests[1].url.endsWith('/flower_comments'));
  assert.equal(visitor.client,false);
  assert.equal(api.edit,undefined);
 }
 console.log('Visitor reads use public projection only, never load Auth, never send a save.');
 for(const options of [{uid:null},{role:'admin'},{role:'student'},{role:'mentor_pending'},{role:'mentor',approved:false}]){
  const guest=simulate(options);
  await assert.rejects(guest.start(),{code:'42501'});
  assert.equal(guest.requests.length,0);
 }
 console.log('Private reviews rejected for anonymous, admin, student, pending, and unapproved profiles.');
 {
  const desk=simulate({role:'mentor'});
  const api=await desk.start();
  assert(api.staff);
  assert.equal(api.name,'A name');
  await api.read();
  assert.equal(desk.requests[0].url,'https://project.invalid/rest/v1/rpc/flower_reviews');
  const event=await api.save('TOI-0001-0123456789abcdef','accepted','Ready',0);
  assert.equal(event.rev,1);
  assert.equal(desk.requests[1].opts.headers.Authorization,'Bearer only-for-tests');
  assert.deepEqual(desk.requests[1].args,{p_key:'TOI-0001-0123456789abcdef',p_status:'accepted',p_comment:'Ready',p_expected:0,p_public:false});
  const edited=await api.edit(event.key,1,'Now public',true,1);
  assert.deepEqual(desk.requests[2].args,{p_key:event.key,p_comment:'Now public',p_version:1,p_rev:1,p_public:true});
  assert.equal(edited.version,2);assert.equal(edited.is_public,true);
  desk.error={code:'PT409',status:409};
  await assert.rejects(api.save('TOI-0001-0123456789abcdef','accepted','Ready',0),{code:'PT409'});
  await assert.rejects(api.edit(event.key,1,'Lost update',true,1),{code:'PT409'});
  assert.equal(desk.redirect,'');
  desk.error={code:'42501',status:403};
  await assert.rejects(api.read(),{code:'42501'});
  assert.equal(desk.redirect,'../portal/');
  assert(desk.document.documentElement.hidden);
 }
 console.log('Approved mentor reads, server-assigned reviewer, guarded saves, revision conflicts and revocation verified.');
 for(const event of ['SIGNED_OUT','SIGNED_IN','PASSWORD_RECOVERY','STALE','BFCACHE']){
  const desk=simulate();
  const api=await desk.start();
  if (event==='BFCACHE'){
    desk.callbacks.pagehide({persisted:true});
    desk.callbacks.pageshow({persisted:true});
    assert(desk.reloaded);
  }else{
    if(event==='STALE')desk.switchUser();
    else desk.authChange(event,{user:{id:event==='SIGNED_IN'?'B':'A'}});
    await assert.rejects(api.read(),{code:'42501'});
    assert.equal(desk.redirect,'../portal/');
    assert.equal(desk.requests.length,0);
  }
  assert(desk.document.documentElement.hidden);
 }
 console.log('Account changes, sign out, password reset, stale sessions, and back/forward restoration close the private workspace.');
})().catch(e=>{console.error(e);process.exitCode=1});
