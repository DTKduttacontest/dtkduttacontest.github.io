// No network, real accounts, Drive IDs, or portal writes.
import test from "node:test";
import assert from "node:assert/strict";
import {handle} from "../supabase/functions/delete-portal-upload/handler.js";

const actor = crypto.randomUUID(), id = crypto.randomUUID();
const student = {kind: "submission", id};
const workbook = {kind: "workbook", id, current: true};
const meta = {fileId:"pdf_1", folderId:"directory-1", size:9012};
const fail = code => ({error:{code, message:"private SQL error"}});

function setup() {
  const state = {phase:"active", calls:[], http:[], patches:[], errors:{}, trashed:false, current:true};
  const db = {
    auth:{getClaims:async token => ({data:{claims:{sub:actor,aal:state.level ?? "aal2"}}}),
      getUser: async token => token === "valid" ? {data:{user:{id:actor}}} : {error:{message:"bad token"}}},
    async rpc(name, args) {
      assert.equal(name, "portal_upload_removal");
      const {operation, upload_id, upload_kind, expected_current, expected_file, expected_folder} = args;
      state.calls.push(args);
      if (state.errors[operation]) return fail(state.errors[operation]);
      if (upload_id !== id || args.actor !== actor || state.notOwned) return fail("P0002");
      if (state.phase === "done") return {data:{state:"done"}};
      if (upload_kind === "workbook" && state.phase === "active" && expected_current !== state.current) return fail("40001");
      assert.equal(expected_file, operation === "inspect" ? null : meta.fileId);
      assert.equal(expected_folder, operation === "inspect" ? null : meta.folderId);
      if (operation === "inspect") return {data:{state:state.phase,...meta,...state.item}};
      if (operation === "detach") state.phase = "pending";
      else if (operation === "finish" && state.phase === "pending" && state.trashed) state.phase = "done";
      else throw Error("Unexpected transition");
      return {data:{state:state.phase}};
    }
  };
  const http = async (url, init) => {
    state.http.push([init.method,url]);
    assert.equal(init.redirect, "error");
    if (url === "https://oauth2.googleapis.com/token") {
      assert.equal(init.method,"POST");
      if (state.oauthFailure) throw Error("sensitive OAuth detail");
      return Response.json({access_token:"mock"});
    }
    assert.equal(url.split("?")[0],"https://www.googleapis.com/drive/v3/files/pdf_1");
    assert.equal(init.headers.Authorization,"Bearer mock");
    if (init.method === "GET") {
      if (state.getFailure) return new Response("private info", {status:404});
      return Response.json({
        id:meta.fileId,mimeType:"application/pdf",size:String(meta.size),parents:[meta.folderId],
        trashed:state.trashed,capabilities:{canTrash:true},...state.file,
      });
    }
    state.patches.push([init.method, JSON.parse(init.body)]);
    assert.equal(init.method,"PATCH");
    assert.equal(state.phase,"pending");
    if (state.patchFailure) return new Response("drive error", {status:503});
    state.trashed=true;
    if (state.interrupted) throw Error("Disconnected");
    return Response.json({id:meta.fileId,trashed:true});
  };
  async function request(payload, token="valid", method="POST") {
    const req = new Request("https://example.invalid/delete-portal-upload",{
      method,headers:token ? {authorization:"Bearer "+token} : {},
      body:method==="POST" ? JSON.stringify(payload) : undefined,
    });
    const result = await handle(req,db,http,()=>"test");
    return [result.status,method==="OPTIONS" ? await result.text() : await result.json()];
  }
  return {state,request};
}

test("the signed-in uploader can remove their submission, current workbook or archive by row ID", async () => {
  for (const q of [student,workbook,{...workbook,current:false}]) {
    const {state,request} = setup();
    state.current=q.current;
    assert.deepEqual(await request(q),[200,{ok:true}]);
    assert.deepEqual(state.calls.map(c=>c.operation),["inspect","detach","finish"]);
    assert.ok(state.calls.every(c=>c.actor===actor && c.upload_kind===q.kind && c.expected_current===(q.current??null)));
    assert.deepEqual(state.patches,[["PATCH",{trashed:true}]]);
    assert.deepEqual(await request(q),[200,{ok:true}]);
    assert.equal(state.http.length,3);
  }
});

