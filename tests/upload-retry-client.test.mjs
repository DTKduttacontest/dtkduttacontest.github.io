// Run on Node 24. Exercise the real student form and TUS options with an
// in-memory slot allocator, transport and tab. No account or network required.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { waitForTransfer, finishRequest } from "../portal/transfer-status.js";
import { preparePortalUpload, transferPdf, uploadCheckpoint } from "../portal/upload-retry.js";

const app = readFileSync(new URL("../portal/app.js",import.meta.url),"utf8");
const flow = app.slice(app.indexOf("function blockTransfer("),app.indexOf("function updateProgress("));
const pdf = (data="one")=>new File(["%PDF-1.4\n",data],"work.pdf",{type:"application/pdf"});
const endpoint = "https://example.storage.supabase.co/storage/v1/upload/resumable";
const savedUrl = endpoint + "/partial";
function setup(t, {blocked=false, denied=false, failures=0, lostAck=false, lostStart=false}={}) {
  const previous = globalThis.window;
  t.after(()=>{if (previous===undefined) delete globalThis.window; else globalThis.window=previous;});
  const saved=new Map(), slots=new Map(), calls=[], transfers=[], finished=[];
  const storage={
    setItem(k,v){saved.set(k,v);}, getItem(k){return saved.get(k);}, removeItem(k){saved.delete(k);},
  };
  class Upload {
    constructor(file,options) { this.file=file;this.opt=options; }
    start() {
      const opt=this.opt;
      transfers.push(opt);
      this.url=opt.uploadUrl || savedUrl;
      opt.onUploadUrlAvailable();
      if (failures-- > 0) {
        opt.onError(Error("private service detail"));
      } else if (lostAck) {
        lostAck=false;
        [...slots.values()].find(x=>x.staging_path===opt.metadata.objectName).already_staged=true;
        opt.onError(Error("acknowledgement lost"));
      } else opt.onSuccess();
    }
  }
  globalThis.window={tus:blocked?undefined:{Upload,isSupported:true},
    get sessionStorage(){if (denied) throw Error("storage disabled");return storage;}};
  function tab(file=pdf()) {
    const input={files:[file]},button={disabled:false,textContent:"Submit PDF"},message={},progress={classList:{add(){},remove(){}}};
    const panel={dataset:{},isConnected:true};
    const form={isConnected:true,querySelector:s=>s.includes("progress")?progress:s.includes("button")?button:s.includes("message")?message:input};
    const state={profile:{id:"a",role:"student"},session:{access_token:"test-session"}};
    const ctx={state,document:{querySelector:s=>s==="#transfer-list"?panel:null,querySelectorAll:()=>[]},
      preparePortalUpload,transferPdf,finishRequest,waitForTransfer,
      PORTAL_CONFIG:{maxPdfBytes:26214400,supabaseUrl:"https://example.supabase.co",supabaseAnonKey:"fixture"},
      updateProgress(){},humanError:String,bell:{refresh(){}},loadDashboard:async()=>{form.isConnected=false;panel.isConnected=false;},
      setFormBusy:(_,v)=>button.disabled=v,setMessage:(_,s)=>message.text=s,
      invokeFunction:async (name,body)=>{
        calls.push(name);
        if (name==="finish-submission-upload") {
          finished.push(body.submission_id);
          return {data:{submitted:true}};
        }
        assert.equal(name,"start-submission-upload");
        assert.match(body.upload_key,/^[a-f0-9]{64}$/);
        const key = [state.profile.id,body.subject_slug,body.original_filename,body.byte_size,body.upload_key].join("/");
        if (!slots.has(key)) {
          if (slots.size>=3) return {error: Error("No slots")};
          const num=String(slots.size+1);
          slots.set(key,{submission_id:num,staging_path:"a/"+num+".pdf",already_staged:false});
        }
        if (lostStart) {lostStart=false;return {error:Error("start response lost")};}
        return {data:{...slots.get(key)}};
      }};
    const handler=Function(...Object.keys(ctx),flow+"\nreturn submitPortalPdf;")(...Object.values(ctx));
    return {input,button,message,send:()=>handler({preventDefault(){},currentTarget:form},{slug:"history"},true)};
  }
  return {tab,slots,calls,transfers,finished,saved};
}
test("unavailable uploader and unreadable PDFs do not request a slot", async t=>{
  const f=setup(t,{blocked:true}),g=f.tab();
  for(let i=0;i<4;i++)await g.send();
  assert.match(g.message.text,/No upload was started/);
  assert.equal(g.button.disabled,false);
  assert.deepEqual(f.calls,[]);
  window.tus={Upload:class{}};
  const file=pdf();file.arrayBuffer=async()=>{throw Error("read error")};
  await f.tab(file).send();
  assert.deepEqual(f.calls,[]);
});
test("three separate interruptions, reselect in a reloaded tab, one reservation and one finish",async t=>{
  const f=setup(t,{failures:3});
  const g=f.tab();
  for(let i=0;i<3;i++){
    await g.send();
    assert.equal(g.input.files.length,1);
    assert.equal(g.button.disabled,false);
    assert.equal(g.button.textContent,"Retry upload");
    assert.match(g.message.text,/interrupted/i);
    assert.doesNotMatch(g.message.text,/private service detail/);
  }
  assert.equal(f.slots.size,1);
  assert.deepEqual([...f.saved.values()],[savedUrl]);
  await f.tab(pdf()).send();
  assert.equal(f.slots.size,1);
  assert.deepEqual(f.transfers.map(t=>t.uploadUrl),[null,savedUrl,savedUrl,savedUrl]);
  assert.ok(f.transfers.every(t=>t.headers["x-upsert"]==="false"&&!t.storeFingerprintForResuming));
  assert.deepEqual(f.finished,["1"]);
  assert.equal(f.saved.size,0);
});
test("a lost start response does not take a second slot",async t=>{
  const f=setup(t,{lostStart:true}),g=f.tab();
  await g.send();await g.send();
  assert.equal(f.slots.size,1);
  assert.equal(f.transfers.length,1);
  assert.deepEqual(f.finished,["1"]);
});
test("an already staged copy skips transfer when the last response was lost",async t=>{
  const f=setup(t,{lostAck:true}),g=f.tab();
  await g.send();await g.send();
  assert.equal(f.transfers.length,1);
  assert.equal(f.saved.size,0);
  assert.deepEqual(f.finished,["1"]);
});
test("changed bytes with the same name and length start a distinct upload",async t=>{
  const f=setup(t,{failures:1});
  await f.tab().send();await f.tab(pdf("two")).send();
  assert.equal(f.slots.size,2);
  assert.equal(f.transfers[1].uploadUrl,null);
  assert.deepEqual(f.finished,["2"]);
});
test("tab storage disabled still allows another attempt in the same slot",async t=>{
  const f=setup(t,{denied:true,failures:1}),g=f.tab();
  await g.send();await g.send();
  assert.equal(f.slots.size,1);
  assert.equal(f.transfers[1].uploadUrl,null);
  assert.deepEqual(f.finished,["1"]);
});
test("checkpoint scope is limited to the exact endpoint, owner path and file",t=>{
  const f=setup(t);
  const a=uploadCheckpoint(endpoint,"a/1.pdf","digest");
  a.remember(savedUrl);
  assert.equal(uploadCheckpoint(endpoint,"b/1.pdf","digest").read(),null);
  assert.equal(uploadCheckpoint(endpoint,"a/1.pdf","changed").read(),null);
  assert.equal(uploadCheckpoint(endpoint,"a/2.pdf","digest").read(),null);
  const key=[...f.saved.keys()][0];
  for(const bad of ["https://wrong.invalid/test",endpoint+"-other/1",savedUrl+"?token=test",endpoint+"/../wrong",savedUrl+"#test"]) {
    f.saved.set(key,bad);
    assert.equal(a.read(),null);
  }
});

