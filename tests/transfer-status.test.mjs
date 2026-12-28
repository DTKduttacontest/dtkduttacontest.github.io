import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {serviceReport, waitingFor, finishRequest, waitForTransfer, showServices} from "../portal/transfer-status.js";
const now = Date.parse("2026-12-27T16:00:00Z");
const ready = {checked:new Date(now).toISOString(),drive:"ready",approvals:"reachable",studio:"apps_script",mailChecked:new Date(now).toISOString()};
const ago = hours => new Date(now - hours * 3600000).toISOString();
const complete = {last_complete:ago(24), last_check:ago(1), status:"complete", total:7, verified:7, bytes:92000};
const backupReport = changes => serviceReport({...ready, backup:{...complete,...changes}}, now);

test("daily backup freshness uses the last complete run independently of Google health",()=>{
  assert.equal(serviceReport(ready,now).backup,null);
  assert.deepEqual(backupReport({last_complete:ago(36)}).issues,[]);
  assert.equal(backupReport({total:0,verified:0}).backup.files,"0 of 0");
  assert.equal(backupReport({total:null,verified:null}).backup.files,"Count unavailable");
  const stale=backupReport({last_complete:ago(37),last_check:ago(0)});
  assert.match(stale.issues.join(" "),/36 hours/);
  assert.deepEqual(stale.googleIssues,[]);
  for(const last_complete of [null,"unknown",ago(-4)]){
    assert.match(backupReport({last_complete}).issues.join(" "),/No fully verified/);
  }
});

test("unfinished, failed, capacity-limited and interrupted backups remain visible despite a recent good copy",()=>{
  for(const [status,pattern] of [["partial",/incomplete/],["capacity",/space/],["failed",/failed/],["unknown",/could not be confirmed/]]){
    const report=backupReport({status});
    assert.match(report.issues.join(" "),pattern);
    assert.equal(report.backup.complete,ago(24));
  }
  assert.match(backupReport({verified:6}).issues.join(" "),/counts disagree/);
  assert.deepEqual(backupReport({status:"running",verified:1}).issues,[]);
  for(const last_check of [ago(3),null,"invalid"]){
    assert.match(backupReport({status:"running",last_check}).issues.join(" "),/stopped reporting/);
  }
  assert.match(backupReport({status:"running",last_complete:null}).issues.join(" "),/No fully verified/);
});

test("backup and temporary upload space trigger one advance warning below 180 MiB",()=>{
  const limit=180*1024*1024;
  const report=(free_bytes,staging_free_bytes)=>backupReport({free_bytes,staging_free_bytes});
  assert.deepEqual(report(limit,limit).issues,[]);
  const low=report(limit-1,limit);
  assert.equal(low.backup.status,"Complete");
  assert.equal(low.backup.space,"179 MiB");
  assert.deepEqual(low.googleIssues,[]);
  assert.match(low.issues[0],/180 MiB.*encrypted backups.*before the next deadline/);
  assert.match(report(limit,0).issues[0],/180 MiB.*temporary uploads/);
  const both=report(0,1);
  assert.equal(both.issues.length,1);
  assert.match(both.issues[0],/Encrypted backups and temporary uploads/);
  assert.equal(both.backup.space,"0 MiB");
  assert.equal(report(1,limit).backup.space,"Under 1 MiB");
  for(const invalid of [undefined,null,-1,"private-path",0.5,Infinity]){
    const result=report(invalid,invalid);
    assert.deepEqual(result.issues,[]);
    assert.equal(result.backup.space,null);
  }
});

