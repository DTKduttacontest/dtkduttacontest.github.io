import test from "node:test";
import assert from "node:assert/strict";
import {checkGoogle} from "../supabase/functions/workbook-studio/google-checks.js";

function fixture(mode) {
  const calls = [];
  const env = key => key.includes("URL") ? "https://script.google.com/macros/s/test-no-contact/exec" : "sample-private";
  const db = {from: table => ({select: () => ({in: async (key,keys) => {
    assert.equal(table, "portal_settings");
    return {data: keys.map((setting_key,i) => ({setting_key,setting_value:"folder_"+i}))};
  }})})};
  async function http(url, init) {
    calls.push({url,method:init.method});
    assert.ok(init.signal);
    if (url.startsWith("https://script.google.com/")) {
      assert.equal(init.method,"GET");
      if (mode==="html") return new Response("<p>Login</p>");
      return Response.json({ok:true,service:"dtk-mentor-mail-relay"});
    }
    if (url.includes("oauth2")) {
      if (mode==="expired") return Response.json({error:"invalid_grant"},{status:400});
      if (mode==="offline") throw Error("sample-private");
      return Response.json({access_token:"sample-private"});
    }
    assert.equal(init.method,"GET");
    assert.match(url,/files\/folder_[01]\?fields=mimeType/);
    assert.doesNotMatch(url,/media/);
    return Response.json({mimeType:"application/vnd.google-apps.folder",trashed:false,
      capabilities:{canAddChildren:mode!=="readonly" || url.includes("folder_0")}});
  }
  return {calls,run:()=>checkGoogle(db,http,env)};
}

test("checks only folder metadata and the approval GET, never sends an email or saves credentials",async()=>{
  const {calls,run}=fixture();
  const result=await run();
  assert.equal(result.drive_status,"ready");
  assert.equal(result.approval_status,"reachable");
  assert.equal(calls.length,4);
  assert.equal(calls.filter(c=>c.method==="POST").length,1);
  assert.doesNotMatch(JSON.stringify(result),/sample-private|folder_|http/);
});
test("authorization, transient outages, read-only folders and a Google login page are distinct",async()=>{
  for (const [mode,status] of [["expired","reauthorize"],["offline","unavailable"],["readonly","folders"],["html","ready"]]) {
    const result=await fixture(mode).run();
    assert.equal(result.drive_status,status);
    assert.equal(result.approval_status,mode==="html"?"unavailable":"reachable");
    assert.doesNotMatch(JSON.stringify(result),/sample-private|folder_|http/);
  }
});
