// Exercise the portal's actual handlers offline. No SDK, credentials or network.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../portal/app.js", import.meta.url), "utf8")
  .replace(/^import .*$/gm, "").replaceAll("import.meta.url", "window.location.href")
  .replace(/\binitialize\(\);\s*$/, "");
const address = "student@example.invalid";
const destination = "https://portal.example.invalid/portal/";
const ok = { data: {}, error: null };

function fixture(auth) {
  let now = 100_000;
  const timers = new Map();
  function setTimeout(fn, delay) { timers.set(fn, now + delay); return fn; }
  function advance(ms) {
    now += ms;
    for (const [fn, when] of [...timers]) if (when <= now && timers.delete(fn)) fn();
  }
  const nodes = new Map();
  const get = selector => nodes.get(selector) ?? null;
  function querySelectorAll(selector) {
    if (selector === 'input[name="role"]') return [get("role")];
    if (selector !== "[data-student-field]") return [];
    return ["#school", "#class-level", "#section"].map(id => ({
      querySelector: () => get(id),
      classList: { toggle(name, hide) { if (name === "portal-hidden") get(id).hidden = hide; } },
    }));
  }
  function control(value = "") {
    return {
      value, isConnected: true, disabled: false, textContent: "", dataset: {},
      focus() {}, querySelector: get,
      addEventListener(type, callback) { this["on" + type] = callback; },
      fire(type) {
        const event = { preventDefault() {}, target: this, currentTarget: this };
        const result = this["on" + type](event);
        // Real DOM events lose currentTarget as soon as the listener suspends.
        event.currentTarget = null;
        return result;
      },
    };
  }
  const app = {
    set innerHTML(html) {
      for (const el of nodes.values()) el.isConnected = false;
      nodes.clear();
      for (const [tag, id] of html.matchAll(/<[^>]+\bid="([^"]+)"[^>]*>/g)) {
        const el = control(tag.match(/\bvalue="([^"]*)"/)?.[1]);
        el.id = id;
        nodes.set("#" + id, el);
        if (tag.includes("name=")) nodes.set(tag.match(/name="([^"]+)"/)[1], el);
      }
      for (const [, id, options] of html.matchAll(/<select id="([^"]+)"[^>]*>(.*?)<\/select>/gs)) {
        const select = get("#" + id);
        select.options = options;
        select.value = options.match(/<option value="([^"]+)"\s+selected/)?.[1] || "";
      }
      const role = control(html.match(/name="role" value="(\w+)"\s+checked/)?.[1] || "student");
      nodes.set("role", role);
      nodes.set('input[name="role"]:checked', role);
      const button = control();
      button.textContent = html.match(/<button[^>]*type="submit"[^>]*>([^<]*)/)?.[1];
      nodes.set("button[type=submit]", button);
    },
  };
  nodes.set("#portal-app", app);
  const api = runInNewContext(source + `
    supabase = { auth };
    ({ renderLanding, renderEmailRequest, renderChooseNewPassword, profileDataFromMetadata, registrationProfile, studentAffiliation });
  `, {
    auth, PORTAL_CONFIG: { supabaseUrl: destination, supabaseAnonKey: "offline" },
    taskBell: () => ({ connect() {} }), document: { querySelector: get, querySelectorAll },
    window: { location: new URL(destination), setTimeout },
    Date: { now: () => now }, URL, URLSearchParams, setTimeout, clearTimeout: fn => timers.delete(fn),
    FormData: class { get(name) { return get(name)?.disabled ? null : get(name)?.value; } },
  });
  return { ...api, get, advance, button: () => get("button[type=submit]"),
    submit: () => get("#auth-email-form").fire("submit") };
}

function registration() {
  const calls = [];
  const screen = fixture({ signUp: async ({ options }) => { calls.push(structuredClone(options.data)); return ok; } });
  screen.renderLanding();
  const { get } = screen;
  get("#show-sign-up").fire("click");
  get("#full-name").value = "Example Student";
  get("#sign-up-email").value = address;
  get("#sign-up-password").value = "offline example";
  const change = (id, value) => { get(id).value = value; get(id).fire("change"); };
  return { ...screen, calls, change, send: () => get("#sign-up-form").fire("submit") };
}