test("the administration panel separates recovery results, hides private metadata and clears recovered warnings",t=>{
  t.mock.method(Date,"now",()=>now);
  const button={},details={open:false};
  const panel={isConnected:true,closest:()=>details,focus(){this.focused=true;}};
  const warning={isConnected:true,hidden:true,querySelector:()=>button};
  const render=health=>showServices(panel,warning,health,String,value=>value);
  render({...ready,backup:{...complete,status:"partial",verified:4,path:"secret-file",id:"private-id"}});
  assert.match(panel.innerHTML,/Google services[\s\S]*Encrypted backups[\s\S]*4 of 7/);
  assert.ok(panel.innerHTML.includes(ago(24)));
  assert.doesNotMatch(panel.innerHTML,/secret-file|private-id/);
  assert.equal(warning.hidden,false);
  assert.match(warning.innerHTML,/Portal services need attention/);
  button.onclick();
  assert.equal(details.open,true);
  assert.equal(panel.focused,true);
  render({...ready,backup:{...complete,status:"private-id",verified:"secret-file",last_check:"private-location"}});
  assert.doesNotMatch(panel.innerHTML+warning.innerHTML,/secret-file|private-id|private-location/);
  render({...ready,backup:{...complete,free_bytes:311*1024*1024,staging_free_bytes:0}});
  assert.match(panel.innerHTML,/Encrypted backups[\s\S]*Backup space left<\/dt><dd>311 MiB/);
  assert.match(warning.innerHTML,/temporary uploads/);
  assert.equal(warning.hidden,false);
  render({...ready,backup:complete});
  assert.doesNotMatch(panel.innerHTML,/Backup space left|temporary uploads/);
  assert.equal(warning.hidden,true);
  assert.equal(warning.textContent,"");
  render(ready);
  assert.doesNotMatch(panel.innerHTML,/Encrypted backups/);
});
test("current service checks are quiet, missing, stale and interrupted checks are distinct",()=>{
  assert.deepEqual(serviceReport(ready,now).issues,[]);
  assert.match(serviceReport(ready,now+91*60000).issues.join(" "),/overdue/);
  const result=serviceReport({...ready,drive:"reauthorize",studio:"mail_paused",approvals:"unavailable",unconfirmed:2,late:1,staged:3},now);
  assert.equal(result.issues.length,6);
  assert.match(result.issues.join(" "),/Renew Google Drive authorization/);
  const panel={isConnected:true},warning={isConnected:true,hidden:true};
  showServices(panel,warning,null);
  assert.equal(warning.hidden,false);
});
test("only matching subjects and kinds can be retried and no client-supplied paths are forwarded",()=>{
  const a={id:"old",subject:"history",kind:"submission",path:"never",name:"private.pdf"};
  const b={id:"new",subject:"physics",kind:"workbook"};
  assert.deepEqual(waitingFor([a,b],true,"physics"),[]);
  assert.deepEqual(waitingFor([a,b],false,"physics"),[b]);
  assert.deepEqual(finishRequest(a),["finish-submission-upload",{submission_id:"old"}]);
  assert.deepEqual(finishRequest(b),["finish-workbook-upload",{workbook_version_id:"new"}]);
  assert.throws(()=>finishRequest({...b,kind:"other"}));
});
const app=readFileSync(new URL("../portal/app.js",import.meta.url),"utf8");
const flow=app.slice(app.indexOf("async function readTransfers("),app.indexOf("async function validatePdf("));
for (const student of [true,false]) test((student?"student":"mentor")+" can recover a staged PDF without re-uploading after Drive times out",async()=>{
  const kind=student?"submission":"workbook", field=student?"submission_id":"workbook_version_id";
  const profile={role:student?"student":"mentor",id:"owner"};
  const subject={slug:"history"};
  const state={profile,openSubject:subject}, calls=[];
  const file={name:"example.pdf",size:4000,type:"application/pdf"};
  const input={files:[file]}, submit={disabled:false}, message={},progress={classList:{add(){},remove(){}}};
  const retry={dataset:{transfer:"0"}};
  const form={isConnected:true,querySelector:s=>s.includes("progress")?progress:s.includes("button")?submit:
    s.includes("file-name")||s.includes("message")?message:input,reset(){input.files=[];}};
  const panel={isConnected:true,dataset:{},querySelectorAll:()=>[retry],querySelector:()=>message,scrollIntoView(){}};
  const back={disabled:false}, comment={disabled:false}, progressValues=[];
  const document={
    querySelector:s=>s==="#transfer-list"?panel:s.endsWith("-upload-form")?form:null,
    querySelectorAll:s=>[retry,...(s.includes("#back-dashboard")?[back]:[]),...(s.includes("#comment-form")?[comment]:[])]
  };
  const ctx={state,document,finishRequest,waitingFor,waitForTransfer,
    updateProgress:(target,value)=>{assert.equal(target,progress);progressValues.push(value);},
    subjectBySlug:()=>({label:"History"}),escapeHtml:String,formatDate:String,
    humanError:String,validatePdf:async()=>"",preparePortalUpload:async()=>({}),setFormBusy:(_,v)=>submit.disabled=v,setMessage:(el,m)=>el.textContent=m,
    putStagingPdf:async()=>{
      assert.ok(back.disabled && comment.disabled && submit.disabled);
      calls.push("TUS");
    },bell:{refresh(){}},loadDashboard:async()=>{form.isConnected=false;panel.isConnected=false;},
    invokeFunction:async(name,body)=>{
      calls.push(name);
      if(name.startsWith("start"))return {data:{[field]:"original-id",staging_path:"private-location"}};
      assert.deepEqual(body,{[field]:"original-id"});
      if(calls.length===3)return {error:Error("Google timeout")};
      return {data:student?{submitted:true}:{published:true}};
    }};
  const send=Function(...Object.keys(ctx),flow+"\nreturn submitPortalPdf;")(...Object.values(ctx));
  await send({preventDefault(){},currentTarget:form},subject,student);
  assert.match(panel.innerHTML,/Retry saving/);
  assert.deepEqual(progressValues,[0,85]);
  assert.equal(back.disabled,false);
  assert.equal(comment.disabled,false);
  assert.equal(input.files.length,0);
  assert.equal(submit.disabled,false);
  state.profile={id:"someone-else"};
  await retry.onclick();
  assert.equal(calls.length,3);
  state.profile=profile;
  await retry.onclick();
  assert.deepEqual(calls,[`start-${kind}-upload`,"TUS",`finish-${kind}-upload`,`finish-${kind}-upload`]);
  assert.equal(panel.isConnected,false);
});

