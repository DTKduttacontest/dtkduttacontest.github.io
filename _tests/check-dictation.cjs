'use strict';
// Run against the standalone demonstration or the deployment candidate. No audio is captured.
const assert=require('node:assert/strict');
const html=require('node:fs').readFileSync(process.argv[2]||__dirname+'/../tree-of-inquiry/index.html','utf8');
const src=html.slice(html.indexOf('function bindReview(w)'),html.indexOf('function manualActions('));
assert(src.includes('function bindDictation(')&&!src.includes('confirm('));
assert(html.includes('if(document.hidden)stopVoice()'));
for(const id of ['reviewNote','speechNote','micLanguage','startVoice','micDraft','micPrivacy','deviceVoice','voiceBox','voiceField','dictate'])
 assert.equal(html.split('id="'+id+'"').length,2,id);
const setup=new Function('window','document','navigator','el','setTimeout','clearTimeout','PREVIEW',`
 const drafts=new Map(),backend={name:'Test'},staffMode=true,saving=false,eventFor=()=>null;
 ${src}
 bindReview({key:'test'});
 return {drafts,stopVoice,busy:()=>!!voice};
`);
const recognitionResult=(text,final=true)=>Object.assign([{transcript:text}],{isFinal:final});
function simulate(opts={}){
 const elements={},recList=[],events={},timers=new Map();
 let focused;
 function el(id){return elements[id]??={
  id,parentElement:{},value:'',hidden:id==='voiceBox',maxLength:2000,isConnected:true,textContent:'',
  classList:{toggle(){},remove(){}},setAttribute(k,v){this[k]=v},querySelector(){return el('label')},
  querySelectorAll(){return []},focus(){focused=id},setSelectionRange(a,b){this.range=[a,b]},
  scrollIntoView(){},dispatchEvent(ev){assert.equal(ev.type,'input');this.oninput()}
 }}
 class FakeService {
  constructor(){recList.push(this)}
  start(){this.started=true;if(opts.throws)throw Object.assign(new Error(),{name:opts.throws})}
  stop(){this.stopped=true}
  abort(){this.aborted=true}
 }
 const doc={hidden:false,featurePolicy:{allowsFeature:name=>!opts.blocked&&name==='microphone'}};
 const win={isSecureContext:true,origin:opts.opaque?'null':'https://preview.invalid',addEventListener(name,fn){events[name]=fn}};
 win.top=opts.embedded?{}:win;win.self=win;
 if(!opts.unsupported)win[opts.prefixed?'webkitSpeechRecognition':'SpeechRecognition']=FakeService;
 const nav={platform:opts.platform||'MacIntel',userAgent:opts.agent||'test'};
 const state=setup(win,doc,nav,el,(cb,ms)=>{timers.set(ms,cb);return ms},id=>timers.delete(id),html.includes('const PREVIEW=true;'));
 const form=el('reviewForm'),field=el('reviewNote'),status=el('speechNote'),toggle=el('dictate'),lang=el('micLanguage'),start=el('startVoice');
 field.value='Draft';field.oninput();form.choose('accepted');
 const save=el('sendReview');assert(!save.disabled);
 toggle.onclick();assert(!el('voiceBox').hidden);assert.equal(recList.length,0);
 function idle(){
  assert(!state.busy());assert(!save.disabled);assert(!lang.disabled);assert(!toggle.disabled);
  assert.equal(timers.size,0);assert.doesNotMatch(status.textContent,/Listening…/)
 }
 return {el,state,form,field,lang,toggle,save,events,timers,start,status,recList,idle,focus:()=>focused,
  run(){start.onclick();return recList.at(-1)}}
}
for(const opts of [{blocked:true,embedded:true},{opaque:true,embedded:true},{unsupported:true},{blocked:true,platform:'Win32'},{unsupported:true,agent:'Android'}]){
 const t=simulate(opts);assert.equal(t.focus(),'reviewNote');assert(t.start.hidden);assert(t.lang.hidden);assert.deepEqual(t.field.range,[5,5]);
 assert.match(t.status.textContent,opts.platform?/Windows/:opts.agent?/keyboard/:/Dictation/);t.idle()
}
console.log('Embedded restrictions, missing APIs and device dictation focus passed.');
for(const language of ['en-IN','hi-IN']){
 const t=simulate({prefixed:language==='hi-IN'});t.lang.value=language;t.lang.onchange();
 const r=t.run();assert(r.started);assert.equal(r.lang,language);assert(r.interimResults);
 assert(t.save.disabled&&t.lang.disabled);assert.match(t.status.textContent,/Waiting/);
 r.onstart();assert.match(t.status.textContent,/Listening/);
 const word=language==='hi-IN'?'अच्छा प्रश्न':'good question';
 r.onresult({results:[recognitionResult(word,false)]});assert.equal(t.field.value,'Draft');assert.equal(t.el('micDraft').textContent,word);
 const final=recognitionResult(word);
 r.onresult({results:[final]});r.onresult({results:[final]});assert.equal(t.field.value,'Draft '+word);
 t.toggle.onclick();assert(r.stopped);assert(t.save.disabled);
 r.onresult({results:[final,recognitionResult('!')]});r.onend();t.idle();
 assert.equal(t.field.value,'Draft '+word+'!');assert.equal(t.state.drafts.get('test').text,t.field.value);
 t.field.value='Edited';t.field.oninput();assert.equal(t.state.drafts.get('test').text,'Edited')
}
console.log('Simulated English and Hindi partials, final words, deduplication, manual stop and editing passed.');
for(const code of ['not-allowed','no-speech','audio-capture','network','language-not-supported','service-not-allowed','aborted']){
 const t=simulate();const r=t.run();r.onerror({error:code});t.idle();assert(r.aborted);
 assert(t.status.textContent.length>15);assert.equal(t.field.value,'Draft');assert(!t.el('deviceVoice').hidden);
 t.el('deviceVoice').onclick();assert.equal(t.focus(),'reviewNote');assert.equal(t.field.value,'Draft');
 t.start.onclick();assert.equal(t.recList.length,1);assert(!t.el('micPrivacy').hidden);
 const retry=t.run();retry.onstart();retry.onend();t.idle()
}
{
 const t=simulate({throws:'NotAllowedError'});t.run();t.idle();assert.match(t.status.textContent,/denied/)
}
{
 const t=simulate();const r=t.run();t.timers.get(18000)();assert(r.aborted);t.idle();
 const next=t.run();next.onstart();next.onresult({results:[recognitionResult('provisional',false)]});t.toggle.onclick();t.timers.get(4000)();t.idle();
 assert.equal(t.field.value,'Draft provisional');assert.match(t.status.textContent,/provisional/)
}
{
 const t=simulate();const r=t.run();r.onstart();r.onresult({results:[recognitionResult('word'.repeat(800))]});t.idle();
 assert.equal(t.field.value.length,2000);assert.match(t.status.textContent,/limit/);assert(r.aborted)
}
for(const event of ['pagehide','stopVoice','cancel']){
 const t=simulate();const r=t.run(),late=r.onresult;
 if(event==='cancel')t.toggle.onclick();
 else{r.onstart();if(event==='pagehide')t.events.pagehide();else t.state.stopVoice()}
 t.idle();assert(r.aborted);t.run();late({results:[recognitionResult('old comment')]});assert.equal(t.field.value,'Draft');t.state.stopVoice();t.idle()
}
console.log('Permission and speech failures, retry, timing out, cancellation, character limit, page changes, late events and Save recovery passed.');
