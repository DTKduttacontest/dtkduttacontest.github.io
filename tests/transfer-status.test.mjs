import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {serviceReport, waitingFor, finishRequest, showServices} from "../portal/transfer-status.js";
const now = Date.parse("2026-12-27T16:00:00Z");
const ready = {checked:new Date(now).toISOString(),drive:"ready",approvals:"reachable",studio:"apps_script",mailChecked:new Date(now).toISOString()};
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
  const document={querySelector:s=>s==="#transfer-list"?panel:s==="[data-open-subject]"?null:form,querySelectorAll:()=>[retry]};
  const ctx={state,document,finishRequest,waitingFor,subjectBySlug:()=>({label:"History"}),escapeHtml:String,formatDate:String,
    humanError:String,validatePdf:async()=>"",setFormBusy:(_,v)=>submit.disabled=v,setMessage:(el,m)=>el.textContent=m,
    putStagingPdf:async()=>calls.push("TUS"),bell:{refresh(){}},loadDashboard:async()=>{form.isConnected=false;panel.isConnected=false;},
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