test("staff can see submissions beyond the first 1000, student filtering applies on every page",async()=>{
  const src=app.slice(app.indexOf("async function dashboardSubmissions("),app.indexOf("async function retryStagingCleanup("));
  for (const role of ["mentor","student"]) {
    const profile={role,id:"me"}, state={profile}, filters=[];
    const rows=Array.from({length:1122},(_,i)=>({id:String(i)}));
    const supabase={from(table) {
      assert.equal(table,"submissions");
      return {
        select(){return this;},neq(c,v){assert.deepEqual([c,v],["status","uploading"]);return this;},
        eq(c,v){filters.push([c,v]);return this;},order(){return this;},
        async range(a,b){return {data:rows.slice(a,b+1)};}
      };
    }};
    const query=Function("supabase","state",src+"\nreturn dashboardSubmissions;")(supabase,state);
    assert.deepEqual((await query(profile)).data,rows);
    assert.deepEqual(filters,role==="student"?Array(3).fill(["student_id","me"]):[]);
  }
});

test("background cleanup selects only the signed-in uploader's completed PDFs",async()=>{
  const src=app.slice(app.indexOf("async function retryStagingCleanup("),app.indexOf("async function loadDashboard("));
  for (const student of [true,false]) {
    const profile={role:student?"student":"mentor",id:"me"};
    const row={id:"done",drive_file_id:"saved",staging_path:"stage",student_id:"me",uploaded_by:"me",is_current:true,submitted_at:"today",status:"submitted"};
    const rows=[row,{...row,id:"active",status:"uploading",is_current:false},
      {...row,id:"other",student_id:"other",uploaded_by:"other"},{...row,id:"removed",drive_file_id:null}];
    const state={profile,submissions:rows,myVersions:rows},calls=[];
    const cleanup=Function("state","hasPdf","finishRequest","invokeFunction",src+"\nreturn retryStagingCleanup;")(
      state,r=>!!r.drive_file_id,finishRequest,async (n,b)=>calls.push([n,b]));
    await cleanup(profile);
    assert.deepEqual(calls,[student?["finish-submission-upload",{submission_id:"done",cleanup_only:true}]:
      ["finish-workbook-upload",{workbook_version_id:"done",cleanup_only:true}]]);
  }
});

