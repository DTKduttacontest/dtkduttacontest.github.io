// Offline only. Never enroll a real account or contact the Auth service.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { staffStep, showStaffStep, verifyCode } from "../portal/staff-mfa.js";

const ok = data => ({ data, error: null });
const verified = { id: "app", factor_type: "totp", status: "verified" };
function fixture(level = "aal1", factors = []) {
  const state = { level, factors, challenges: [], enrollments: 0, retries: 0, exits: 0 };
  const auth = { mfa: {
    getAuthenticatorAssuranceLevel: async () => ok({
      currentLevel: state.level, nextLevel: state.factors.some(f => f.status === "verified") ? "aal2" : "aal1",
    }),
    listFactors: async () => ok({ all: state.factors }),
    enroll: async args => {
      assert.equal(args.factorType, "totp");
      state.enrollments++;
      return ok({ id: "app", totp: { secret: "local-fixture", qr_code: "https://example.invalid" } });
    },
    challenge: async ({factorId}) => {
      assert.equal(factorId, "app");
      const id = String(state.challenges.length);
      state.challenges.push(id);
      return ok({ id });
    },
    verify: async ({factorId, challengeId, code}) => {
      assert.equal(factorId, "app");
      assert.equal(challengeId, state.challenges.at(-1));
      if (code !== "012345") return { error: {code:"mfa_verification_failed"} };
      state.level = "aal2";
      state.factors = [verified];
      return ok({});
    },
  }};
  return { state, auth };
}

test("setup, returning sign-in, verified staff and recovery take distinct paths", async () => {
  const { auth, state } = fixture();
  assert.equal((await staffStep(auth)).mode, "enroll");
  assert.equal((await staffStep(auth, true)).mode, "ready");
  state.factors = [{ ...verified, status: "unverified" }];
  assert.equal((await staffStep(auth)).mode, "enroll");
  state.factors.push(verified);
  for (const recovery of [true, false]) {
    assert.deepEqual(await staffStep(auth, recovery), { mode:"challenge", factors:[verified] });
  }
  state.level = "aal2";
  assert.equal((await staffStep(auth)).mode, "ready");
  assert.equal(state.enrollments, 0);
});

test("unknown, stale, unsupported and unreachable factor states never authorize or replace", async () => {
  for (const {auth} of [fixture("aal2"), fixture(null), fixture("aal1", [{...verified,factor_type:"phone"}])]) {
    await assert.rejects(staffStep(auth));
  }
  const { auth } = fixture();
  auth.mfa.listFactors = async () => ({error:new Error("offline")});
  await assert.rejects(staffStep(auth, true));
  auth.mfa.getAuthenticatorAssuranceLevel = async () => ({error:new Error("offline")});
  await assert.rejects(staffStep(auth));
});

test("only six digits proceed, every retry gets a new challenge and leading zeroes survive", async () => {
  const {auth,state} = fixture("aal1", [verified]);
  for (const bad of ["12345", "1234567", "12b456"]) await assert.rejects(verifyCode(auth, "app", bad));
  assert.equal(state.challenges.length, 0);
  await assert.rejects(verifyCode(auth, "app", "112233"));
  assert.equal((await staffStep(auth)).mode, "challenge");
  await verifyCode(auth, "app", "012345");
  assert.deepEqual(state.challenges, ["0","1"]);
  assert.equal((await staffStep(auth)).mode, "ready");
});

function screen(t, auth, step, state) {
  const previous = globalThis.window;
  globalThis.window = { scrollTo(){} };
  t.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous; });
  const controls = {};
  const get = selector => selector === "#staff-factor" ? null : controls[selector] ??= {
    isConnected: true, focus(){}, replaceChildren(){ this.innerHTML = ""; },
  };
  showStaffStep({querySelector:get}, auth, step, {
    signOut(){ state.exits++; }, retry(){ state.retries++; },
  });
  return get;
}

test("one-phone setup is explicit, keeps keys out of markup and clears on confirmation", async t => {
  const {auth,state} = fixture();
  const get = screen(t, auth, await staffStep(auth), state);
  assert.equal(state.enrollments, 0);
  await get("#staff-step button").onclick();
  assert.equal(state.enrollments, 1);
  assert.equal(get("#staff-key code").textContent, "local-fixture");
  assert.equal(get("#staff-qr").src, undefined);
  assert.equal(get("#staff-key").open, true);
  assert.doesNotMatch(get("#staff-step").innerHTML, /local-fixture/);
  for (const code of ["222222","012 345"]) {
    get("#staff-code").value = code;
    await get("form").onsubmit({preventDefault(){}});
    if (code === "222222") {
      assert.match(get("#staff-status").textContent, /new one/);
      assert.equal(state.retries, 0);
    }
  }
  assert.equal(get("#staff-step").innerHTML, "");
  assert.equal(state.retries, 1);
  assert.equal((await staffStep(auth)).mode, "ready");
});

test("changing tabs during setup never replaces a verified factor and sign-out clears the view",async t=>{
  const {auth,state} = fixture();
  const get = screen(t, auth, await staffStep(auth), state);
  state.factors = [verified];
  await get("#staff-step button").onclick();
  assert.equal(state.enrollments, 0);
  assert.equal(state.retries, 1);
  get("#staff-exit").onclick();
  assert.equal(state.exits, 1);
  assert.equal(get("#staff-step").innerHTML, "");
});

test("portal delays the bell and deep links until staff verification, leaving student sign-in alone", async () => {
  const app = readFileSync(new URL("../portal/app.js", import.meta.url),"utf8");
  const start = app.indexOf("let bootVersion");
  const source = app.slice(start, app.indexOf("let studioStyles;",start));
  assert.ok(start > 0 && source.includes("async function bootAuthenticated"));
  for(const role of ["student","mentor_pending","mentor","admin"]) {
    const calls = [];
    const {auth,state} = fixture();
    const session = { user: { id:"fixture" } };
    auth.getSession = async () => ok({session});
    const profile = {id:"fixture", role, approved_at:role==="mentor" ? "today" : null};
    const q = {select:()=>q,eq:()=>q,maybeSingle:async()=>ok(profile)};
    const record = name => () => calls.push(name);
    const ctx = {
      app:{}, state:{}, supabase:{auth,from:()=>q}, staffStep, closePortalPdf(){},
      showStaffStep:(root,auth,step)=>calls.push(step.mode), showStudioTask:null,
      bell:{connect:id=>{if(id) calls.push("bell");}}, window:{location:{search:"?workbook=studio"}},
      isStaff:p=>["mentor","admin"].includes(p.role),
      canDesignWorkbooks:()=>["mentor","admin"].includes(role),
      loadDashboard:record("dashboard"),openWorkbookStudio:record("studio"),
      completeProfile:record("pending"),profileDataFromMetadata:()=>({}),signOut(){},
      renderChooseNewPassword:record("change-password"),
    };
    const boot = Function(...Object.keys(ctx),source+"\nreturn bootAuthenticated;")(...Object.values(ctx));
    await boot();
    if (role==="student") assert.deepEqual(calls,["bell","dashboard"]);
    else if (role==="mentor_pending") assert.deepEqual(calls,["pending"]);
    else {
      assert.deepEqual(calls,["enroll"]);
      state.factors=[verified];
      await boot({recovery:true});
      assert.deepEqual(calls,["enroll","challenge"]);
      state.level="aal2";
      await boot({recovery:true});
      await boot();
      assert.deepEqual(calls,["enroll","challenge","change-password","bell","studio"]);
    }
  }
});
