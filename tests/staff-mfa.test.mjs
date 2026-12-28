import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {hasStaffSession} from "../supabase/functions/_shared/staff-mfa.js";
import {staffStep} from "../portal/staff-mfa.js";

const source=readFileSync(new URL("../portal/app.js",import.meta.url),"utf8");
function fixture(role,approved=true) {
  const id="fixture";
  const app={innerHTML:""},state={};
  const events=[];
  const session={user:{id}};
  const profile={id,role,approved_at:approved?"2026-01-01":null};
  const db={
    auth:{getSession:async()=>({data:{session}})},
    from:()=>({select(){return this},eq(){return this},async maybeSingle(){return {data:profile}}})
  };
  const context={
    state,app,URLSearchParams,supabase:db,showStudioTask:null,supportPanel:null,bootVersion:0,
    window:{location:{search:""}},bell:{connect:id=>events.push(id?"tasks":"reset")},
    renderChooseNewPassword:()=>events.push("password"),
    completeProfile:()=>events.push("pending"),renderPendingMentor:()=>events.push("pending"),
    profileDataFromMetadata:()=>({}),closePortalPdf(){},openLinkedReports(){},
    loadDashboard(){events.push("dashboard")},openWorkbookStudio(){events.push("studio")}
  };
  const boot=source.slice(source.indexOf("async function bootAuthenticated("),source.indexOf("let studioStyles;"));
  const access=source.slice(source.indexOf("function canDesignWorkbooks"),source.indexOf("function statusPill"));
  runInNewContext(access+"\n"+boot,context);
  return {context,events};
}
test("students and approved staff reach the dashboard without an authenticator",async()=>{
  for(const role of ["student","mentor","admin"]){
    const {context,events}=fixture(role);
    await context.bootAuthenticated();
    assert.deepEqual(events,["reset","tasks","dashboard"]);
  }
  assert.doesNotMatch(source,/\.mfa\b|staffStep|checkStaffSignIn|verifiedStaff|staff-mfa/);
  assert.equal((await staffStep()).mode,"ready");
});
test("pending accounts cannot enter the studio through a saved link",async()=>{
  for (const [role,approved,outcome] of [["mentor_pending",false,"pending"],["mentor",false,"pending"],["student",false,"dashboard"],["mentor",true,"studio"],["admin",false,"studio"]]){
    const {context,events}=fixture(role,approved);
    context.window.location.search="?workbook=studio";
    await context.bootAuthenticated();
    assert.equal(events.at(-1),outcome);
  }
});
test("password recovery opens only the new password form",async()=>{
  const {context,events}=fixture("admin");
  await context.bootAuthenticated({recovery:true});
  assert.deepEqual(events,["reset","password"]);
});
test("staff sessions still require signed claims matching the authenticated user",async()=>{
  for(const [sub,aal,want] of [["A","aal1",true],["A","aal2",true],["B","aal1",false],["A",undefined,false],["A","invalid",false]]){
    const auth={getClaims:async()=>({data:{claims:{sub,aal}}})};
    assert.equal(await hasStaffSession(auth,"signed","A"),want);
  }
  assert.equal(await hasStaffSession({},"signed","A"),false);
});