function timedTransport(t) {
  const {saved} = setup(t);
  t.mock.timers.enable({apis:["setTimeout"]});
  const requests = [], aborts = [], progress = [];
  window.tus.Upload = class {
    constructor(file, options) { this.options = options; }
    start() {
      this.url = this.options.uploadUrl || savedUrl;
      requests.push(this.options);
      this.options.onBeforeRequest();
    }
    abort(terminate) { aborts.push(terminate); }
  };
  const send = () => transferPdf({
    endpoint, stagingPath:"a/1.pdf", file:pdf(), fileKey:"digest", headers:{},
    onProgress:value=>progress.push(value),
  });
  return {send, requests, aborts, progress, saved, tick:ms=>t.mock.timers.tick(ms)};
}

test("stalled transfer pauses without deleting partial bytes and a retry resumes", async t=>{
  const {send,requests,aborts,progress,saved,tick} = timedTransport(t);
  const interrupted = assert.rejects(send(), /interrupted/);
  const first = requests[0];
  first.onUploadUrlAvailable();
  first.onProgress(5,10);
  tick(60_000);
  first.onProgress(5,10); // Duplicate progress must not hide a dead connection.
  tick(29_999);
  assert.deepEqual(aborts,[]);
  tick(1);
  await interrupted;
  assert.deepEqual(aborts,[false]);
  assert.deepEqual([...saved.values()],[savedUrl]);
  const retry = send();
  assert.equal(requests[1].uploadUrl,savedUrl);
  // Callbacks racing the cancellation must not affect the new attempt.
  first.onProgress(10,10);
  first.onSuccess();
  first.onError({originalResponse:{getStatus:()=>410}});
  assert.equal(progress.at(-1),3);
  assert.deepEqual([...saved.values()],[savedUrl]);
  requests[1].onSuccess();
  await retry;
  assert.equal(saved.size,0);
  tick(120_000);
  assert.deepEqual(aborts,[false]);
});

test("slow uploads can make progress over multiple minutes and restart a chunk", async t=>{
  const {send,requests,aborts,progress,tick} = timedTransport(t);
  const result = send();
  const transport = requests[0];
  for (const bytes of [1,2,3,4]) {
    tick(75_000);
    transport.onProgress(bytes,10);
  }
  tick(75_000);
  transport.onBeforeRequest();
  tick(75_000);
  transport.onProgress(1,10);
  tick(75_000);
  transport.onSuccess();
  await result;
  assert.equal(progress.at(-1),72);
  tick(120_000);
  assert.deepEqual(aborts,[]);
});

test("a stalled first request and a stalled final acknowledgement both time out", async t=>{
  const {send,requests,aborts,tick} = timedTransport(t);
  const first = assert.rejects(send(),/interrupted/);
  tick(90_000);
  await first;
  const second = assert.rejects(send(),/interrupted/);
  requests[1].onProgress(10,10);
  tick(90_000);
  await second;
  assert.deepEqual(aborts,[false,false]);
});