test("pending student copies and retention reviews are separate from Google health",t=>{
  t.mock.method(Date,"now",()=>now);
  const panel={isConnected:true},warning={isConnected:true,querySelector:()=>({})};
  const health={...ready,queued_submissions:83,retention_due:2};
  showServices(panel,warning,health,String,String);
  assert.match(panel.innerHTML,/Student submissions[\s\S]*Waiting to save<\/dt><dd>83<\/dd>[\s\S]*2 submissions at least three years old/);
  assert.match(warning.innerHTML,/No automatic deletion/);
  assert.deepEqual(serviceReport(health,now).googleIssues,[]);
  showServices(panel,warning,{...health,retention_due:0},String,String);
  assert.equal(warning.hidden,true);
  assert.match(panel.innerHTML,/Waiting to save/);
  showServices(panel,warning,{...ready,retention_due:"<unsafe>",queued_submissions:-1},String,String);
  assert.doesNotMatch(panel.innerHTML,/Waiting to save|automatic deletion|<unsafe>/);
});

for (const kind of ["submission","workbook"]) {
  for (const phase of ["start","finish"]) test(kind+" "+phase+" checks only queued work, respects retry_after and stops on navigation",async()=>{
    let clock=0, current=true;
    const calls=[],delays=[],waiting=[];
    const request=phase==="start" ? ["start-"+kind+"-upload",{subject_slug:"history"}] : finishRequest({kind,id:"original-id"});
    const options={
      active:()=>current,waiting:()=>waiting.push(clock),now:()=>clock,random:()=>0.25,
      sleep:async ms=>{delays.push(ms);clock+=ms;},
      invoke:async(...args)=>{
        calls.push(args);
        return calls.length<=2 ? {data:{queued:true,retry_after:15}} : {data:{ok:true}};
      },
    };
    assert.deepEqual(await waitForTransfer(request,options),{ok:true});
    assert.deepEqual(calls,[request,request,request]);
    assert.deepEqual(delays,[16250,16250]);
    assert.deepEqual(waiting,[0]);
    calls.length=0;
    assert.equal(await waitForTransfer(request,{...options,sleep:async()=>{current=false;}}),null);
    assert.equal(calls.length,1);
    current=true;
    calls.length=0;
    await assert.rejects(waitForTransfer(request,{...options,invoke:async()=>{calls.push("failed");return {error:Error("network")};}}),/network/);
    assert.deepEqual(calls,["failed"]);
    let polls=0;
    await assert.rejects(waitForTransfer(request,{...options,invoke:async()=>{
      polls++;return {data:{queued:true,retry_after:15}};
    }}),phase==="start"?/hasn’t started/:/Unconfirmed/);
    assert.equal(polls,8);
  });

  test(kind+" upload waits for space, stages once and checks the same temporary PDF",async()=>{
    const student=kind==="submission",field=student?"submission_id":"workbook_version_id";
    const profile={role:student?"student":"mentor",id:"owner"},subject={slug:"history"};
    const state={profile,openSubject:subject},calls=[],messages=[];
    const file={name:"synthetic.pdf",size:100,type:"application/pdf"};
    const input={files:[file]},button={disabled:false},message={},progress={classList:{add(){},remove(){}}};
    const panel={isConnected:true,dataset:{}};
    const form={isConnected:true,querySelector:s=>s.includes("progress")?progress:s.includes("button")?button:s.includes("message")?message:input};
    const document={querySelector:s=>s==="#transfer-list"?panel:null,querySelectorAll:()=>[]};
    const ctx={state,document,finishRequest,updateProgress:(target)=>assert.equal(target,progress),validatePdf:async()=>"",preparePortalUpload:async()=>({}),setFormBusy:(_,busy)=>button.disabled=busy,
      setMessage:(_,text)=>messages.push(text),bell:{refresh(){}},loadDashboard:async()=>{form.isConnected=false;panel.isConnected=false;},
      waitForTransfer:(req,opt)=>waitForTransfer(req,{...opt,sleep:async()=>{}}),
      putStagingPdf:async(path,body)=>{assert.equal(path,"private");assert.equal(body,file);calls.push("TUS");},
      invokeFunction:async(name,body)=>{
        calls.push(name);
        if (name.startsWith("finish")) assert.deepEqual(body,{[field]:"id"});
        if (calls.length===1 || calls.length===4) return {data:{queued:true,retry_after:15}};
        if (calls.length===2) return {data:{staging_path:"private",[field]:"id"}};
        return {data:student?{submitted:true}:{published:true}};
      }};
    const send=Function(...Object.keys(ctx),flow+"\nreturn submitPortalPdf;")(...Object.values(ctx));
    await send({preventDefault(){},currentTarget:form},subject,student);
    const start="start-"+kind+"-upload",finish="finish-"+kind+"-upload";
    assert.deepEqual(calls,[start,start,"TUS",finish,finish]);
    assert.match(messages.join(" "),/still on your device.*Uploading your PDF.*temporary copy/);
  });
}

