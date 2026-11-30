const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../portal/app.js'), 'utf8')
  .replace('import { PORTAL_CONFIG } from "./portal-config.js";', '')
  .replace(/initialize\(\);\s*$/, '')
  + '\nglobalThis.hooks={state,bootAuthenticated,renderLanding,renderStudentConsent,renderStudentApprovals,setClient: x=>supabase=x,setInvoke: x=>invokeFunction=x,replaceLoad: x=>loadDashboard=x,replaceConsent: x=>renderStudentConsent=x};';

const app = { innerHTML: '' };
const elements = new Map();
const document = {
  querySelector(selector) {
    if (selector === '#portal-app') return app;
    if (!elements.has(selector)) elements.set(selector, { addEventListener() {} });
    return elements.get(selector);
  },
  querySelectorAll() { return []; },
};
const context = vm.createContext({ document, console, TextDecoder, URL, Intl,
  PORTAL_CONFIG: { supabaseUrl:'https://example.supabase.co', supabaseAnonKey:'test', maxPdfBytes: 25*1024*1024 },
});
vm.runInContext(source, context);
const h = context.hooks;

(async () => {
  let profile;
  h.setClient({ auth: { getSession: async () => ({ data: { session: { user: { id:'one' } } } }) },
    from: () => ({ select() { return this; }, eq() { return this; }, maybeSingle: async () => ({ data: profile, error: null }) }) });
  let destination;
  h.replaceLoad(async () => { destination = 'dashboard'; });
  const actualConsent = h.renderStudentConsent;
  h.replaceConsent(async () => { destination = 'consent'; });
  for (const status of ['approved', 'legacy']) {
    profile = { id:'one', role:'student', class_level:8, consent_status:status };
    await h.bootAuthenticated(); assert.equal(destination, 'dashboard', status);
  }
  for (const status of ['pending', 'changes_requested', undefined]) {
    profile = { id:'one', role:'student', class_level:8, consent_status:status };
    await h.bootAuthenticated(); assert.equal(destination, 'consent', String(status));
  }
  for (const status of ['pending', 'changes_requested', 'approved', 'legacy', undefined]) {
    profile = { id:'one', role:'student', class_level:9, consent_status:status };
    await h.bootAuthenticated(); assert.equal(destination, 'dashboard', `Class 9: ${String(status)}`);
  }
  profile = { id:'one', role:'student', consent_status:'pending' };
  await h.bootAuthenticated(); assert.equal(destination, 'consent', 'missing class fails closed');
  profile = { id:'one', role:'mentor', consent_status:'pending' };
  await h.bootAuthenticated(); assert.equal(destination, 'dashboard', 'mentors are not gated');
  h.replaceConsent(actualConsent);

  h.state.authMode = 'sign-up';
  h.renderLanding();
  assert.match(app.innerHTML, /Class 8 students also submit a signed parent or guardian consent form/);

  h.setInvoke(async () => ({ data: { request: null } }));
  await actualConsent();
  assert.match(app.innerHTML, /Download consent form/);
  assert.match(app.innerHTML, /Submit for mentor review/);
  assert.match(app.innerHTML, /up to 10 MB/);
  h.setInvoke(async () => ({ data: { request: { status:'pending' } } }));
  await actualConsent();
  assert.match(app.innerHTML, /submitted/);
  assert.doesNotMatch(app.innerHTML, /id="consent-upload-form"/);
  h.setInvoke(async () => ({ data: { request: { status:'changes_requested', review_note:'<script>bad</script>' } } }));
  await actualConsent();
  assert.match(app.innerHTML, /&lt;script&gt;bad&lt;\/script&gt;/);
  assert.match(app.innerHTML, /id="consent-upload-form"/);

  h.setInvoke(async () => ({ data: { requests: [{ id:'abc', created_at:'2026-11-29', profile:{display_name:'Test Student', school:'School', class_level:8, section:'A'} }] } }));
  await h.renderStudentApprovals();
  assert.match(app.innerHTML, /Class 8 student approvals/);
  assert.match(app.innerHTML, /Test Student/);
  assert.match(app.innerHTML, /Review form/);
  console.log('Consent UI smoke checks passed.');
})().catch(error => { console.error(error); process.exitCode=1; });