test("invalid sessions, spoofed identifiers, ambiguous versions and invalid IDs never contact Drive", async () => {
  const {state,request}=setup();
  assert.equal((await request(null,null,"OPTIONS"))[0],200);
  assert.equal((await request(null,null,"GET"))[0],405);
  for(const token of [null,"invalid"]) assert.equal((await request(student,token))[0],401);
  for(const q of [null,[],{...student,id:"../dir"},{...student,actor},{...student,fileId:"dir"},
    {...student,kind:"folder"},{kind:"workbook",id},{...workbook,current:"false"}]) {
    assert.equal((await request(q))[0],400);
  }
  assert.equal(state.calls.length,0);
  assert.equal(state.http.length,0);
});

test("wrong uploader, unknown ID, revoked privileges and stale archive confirmations stop before Drive",async()=>{
  const {state,request}=setup();
  assert.equal((await request({...student,id:crypto.randomUUID()}))[0],404);
  assert.equal((await request({...workbook,current:false}))[0],409);
  state.notOwned=true;
  assert.equal((await request(workbook))[0],404);
  state.errors.inspect="42501";
  assert.equal((await request(student))[0],404);
  assert.equal(state.http.length,0);
});

test("folder, shortcut, mismatched ID, parent, size or permission never hides the PDF or issues PATCH",async()=>{
  for(const file of [{mimeType:"application/vnd.google-apps.folder"},{mimeType:"application/vnd.google-apps.shortcut"},
    {id:"foreign"},{parents:["different"]},{parents:[]},{size:"999"},{capabilities:{canTrash:false}}]){
    const {state,request}=setup();
    state.file=file;
    assert.ok((await request(student))[0]>=400);
    assert.equal(state.phase,"active");
    assert.equal(state.patches.length,0);
  }
  const {state,request}=setup();
  state.item={fileId:"../not-a-pdf"};
  assert.equal((await request(student))[0],409);
  assert.equal(state.http.length,0);
});

test("no Drive mutation on failed authorization, unavailable metadata or a competing update", async()=>{
  for(const opt of [{oauthFailure:true},{getFailure:true},{errors:{detach:"40001"}},{errors:{inspect:"unknown"}}]) {
    const {state,request}=setup();
    Object.assign(state,opt);
    const [status,body]=await request(workbook);
    assert.ok(status>=400);
    assert.doesNotMatch(body.error,/private|sensitive|SQL|token/);
    assert.equal(state.phase,"active");
    assert.equal(state.patches.length,0);
  }
});

test("Drive failure keeps the detached PDF private and retryable",async()=>{
  const {state,request}=setup();
  state.patchFailure=true;
  const [status,body]=await request(workbook);
  assert.equal(status,200);assert.equal(body.pending,true);assert.equal(body.ok,false);
  assert.equal(state.phase,"pending");
  assert.equal(state.trashed,false);
  state.patchFailure=false;
  assert.deepEqual(await request({...workbook,current:false}),[200,{ok:true}]);
  assert.equal(state.phase,"done");
});

test("interruption after trash or final bookkeeping failure retries without a second PATCH",async()=>{
  for(const opt of [{interrupted:true},{errors:{finish:"40001"}}]){
    const {state,request}=setup();
    Object.assign(state,opt);
    assert.equal((await request(student))[1].pending,true);
    assert.ok(state.trashed);
    assert.equal(state.phase,"pending");
    state.errors={};
    assert.deepEqual(await request(student),[200,{ok:true}]);
    assert.equal(state.patches.length,1);
  }
});

test("password sign-in retains upload ownership checks and invalid sessions fail closed", async () => {
  const {state, request} = setup();
  state.level = "invalid";
  assert.equal((await request(workbook))[0], 403);
  assert.deepEqual(state.calls, []);
  assert.deepEqual(state.http, []);
  state.level = "aal1";
  state.notOwned = true;
  assert.equal((await request(workbook))[0], 404);
  assert.deepEqual(state.http, []);
  state.notOwned = false;
  assert.equal((await request(workbook))[0], 200);
  assert.equal((await request(student))[0], 200);
});