test("independent signup skips class and section, including after verification or editing", async () => {
  const { get, calls, change, send, profileDataFromMetadata, registrationProfile, studentAffiliation } = registration();
  const school = "Independent participant";
  assert.match(get("#school").options, /value="Independent participant"/);
  get("#class-level").value = "9";
  get("#section").value = "G";
  change("#school", school);
  assert.equal(get("#school").disabled, false);
  for (const id of ["#class-level", "#section"]) {
    assert.ok(get(id).hidden && get(id).disabled && !get(id).required);
  }
  await send();
  assert.deepEqual(calls, [{
    display_name: "Example Student", requested_role: "student", school, class_level: null, section: null,
  }]);
  const restored = profileDataFromMetadata({ email: address, user_metadata: calls[0] });
  assert.deepEqual(structuredClone(registrationProfile(restored)), calls[0]);
  assert.equal(studentAffiliation(calls[0]), school);
  get("#back-to-signup").fire("click");
  assert.equal(get("#school").value, school);
  assert.ok(get("#class-level").hidden && get("#section").hidden);
});

test("returning to a school requires a valid class and section again", async () => {
  const { get, calls, change, send, studentAffiliation } = registration();
  const school = "Mt. Carmel Bhagalpur";
  change("#school", "Independent participant");
  change("#school", school);
  for (const id of ["#class-level", "#section"]) {
    assert.ok(!get(id).hidden && !get(id).disabled && get(id).required);
  }
  await send();
  assert.match(get("#sign-up-message").textContent, /Class/);
  get("#class-level").value = "8";
  await send();
  assert.match(get("#sign-up-message").textContent, /section/);
  assert.equal(calls.length, 0);
  get("#section").value = "A";
  await send();
  assert.deepEqual(calls, [{
    display_name: "Example Student", requested_role: "student", school, class_level: 8, section: "A",
  }]);
  assert.equal(studentAffiliation(calls[0]), school + " · Class 8 · A");
});

test("switching to mentor removes the student affiliation and requests mentor approval", async () => {
  const { get, calls, change, send } = registration();
  change("#school", "Independent participant");
  change("role", "mentor");
  for (const id of ["#school", "#class-level", "#section"]) {
    assert.ok(get(id).hidden && get(id).disabled && !get(id).required);
  }
  await send();
  assert.deepEqual(calls, [{
    display_name: "Example Student", requested_role: "mentor", school: null, class_level: null, section: null,
  }]);
});

test("signup starts the resend cooldown and editing details never repopulates the password", async () => {
  const { get, button, renderLanding, advance } = fixture({ signUp: async () => ok });
  renderLanding();
  get("#show-sign-up").fire("click");
  get("#full-name").value = "Example Student";
  get("#sign-up-email").value = address;
  get("#sign-up-password").value = "offline example";
  get("#school").value = "Mt. Carmel Bhagalpur";
  get("#class-level").value = "8";
  get("#section").value = "A";
  await get("#sign-up-form").fire("submit");
  assert.equal(get("#auth-email-input").value, address);
  assert.equal(button().disabled, true);
  get("#back-to-signup").fire("click");
  assert.equal(get("#sign-up-password").value, "");
  assert.equal(get("#sign-up-email").value, address);
  advance(60_000);
  assert.equal(button().disabled, false);
});

test("unconfirmed sign-in offers a new link and keeps only the email on return", async () => {
  const { get, button, renderLanding } = fixture({
    signInWithPassword: async () => ({ error: { code: "email_not_confirmed" } }),
  });
  renderLanding();
  get("#sign-in-email").value = address;
  get("#sign-in-password").value = "offline example";
  await get("#sign-in-form").fire("submit");
  assert.equal(get("#auth-email-input").value, address);
  assert.match(button().textContent, /Resend verification/);
  get("#back-to-signin").fire("click");
  assert.equal(get("#sign-in-email").value, address);
  assert.equal(get("#sign-in-password").value, "");
});

test("a rate limit pauses requests even after reopening the form", async () => {
  let calls = 0;
  const { renderEmailRequest, get, button, submit, advance } = fixture({
    resetPasswordForEmail: async () => {
      calls++;
      return { error: { code: "over_email_send_rate_limit", status: 429 } };
    },
  });
  renderEmailRequest("recovery", address);
  await submit();
  assert.match(get("#auth-email-message").textContent, /wait/i);
  assert.match(button().textContent, /60s/);
  renderEmailRequest("recovery", address);
  await submit();
  assert.equal(calls, 1);
  advance(60000);
  assert.equal(button().disabled, false);
});