test("staff dashboards request counts only and an older deployment still loads the previous view",async()=>{
  const source=app.slice(app.indexOf("async function submissionSummary("),app.indexOf("const staffPageSize"));
  let calls=0,fallbacks=0;
  const build=result=>Function("supabase","dashboardSubmissions",source+"\nreturn submissionSummary;")(
    {rpc:async name=>{calls++;assert.equal(name,"portal_subject_counts");return result;}},
    async()=>{fallbacks++;return {data:["own"]};});
  const summary=build({data:[{subject_slug:"history",total:"1500",active:1488,reviewed:1000}]});
  assert.deepEqual(await summary({role:"student"}),{data:["own"]});
  assert.equal(calls,0);
  const staff=await summary({role:"mentor"});
  assert.deepEqual(staff.counts.get("history"),{total:1500,active:1488,reviewed:1000});
  assert.equal(staff.data.length,0);
  assert.deepEqual(await build({error:{code:"PGRST202"}})({role:"admin"}),{data:["own"]});
  assert.equal((await build({error:{code:"42501"}})({role:"admin"})).error.code,"42501");
  assert.equal(fallbacks,2);
});

test("large staff histories request bounded pages, allow name search and open distant bell targets exactly",async()=>{
  const source=app.slice(app.indexOf("const staffPageSize"),app.indexOf("async function dashboardSubmissions("));
  const ranges=[],searches=[],subjects=[],ids=[];
  const supabase={from(name){
    assert.equal(name,"submissions");
    let target;
    return {
      select(fields){assert.doesNotMatch(fields,/drive_path|staging_path|\*/);return this;},
      neq(c,v){assert.deepEqual([c,v],["status","uploading"]);return this;},
      eq(c,v){if(c==="subject_slug") subjects.push(v);else {assert.equal(c,"id");target=v;}return this;},
      ilike(c,v){searches.push([c,v]);return this;},order(){return this;},
      async maybeSingle(){ids.push(target);return {data:{id:target}};},
      async range(start,end){ranges.push([start,end]);return {data:Array.from({length:end-start+1},(_,i)=>({id:String(start+i)}))};}
    };
  }};
  const read=Function("supabase",source+"\nreturn readStaffPage;")(supabase);
  const page=await read("history","",0,"89999");
  assert.equal(page.rows.length,60);
  assert.equal(page.target.id,"89999");
  assert.equal(page.next,true);
  assert.equal((await read("history","",60,"78")).target.id,"78");
  await read("history","A_5%",0);
  assert.deepEqual(searches,[["student_display_name","%A\\_5\\%%"]]);
  assert.deepEqual(ranges,[[0,60],[60,120],[0,60]]);
  assert.deepEqual(ids,["89999"]);
  assert.deepEqual(subjects,Array(4).fill("history"));
});
