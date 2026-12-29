'use strict';
// Run with Playwright and Chromium installed. CHROMIUM_PATH overrides the bundled browser.
// Every request is intercepted, including the Auth library. No live accounts or database.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const root = 'https://tree.invalid';
const localTree = __dirname + '/../tree-of-inquiry/index.html';
const testClient = `export function createClient(){
  const user={id:'fake'},session={user,access_token:'fixture'};
  return {
    auth:{getUser:async()=>({data:{user}}),getSession:async()=>({data:{session}}),onAuthStateChange(){}},
    from(){return {select(){return this},eq(){return this},maybeSingle:async()=>({
      data:{...user,display_name:'Test Mentor',role:'mentor',approved_at:'2026-12-21'}
    })}}
  }
}`;
const stamp = '2026-12-21T10:00:00Z';
const note = 'Read the <em>evidence</em> & compare “before” and “after”. #earlydraft';
const other = 'Confidential second opinion';
const fixture = (key, rev, status, comment, is_public, mine) =>
  ({key, rev, status, comment, is_public, mine, at:stamp, reviewer:'Test Mentor', origin:'mentor', version:1, edited_at:null});

async function run(browser, mobile) {
  const viewport = mobile ? {width:375, height:812} : {width:1440, height:900};
  const context = await browser.newContext({viewport, isMobile:mobile, hasTouch:mobile, reducedMotion:'reduce',serviceWorkers:'block'});
  const errors = [], events = [], writes = [], commentReads = [];
  const synopses = new Map(), synopsisWrites = [];
  const current = key => events.find(e=>e.key===key);
  await context.route('**/*', async route=>{
    const req = route.request(), url = new URL(req.url());
    const js = body => route.fulfill({body, contentType:'application/javascript', headers:{'access-control-allow-origin':'*'}});
    if (url.hostname==='esm.sh') return js(testClient);
    if (url.origin!==root) return route.abort();
    if (url.pathname==='/tree-of-inquiry/') return route.fulfill({path:localTree,contentType:'text/html'});
    if (url.pathname==='/portal/portal-config.js') return js('export const PORTAL_CONFIG={supabaseUrl:"'+root+'",supabaseAnonKey:"sb_publishable_fixture"};');
    if (!url.pathname.startsWith('/rest/v1/rpc/')) return route.abort();
    const name = url.pathname.split('/').pop(), args = req.postDataJSON();
    const json = data => route.fulfill({json:data});
    if (name==='flower_synopses') {
      const staff = req.headers().authorization==='Bearer fixture';
      if (args.p_staff!==staff) errors.push('Incorrect synopsis audience');
      return json([...synopses.values()].filter(s=>staff || current(s.key)?.status!=='rejected'));
    }
    if (name==='flower_statuses') {
      return json(events.filter(e=>current(e.key)===e && e.status!=='pending').map(e=>({
        key:e.key, status:e.status, rev:e.rev, origin:e.origin,
        reviewer:e.status==='accepted'?e.reviewer:null, at:e.status==='accepted'?e.at:null
      })));
    }
    if (name==='flower_comments') {
      commentReads.push(args.p_key);
      if(current(args.p_key)?.status==='rejected') return json([]);
      return json(events.filter(e=>e.key===args.p_key && e.status!=='rejected' && e.is_public && e.comment)
        .map(({reviewer,comment,at,edited_at})=>({reviewer,comment,at,edited_at})));
    }
    if (req.headers().authorization!=='Bearer fixture') {
      errors.push('Unauthenticated private request '+name);
      return route.fulfill({status:403,json:{code:'42501'}});
    }
    if (name==='flower_reviews') return json(events);
    if (name==='save_flower_synopsis') {
      synopsisWrites.push(args);
      const {p_key:key,p_summary:summary,p_expected:version}=args;
      if (version!==(synopses.get(key)?.version||0)) return route.fulfill({status:409,json:{code:'PT409'}});
      synopses.set(key,{key,summary,version:version+1});
      return json(synopses.get(key));
    }
    writes.push({name,args});
    const {p_key:key,p_comment:comment,p_public:publish} = args;
    if (name==='save_flower_review_v2' && args.p_expected===(current(key)?.rev||0)) {
      events.unshift(fixture(key,args.p_expected+1,args.p_status,comment,publish,true));
      return json(events[0]);
    }
    if (name==='edit_flower_comment') {
      const e = events.find(x=>x.key===key && x.rev===args.p_rev && x.mine);
      if (e && args.p_version===e.version) {
        Object.assign(e,{comment,is_public:publish,version:e.version+1,edited_at:stamp});
        return json(e);
      }
    }
    errors.push('Unexpected request '+name);
    return route.fulfill({status:409,json:{code:'PT409'}});
  });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  page.setDefaultNavigationTimeout(45000);
  page.on('pageerror',e=>errors.push(e.message));
  const get = sel => page.locator(sel);
  const click = sel => mobile ? get(sel).tap() : get(sel).click();
  const open = async staff => {
    await page.goto(root+'/tree-of-inquiry/'+(staff?'?review=1':''));
    await page.waitForSelector('#land:not([inert])');
    assert.equal(await page.evaluate(()=>staffMode),staff);
    assert.doesNotMatch(await get('#brand').textContent(), /Bhagalpur|India/i);
  };
  const fits = async () => assert(await get('#panel').evaluate(p=>p.scrollWidth<=p.clientWidth+1),'Panel overflows at '+viewport.width);
  const history = async () => {
    if (!await get('#reviewHistory').evaluate(el=>el.open)) await click('#reviewHistory > summary');
  };
  const waitSaved = async (rev, version) => {
    await page.waitForFunction(([n,v])=>!saving && historyRows.some(e=>e.key===selected.key && e.rev===n && e.version===v),[rev,version]);
    assert.deepEqual(errors,[]);
  };
  try {
    await open(true);
    const key = await get('#queueList .row').first().evaluate(b=>routeMap.get(b.dataset.act).key);
    if (mobile) await get('#queueList .row').first().tap();
    else await get('#queueList .row').first().click();
    const box = get('#reviewNote'), share = get('#publicNote');
    assert.equal(await share.isChecked(),false);
    await box.fill(note);
    const synopsis = get('#synopsisBody'), editor = get('#synopsisText'), dialog = get('#synopsisDialog');
    const original = await page.evaluate(()=>selected.summary);
    assert.equal(await synopsis.textContent(),original);
    await click('#editSynopsis');
    assert(await dialog.evaluate(d=>d.open && d.scrollWidth<=d.clientWidth+1 && d.getBoundingClientRect().width<=innerWidth));
    assert.equal(await editor.inputValue(),original);
    assert.equal(await editor.evaluate(n=>n.scrollTop),0);
    assert(await get('#saveSynopsis').isDisabled());
    await editor.fill('   ');
    assert(await get('#saveSynopsis').isDisabled());
    await editor.fill('Never publish this');
    await click('#cancelSynopsis');
    assert.equal(await synopsis.textContent(),original);
    assert.deepEqual(synopsisWrites,[]);
    await click('#editSynopsis');
    const revised = 'A clearer synopsis for a pending question.';
    await editor.fill(revised);
    await click('#saveSynopsis');
    await dialog.waitFor({state:'hidden'});
    assert.deepEqual(synopsisWrites,[{p_key:key,p_summary:revised,p_expected:0}]);
    assert.equal(await synopsis.textContent(),revised);
    assert.equal(await page.evaluate(()=>statusFor(selected)),'pending');
    assert.equal(await box.inputValue(),note);
    assert.deepEqual(writes,[]);
    // Another mentor saves first. Preserve our draft while showing the latest text.
    await click('#editSynopsis');
    assert.equal(await editor.inputValue(),revised);
    await editor.fill('Unsent changes');
    const latest = 'Another mentor’s newer synopsis.';
    synopses.set(key,{key,summary:latest,version:2});
    await click('#saveSynopsis');
    await get('#latestSynopsis').filter({hasText:latest}).waitFor();
    assert.equal(await editor.inputValue(),'Unsent changes');
    assert.equal(synopses.get(key).summary,latest);
    assert(await get('#saveSynopsis').isDisabled());
    await editor.fill('Merged text');
    await click('#saveSynopsis');
    await dialog.waitFor({state:'hidden'});
    assert.equal(synopses.get(key).version,3);
    assert.equal(await synopsis.textContent(),'Merged text');
    await click('#editSynopsis');
    await click('#originalSynopsis summary');
    await click('#useOriginal');
    assert.equal(await editor.inputValue(),original);
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    assert.equal(await synopsis.textContent(),'Merged text');
    assert.equal(await box.inputValue(),note);
    await click('#publicNote');
    await click('[data-act="choice-rejected"]');
    assert.equal(await share.isVisible(),false,'A rejection cannot publish a comment');
    await click('[data-act="choice-accepted"]');
    assert.equal(await share.isVisible(),true);
    assert.equal(await share.isChecked(),true,'Switching back to Accept preserves the original choice');
    await fits();
    await click('#sendReview');
    await waitSaved(1,1);
    assert.deepEqual(writes[0],{name:'save_flower_review_v2',args:{p_key:key,p_expected:0,p_comment:note,p_status:'accepted',p_public:true}});
    assert.equal(await share.isChecked(),false,'A new review must start private');
    await box.fill('For the team only');
    await click('[data-act="choice-accepted"]');
    await click('#sendReview');
    await waitSaved(2,1);
    assert.equal(writes[1].args.p_public,false);

    // Someone else with the SAME display name posts a later decision.
    const unrelated = await page.evaluate(k=>works.findLast(w=>w.key!==k).key,key);
    events.unshift(fixture(key,3,'rejected',other,false,false),fixture(unrelated,1,'rejected',other,false,false));
    await click('#queueBtn');
    await click('[data-act="refreshReviews"]');
    await page.waitForFunction(k=>decisions.get(k)?.rev===3,key);
    await click('[data-act="status-mine"]');
    assert.equal(await get('#queueList .row').count(),1,'Filter by account, including notes on older decisions');
    await get('#reviewSearch').fill('earlydraft');
    assert.equal(await get('#queueList .row').count(),1,'Search includes my older notes on the same flower');
    await get('#reviewSearch').fill('confidential second opinion');
    assert.equal(await get('#queueList .row').count(),0,'My comments excludes another account’s notes');
    await get('#reviewSearch').fill('');
    await click('#queueList .row');
    await history();
    assert.equal(await get('[data-edit-comment="3"]').count(),0);
    assert((await get('#reviewHistory').textContent()).includes(other));
    await click('[data-edit-comment="1"]');
    assert.equal(await box.inputValue(),note);
    assert.equal(await share.isChecked(),true);
    assert.equal((await get('#sendReview').innerText()).trim(),'Save changes');
    assert.equal(await get('[data-act="choice-accepted"]').isVisible(),false);
    assert.equal(await get('#sendReview').isDisabled(),true);
    await box.fill('discard this');
    await click('#cancelEdit');
    assert.equal(writes.length,2);
    await history();
    await click('[data-edit-comment="1"]');
    assert.equal(await box.inputValue(),note);
    await click('#publicNote');
    assert.equal(await get('#sendReview').isEnabled(),true,'Can change visibility without rewriting the note');
    await box.fill('Retracted');
    await click('#sendReview');
    await waitSaved(1,2);
    assert.deepEqual(writes[2],{name:'edit_flower_comment',args:{p_key:key,p_rev:1,p_version:1,p_public:false,p_comment:'Retracted'}});
    assert.equal(await page.evaluate(k=>decisions.get(k).rev,key),3);
    await history();
    await click('[data-edit-comment="2"]');
    assert.equal(await share.isChecked(),false);
    await box.fill(note);
    await click('#publicNote');
    await fits();
    await click('#sendReview');
    await waitSaved(2,2);
    assert.equal(events.filter(e=>e.key===key).length,3);
    assert.equal(current(key).status,'rejected');
    assert.equal(await page.evaluate(k=>decisions.get(k).status,key),'rejected');
    // Exercise both write paths with an older acceptance already marked public.
    await box.fill('This rejection is just for mentors');
    await click('#publicNote');
    await click('[data-act="choice-rejected"]');
    assert.equal(await share.isVisible(),false);
    await click('#sendReview');
    await waitSaved(4,1);
    assert.equal(writes.at(-1).args.p_public,false);
    await history();
    await click('[data-edit-comment="4"]');
    assert.equal(await share.isVisible(),false);
    await box.fill('A revised rejection note');
    await click('#sendReview');
    await waitSaved(4,2);
    assert.equal(writes.at(-1).args.p_public,false);
    assert.equal(current(key).comment,'A revised rejection note');

    const [live,quiet] = await page.evaluate(keys=>works.filter(w=>!keys.includes(w.key)).slice(0,2).map(w=>w.key),[key,unrelated]);
    events.push(fixture(live,1,'accepted',note,true,false),fixture(quiet,1,'accepted',other,false,false));
    await page.evaluate(async k=>{await refreshReviews(true);openWork(works.find(w=>w.key===k))},live);
    const publicText = 'Compare <em>both</em> places & ask what changed.';
    const writeCount = writes.length;
    await click('#editSynopsis');
    await editor.fill(publicText);
    await click('#saveSynopsis');
    await dialog.waitFor({state:'hidden'});
    assert.equal(await synopsis.textContent(),publicText);
    assert.equal(await synopsis.locator('em').count(),0);
    assert.equal(await page.evaluate(()=>statusFor(selected)),'accepted');
    assert.equal(writes.length,writeCount,'Saving the synopsis must leave reviews and comments alone');
    await open(false);
    // The original crown has two leaves above a blossom. The right-hand
    // leaf reaches highest at its tip, even though its centre sits lower.
    const crown = await page.evaluate(()=>{
      const top=profileLeaves[0],flower=works.reduce((a,b)=>a.y<b.y?a:b);
      return {
        original:leafPaint.length===17019 && top.entry===leafPaint[9705],
        correct:top.profile===patron && target(...xy(841.8,42.6),small)===top &&
          target(...xy(flower.x,flower.y),small)===flower,
        unique:new Set(profileLeaves.map(m=>m.entry)).size,
        names:new Set(profileLeaves.map(m=>m.profile.name)).size,
        point:xy(top.x,top.y)
      }
    });
    assert(crown.original,'Use the highest existing blade without adding foliage');
    assert(crown.correct,'The top leaf and the flower below must both be selectable');
    // No blanket gaps around the crown, fruit, wood, edges, or bottom branches.
    // Exercise the allocation directly so the assertions do not depend on luck.
    const coverage=await page.evaluate(()=>{
      const pool=profileLeaves.slice(),top=pool[0];
      const available=canopyLeaves.length===leafPaint.length-canopyStart &&
        canopyLeaves.every((m,i)=>m.entry===leafPaint[canopyStart+i]);
      const samples=[m=>m.l<10,m=>m.sz<.8,m=>m.y>845,m=>m.x<36,
        m=>m.entry!==top.entry&&hypot(m.x-top.x,m.y-top.y)<16,
        m=>fruits.some(f=>hypot(f.x-m.x,f.y-m.y)<18),
        m=>works.some(w=>hypot(w.x-m.x,w.y-m.y)<7)];
      const choices=samples.map(test=>{
        for(const m of canopyLeaves)if(test(m)){
          const leaf=exposedBlade(m);
          if(leaf)return leaf
        }
      });
      const check=leaf=>{
        if(!leaf)return false;
        focusObj(leaf,leaf.focus/base,false);
        const p=xy(leaf.x,leaf.y);
        return target(...p,false)===leaf&&target(...p,true)===leaf
      };
      const actual=pool.every(check);
      const sampled=choices.every(leaf=>{
        profileLeaves.splice(0,profileLeaves.length,leaf);
        return check(leaf)
      });
      profileLeaves.splice(0,profileLeaves.length,...pool);
      home();
      return available&&actual&&sampled
    });
    assert(coverage,'Every exposed blade can be a target, including small and crowded leaves');
    assert.equal(crown.unique,31);
    assert.equal(crown.names,crown.unique);
    if(mobile)await page.touchscreen.tap(...crown.point);
    else {
      await page.mouse.move(...crown.point);
      assert(await page.evaluate(()=>stage.style.cursor===antPointer && tip.hidden));
      await page.mouse.click(...crown.point);
    }
    assert.equal(await get('#inside h2').textContent(),'Prof. Dhiraj Tapan Kumar Dutta');
    await fits();
    const flowerPoint=await page.evaluate(()=>{
      const flower=works.reduce((a,b)=>a.y<b.y?a:b);
      if(target(...xy(834,42),small)===profileLeaves[0])throw Error('The left leaf is separate');
      return xy(flower.x,flower.y)
    });
    if(mobile)await page.touchscreen.tap(...flowerPoint);
    else await page.mouse.click(...flowerPoint);
    assert(await page.evaluate(()=>selected===works.reduce((a,b)=>a.y<b.y?a:b)),
      'The blossom below the patron should still open its question');
    // Sample transparent and opaque pixels using the source images themselves.
    const shapes=await page.evaluate(()=>{
      const s=base*scale;
      for(const obj of [works.reduce((a,b)=>a.y<b.y?a:b),...fruits]){
        const [x,y]=xy(obj.x,obj.y),fruit=obj.kind==='fruit';
        const d=fruit?fruitSize(obj,s):flowerDiameter(obj,s);
        const image=fruit?obj.silhouette:petalStamp(obj,d),{width:w,height:h}=image;
        const alpha=image.getContext('2d').getImageData(0,0,w,h).data;
        for(let j=1;j<h;j+=11)for(let i=1;i<w;i+=11){
          const a=alpha[4*(j*w+i)+3];
          if(a>0&&a<255)continue;
          const X=x+(i+.5-w/2)*d/h,Y=y+(j+.5-h/2)*d/h;
          if((target(X,Y,true)===obj)!==(a===255)||(target(X,Y,false)===obj)!==(a===255))return false
        }
      }
      return true
    });
    assert(shapes,'Only painted petals and fruit surfaces open their cards');
    const tested=await page.evaluate(()=>{
      const students=profileLeaves.filter(m=>m.profile.student);
      for(const leaf of students){
        profileCard(leaf);
        const link=inside.querySelector('[data-act]');
        if(inside.querySelector('img,.portraitPhoto')||!link||!fruits[leaf.profile.project]?.project||
           routeMap.get(link.dataset.act)!==fruits[leaf.profile.project])return false;
      }
      home();
      return students.length===10
    });
    assert(tested,'Student leaves have no photos and lead to completed projects');
    const coords = await page.evaluate(()=>xy(817,808));
    if (mobile) await page.touchscreen.tap(...coords);
    else {
      await page.mouse.move(...coords);
      await page.waitForSelector('#tip:not([hidden])');
      assert.equal(await get('#tip').textContent(),'Philosophy');
      await page.mouse.click(...coords);
    }
    assert.equal(await get('#inside h2').textContent(),'Philosophy');
    await page.evaluate(k=>openWork(works.find(w=>w.key===k)),live);
    assert.equal(await synopsis.textContent(),publicText);
    assert.equal(await synopsis.locator('em').count(),0);
    assert.equal(await get('#editSynopsis').count(),0);
    async function checkPublished() {
      await get('#inside .publicNotes').first().waitFor();
      const section = get('#inside .publicNotes').first();
      assert((await section.textContent()).includes(note),'Comment must be escaped as plain text');
      assert.equal(await section.locator('em').count(),0);
      assert.doesNotMatch(await get('#inside').textContent(), /Retracted|Confidential second opinion|For the team only/);
      assert.equal(await get('#reviewForm,[data-edit-comment]').count(),0);
      await fits();
    }
    await checkPublished();
    await click('#savePin');
    assert(await page.evaluate(()=>{
      const bee=beeSeats.find(b=>b.w.id===selected.id);
      if(!bee)return false;
      const {angle,size,x,y}=bee,r=size*.78;
      return target(x,y)===selected&&target(x+r*cos(angle),y+r*sin(angle))!==selected
    }),'A bee marks the pin without extending the flower target');
    await click('#savePin');
    assert.equal(await page.evaluate(()=>beeSeats.length),0);
    assert(await page.evaluate(()=>hanging.length===11&&hanging.every(f=>f.stalk[0][2].getTotalLength()>0)));

    const empty = page.waitForResponse(r=>r.url().endsWith('/flower_comments') && r.request().postDataJSON().p_key===quiet);
    await page.evaluate(k=>openWork(works.find(w=>w.key===k)),quiet);
    await (await empty).finished();
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    assert.equal(await get('#inside .publicNotes:visible').count(),0,'No heading for an empty list of public notes');
    await page.evaluate(k=>inspectGround(groundByKey.get(k)),key);
    await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    assert.equal((await get('#inside').textContent()).trim(),'A mentor has set this question aside.');
    assert.equal(await get('#inside .commentSlot,#inside .publicNotes,#reviewForm,#synopsisBody,#editSynopsis').count(),0);
    assert(!commentReads.includes(key),'Visitor view must never fetch notes for a fallen flower');
    assert(await page.evaluate(()=>visit&&visit.airY===visit.y&&!catCanvas.hidden),'The cat rests when motion is reduced');
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.waitForFunction(()=>!visit);
    assert(await page.evaluate(()=>{
      const b=drifts.find(d=>d===selected);
      if(!b)return false;
      const [x,y]=xy(b.x,b.y);
      sniffNear(x+4,y,null);
      if(!visit)return false;
      cancelAnimationFrame(catFrame);
      const at=t=>{visit.last=0;drawVisit(visit.start+t);cancelAnimationFrame(catFrame)};
      at(3500);
      const up=visit.airY<y-20&&target(visit.airX,visit.airY)===b;
      at(5610);
      const rested=visit.airY===y;
      leaveGround();at(6500);
      return up&&rested&&!visit&&catCanvas.hidden
    }),'Sniff lifts the same flower, which still opens and drops back into place');

    await fits();
    assert.deepEqual(errors,[]);
    console.log('PASS',viewport.width,'px. Synopsis editing and conflicts, opt-in, private default, author-only edits, cancellation, decision integrity, public notes, private fallen flowers, trunk and title.');
  } finally {await context.close();}
}

(async()=>{
  const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH});
  try {for(const mobile of [false,true]) await run(browser,mobile);}
  finally {await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