test("navigation cannot duplicate a request while it is still sending", async () => {
  let resolve;
  let calls = 0;
  const { renderEmailRequest, get, button, submit, advance } = fixture({
    resend: () => new Promise(done => { calls++; resolve = done; }),
  });
  renderEmailRequest("signup", address);
  const pending = submit();
  get("#back-to-signin").fire("click");
  get("#resend-verification").fire("click");
  assert.equal(button().disabled, true);
  resolve(ok);
  await pending;
  advance(1000);
  await submit();
  assert.equal(calls, 1);
  advance(60000);
  assert.equal(button().disabled, false);
});

for (const [kind, link] of [["signup", "#resend-verification"], ["recovery", "#forgot-password"]]) {
  test(kind + " uses the right email and redirect, suppressing duplicates until cooldown ends", async () => {
    const calls = [];
    const send = async (...args) => { calls.push(args); return ok; };
    const { get, button, renderLanding, renderEmailRequest, submit, advance } =
      fixture({ resend: send, resetPasswordForEmail: send });
    renderLanding();
    get("#sign-in-email").value = address;
    get(link).fire("click");
    const input = get("#auth-email-input");
    assert.equal(input.value, address);
    input.value = "  STUDENT@example.invalid ";
    await Promise.all([submit(), submit()]);
    assert.deepEqual(structuredClone(calls), kind === "signup"
      ? [[{ type: "signup", email: address, options: { emailRedirectTo: destination } }]]
      : [[address, { redirectTo: destination }]]);
    assert.match(get("#auth-email-message").textContent, /if /i);
    assert.equal(button().disabled, true);
    input.value = "another@example.invalid";
    input.fire("input");
    assert.equal(button().disabled, false);
    input.value = address;
    input.fire("input");
    advance(59_000);
    assert.equal(button().disabled, true);
    await submit();
    assert.equal(calls.length, 1);
    advance(1_000);
    assert.equal(button().disabled, false);
    await submit();
    assert.equal(calls.length, 2);
    renderEmailRequest(kind === "signup" ? "recovery" : "signup", address);
    assert.equal(button().disabled, false);
  });

  test(kind + " validates locally and recovers from service and network failures", async () => {
    let attempts = 0;
    const send = async () => {
      if (++attempts === 1) return { error: new Error("Service unavailable") };
      if (attempts === 2) throw new Error("Failed to fetch");
      return { error: { code: "user_not_found", message: "User does not exist" } };
    };
    const { get, button, renderEmailRequest, submit } = fixture({ resend: send, resetPasswordForEmail: send });
    renderEmailRequest(kind, "bad");
    await submit();
    assert.equal(attempts, 0);
    get("#auth-email-input").value = address;
    for (let i = 0; i < 2; ++i) {
      await submit();
      assert.ok(get("#auth-email-message").textContent);
      assert.equal(button().disabled, false);
    }
    await submit();
    assert.equal(attempts, 3);
    assert.match(get("#auth-email-message").textContent, /^If /);
  });
}

test("choosing a new password remains retryable after thrown and returned failures", async () => {
  let calls = 0;
  const { get, button, renderChooseNewPassword } = fixture({ async updateUser() {
    if (++calls === 1) throw new Error("Failed to fetch");
    return { error: new Error("Try a different password") };
  } });
  renderChooseNewPassword();
  get("#new-password").value = get("#confirm-password").value = "offline example";
  for (let i = 0; i < 2; ++i) {
    await get("#new-password-form").fire("submit");
    assert.ok(get("#new-password-message").textContent);
    assert.equal(button().disabled, false);
  }
  assert.equal(calls, 2);
});

test("form fillers and names containing links are rejected before an email is requested", async () => {
  const { get, change, calls, send } = registration();
  change("#school", "Independent participant");
  get("website").value = "filled by a form bot";
  await send();
  assert.equal(calls.length, 0);
  get("website").value = "";
  get("#full-name").value = "Visit https://example.invalid";
  await send();
  assert.equal(calls.length, 0);
  get("#full-name").value = "स्वाति";
  await send();
  assert.equal(calls.length, 1);
});
