// Exercise the portal’s ES modules and event handlers with an offline DOM stub.
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import a from 'node:assert/strict';
import {mountStudio} from '../portal/workbook-studio.js';
import {books} from '../portal/workbook-calendar.js';
const slots=JSON.parse(readFileSync(new URL('../supabase/functions/workbook-studio/slots.json', import.meta.url),'utf8'));
const indexOf=title=>Object.keys(books).indexOf(title);
const files=n=>['Questionnaire','Completed questionnaire','Draft 1','Review 1','Draft 2','Review 2','Final draft','Final approval'].slice(0,n).map((label,i)=>({label,text:'Step '+i,at:Date.parse('2026-12-20T00:00:00Z')+i*86400000,changes:false,name:'doc-'+i+'.txt'}));
const history={id:'history-team',owner:'mentor',title:'History',i:11,mentor:'Reviewer One',topic:'Did the British divide and rule?',idea:'Compare two accounts of the partition of Bengal.',target:2,weeks:1,created:Date.parse('2026-12-20T00:00:00Z'),rev:1,files:files(1),reviewers:[],feedback:[]};
const physics={id:'physics-team',owner:'other',title:'Physics',i:0,mentor:'Reviewer Two',topic:'Properties of matter',idea:'Compare two liquids.',target:1,weeks:1,created:history.created,rev:0,files:[],reviewers:[],feedback:[]};
const slot=p=>{
 const [starts,ends,chapter]=slots[[p.title,p.i,p.weeks].join('|')];
 return {id:p.id,title:p.title,i:p.i,weeks:p.weeks,starts,ends,chapter,a:Date.parse(starts)/86400000,b:Date.parse(ends)/86400000};
};
async function setup(who='mentor',projects=structuredClone([history,physics]),{reviews=[],myAttachments=[],search="",task,onData}={}){
 const events=[], nodes={}, handles={},downloads=[], scrolls=[];
 const node=key=>nodes[key]??={innerHTML:'',textContent:'',value:'',dataset:{},hidden:true,disabled:false,id:key.slice(1),setAttribute(){},removeAttribute(){},select(){},focus(){},scrollIntoView(){scrolls.push(key)},setCustomValidity(){},reportValidity(){},querySelector:node,showModal(){this.open=true},close(){this.open=false}};
 const container={querySelector:()=>({querySelector:node,addEventListener:(key,handler)=>handles[key]=handler,querySelectorAll:()=>[],setAttribute(){},getBoundingClientRect:()=>({top:0})})};
 const request=async(action,q={})=>{
  if(action==='list')return structuredClone({items:projects.filter(p=>who==='admin'||p.owner===who),busy:projects.map(slot),mailReady:true,reviews,myAttachments});
  events.push({action,...q});
  if(action==='propose')return {id:'new-book'};
  if(action==='peerFeedback'){
   const r=reviews.find(r=>r.id===q.id&&r.rev===q.rev&&r.status==='approved'&&r.draft===q.draft);
   if(!r)throw new Error('Unavailable draft');
   r.sent.push({id:'outgoing',at:Date.now(),body:q.text,draft:q.draft,name:q.file?.name,canDelete:!!q.file});
   return {};
  }
  const p=projects.find(p=>p.id===q.id);
  if(action==='deleteUpload'){
   if(q.note){
    const at=myAttachments.findIndex(n=>n.project===q.id&&n.id===q.note);
    if(at<0)throw new Error('Unowned attachment');
    myAttachments.splice(at,1);
    for(const view of reviews.filter(r=>r.id===q.id)){
     const n=view.sent?.find(n=>n.id===q.note);
     if(n){n.name=null;n.canDelete=false;}
    }
   }else{
    if(p.rev!==q.rev||q.n!==p.files.length||!p.files[q.index]?.canDelete)throw new Error('Invalid file');
    if(q.index===q.n-1){
     p.files.pop();
     for(const n of p.feedback.filter(n=>n.draft===q.index))n.withdrawnDraft=true;
    }else Object.assign(p.files[q.index],{removed:true,canDelete:false});
    p.rev++;
   }
   return {reopened:!q.note&&q.index===q.n-1};
  }
  if(!p||p.owner!==who||q.n!==p.files.length||p.rev!==q.rev)throw new Error('Invalid edit version or owner');
  if(action==='edit'){
   const {id,n,rev,restart,...fields}=q;
   const candidate=slot({...p,...fields});
   if(projects.some(other=>other!==p&&(other.title===candidate.title||slot(other).a<=candidate.b&&candidate.a<=slot(other).b)))throw new Error('Conflict');
   Object.assign(p,fields);if(restart)p.files=[];
  }else if(action==='rewind'){ p.files=p.files.slice(0,q.keep);p.revisionNote=q.reason; }
  else if(action==='delete')projects.splice(projects.indexOf(p),1);
  else if(action==='submit')p.files.push({label:files(q.n+1)[q.n]?.label||'Updated',text:q.text,at:Date.now(),name:q.file?.name||'updated.txt',changes:false,canDelete:!!q.file});
  else throw new Error('Unsupported offline action '+action);
  ++p.rev;
  return {id:q.id};
 };
 const showTask=await mountStudio(container,{search,task,onData,profile:{id:who,role:who==='admin'?'admin':'mentor'},request,download:async(...args)=>downloads.push(args)});
 const get=k=>node('#dtk-'+k);
 const ui=()=>get('main').innerHTML;
 const click=dataset=>handles.click({target:{closest:()=>({type:'button',dataset})}});
 const choose=value=>handles.change({target:{name:'target',value:String(value)}});
 const change=(key,checked)=>handles.change({target:{id:'dtk-'+key,checked}});
 const fill=(key,value)=>{const target=get(key);target.value=value;return handles.input({target})};
 const submit=(key='form',dataset={})=>handles.submit({target:{id:'dtk-'+key,dataset},preventDefault(){}});
 const tile=title=>[...ui().matchAll(/<button[^>]*data-subject="(\d+)"[^>]*>.*?<\/button>/gs)].find(m=>+m[1]===indexOf(title))?.[0]??'';
 const picker=(i,w)=>[...ui().matchAll(/<button[^>]*data-index="(\d+)" data-weeks="(\d+)"[^>]*>.*?<\/button>/gs)].find(m=>+m[1]===i&&+m[2]===w)?.[0]??'';
 const dialog=get('file-dialog');
 const answer=confirm=>dialog.onclick?.({stopPropagation(){},target:{closest:()=>({dataset:!confirm?{cancelFile:''}:dialog.innerHTML.includes('data-send-file')?{sendFile:''}:{confirmFile:''}})}});
 const attach=file=>{
  const target=get('upload');
  target.files=file?[file]:[];
  return handles.change({target});
 };
 const sendReview=(review,text,file)=>handles.submit({preventDefault(){},target:{
  dataset:{review},querySelector:sel=>sel==='textarea'?{value:text}:{files:file?[file]:[]}
 }});
 const pick=value=>handles.change({target:{id:'dtk-picker',value}});
 return {showTask,get,ui,click,choose,scrolls,fill,submit,change,events,tile,picker,projects,dialog,answer,pick,downloads,attach,sendReview};
}
test('proposer controls, reviewed documents and subject locks follow the saved version',async()=>{
const a1=await setup();
a.match(a1.ui(),/data-edit/);
await a1.click({edit:''});
a.equal(a1.get('topic').value,history.topic);
a.equal(a1.get('idea').value,history.idea);
a.match(a1.ui(),/name="target" value="2" required checked/);
a.match(a1.picker(11,1),/aria-pressed="true"/);
a.doesNotMatch(a1.picker(11,2),/disabled/);
await a1.click({index:'11',weeks:'2'});
a.match(a1.picker(11,2),/aria-pressed="true"/);
a1.choose(4);a1.fill('topic','Why was Bengal partitioned?');
await a1.submit();
a.deepEqual(a1.events.at(-1),{action:'edit',id:'history-team',n:1,rev:1,title:'History',i:11,weeks:2,topic:'Why was Bengal partitioned?',idea:history.idea,target:4,restart:false});
a.equal(a1.projects[0].files.length,1);
await a1.click({undo:'0'});
a.match(a1.ui(),/dtk-reason/);
a1.fill('reason','Change source <test>');await a1.click({ownerConfirm:''});
a.deepEqual(a1.events.at(-1),{action:'rewind',id:'history-team',n:1,rev:2,keep:0,reason:'Change source <test>'});
a.equal(a1.projects[0].files.length,0);a.equal(a1.projects[0].weeks,2);
const admin=await setup('admin',a1.projects);
a.match(admin.ui(),/Change source &lt;test&gt;/);a.doesNotMatch(admin.ui(),/data-edit|<test>/);
await a1.click({new:''});
for(const key of ['Physics','History']){const button=a1.tile(key);if(button)a.match(button,/disabled/)};
a.match(a1.tile('Biology'),/Biology/);
a.doesNotMatch(a1.tile('Biology'),/disabled/);
await a1.click({subject:String(indexOf('Biology'))});
a.equal(a1.get('year').hidden,false);
for(const [w,end] of [[1,18],[2,25]]){
 const btn=a1.picker(2,w);
 a.match(btn,/Reproduction in Humans/);a.match(btn,/12/);a.match(btn,new RegExp(end+' Jul'));
 a.doesNotMatch(btn,/disabled/);a.match(a1.picker(0,w),/disabled/);
}
const legend=a1.get('key').innerHTML+a1.get('days').innerHTML;
a.match(legend,/History/);a.match(legend,/Physics/);
await a1.click({index:'2',weeks:'2'});
a.match(a1.ui(),/12 Jul.*25 Jul|12.*25 Jul/);
await a1.click({backWork:''});
await a1.click({pane:'files'});
await a1.click({withdraw:''});await a1.click({cancel:''});a.equal(a1.events.length,2);
await a1.click({withdraw:''});await a1.click({ownerConfirm:''});a.equal(a1.events.at(-1).action,'delete');
a.match(a1.tile('History'),/History/);a.doesNotMatch(a1.tile('History'),/disabled/);
const b=await setup();await b.click({edit:''});b.projects[0].rev++;await b.click({refresh:''});
a.match(b.get('notify').textContent,/changed while/);
const c=await setup('mentor',structuredClone([{...history,files:files(8)}]));
await c.click({pane:'files'});
a.match(c.get('more').innerHTML,/Reopen completed questionnaire/);
await c.click({undo:'1'});a.match(c.get('more').innerHTML,/later drafts/);await c.click({ownerConfirm:''});
await c.click({pane:'task'});
a.equal(c.projects[0].files.length,1);a.match(c.ui(),/Step 1/);
c.fill('response','Updated');await c.submit('send',{id:'history-team',index:'1'});
a.equal(c.projects[0].files[1].text,'Updated');
});
test('the subject picker keeps English Grammar and lists all nine Chemistry chapters in textbook order',async()=>{
 const w=await setup('mentor',[]);
 a.match(w.tile('English Grammar'),/English Grammar/);
 a.match(w.tile('Chemistry'),/Chemistry.*9 chapters/);
 a.doesNotMatch(w.ui(),/General Knowledge|Hindi Grammar/);
 await w.click({subject:String(indexOf('Chemistry'))});
 const rows=()=>[...w.ui().matchAll(/<strong>(\d+\. [^<]+)<\/strong><small>Class dates · .*? · pp\. ([\d–]+)<\/small>/g)].map(m=>m.slice(1));
 a.deepEqual(rows(),[
  ['1. Matter','1–14'],
  ['2. Physical and Chemical Changes','15–23'],
  ['3. Elements, Compounds and Mixtures','24–45'],
  ['4. Atomic Structure','46–65'],
  ['5. Language of Chemistry','66–82'],
  ['6. Chemical Reactions','83–106'],
  ['7. Hydrogen','107–121'],
  ['8. Water','122–144']
 ]);
 await w.click({page:'1'});
 a.deepEqual(rows(),[['9. Carbon and Its Compounds','145–177']]);
 await w.click({page:'0'});
 await w.click({index:'0',weeks:'1'});
 a.match(w.ui(),/Chemistry · Chapter 1/);
 a.match(w.ui(),/Matter<\/strong> · pp\. 1–14/);
});
test('chapter list and legend match the shared calendar and all server slots',async()=>{
const empty=await setup('viewer',[]);
let inspected=0,valid=0;
const colours=new Set();
for(const [title,chapters] of Object.entries(books)){
 const btn=empty.tile(title);
 a.ok(btn,title+' subject tile');
 const colour=btn.match(/--accent-book:([^"]*)/)[1];
 a.ok(!colours.has(colour));colours.add(colour);
 await empty.click({subject:String(indexOf(title))});
 for(let page=0;page<Math.ceil(chapters.length/8);page++){
  if(page)await empty.click({page:String(page)});
  if(title==='Biology'&&!page){
    a.match(empty.ui(),/Starts on p. 29/);
    a.match(empty.ui(),/Pages unconfirmed/);
    a.match(empty.ui(),/pp. 15–28/);
  }
  if(title==='English Grammar'&&page===2)a.match(empty.ui(),/Starts on p. 132/);
  if(title==='History'&&page===1)a.match(empty.ui(),/Starts on p. 95/);
  const indices=[...empty.ui().matchAll(/data-index="(\d+)" data-weeks="1"/g)].map(m=>+m[1]);
  a.equal(indices.length,Math.min(chapters.length-page*8,8));
  for(const i of indices)for(const weeks of [1,2]){
   const id=[title,i,weeks].join('|');
   const choice=empty.picker(i,weeks),available=!!slots[id];
   a.ok(choice,id);
   a.equal(choice.includes('disabled'),!available,id);
   if(available){valid++;for(const d of slots[id].slice(0,2)){
     const day=Number(d.slice(-2));
     const month=new Date(d+'T00:00:00Z').toLocaleDateString('en-GB',{month:'short',timeZone:'UTC'});
     a.ok(choice.includes(day+'')&&choice.includes(month),id+' '+choice+' '+d);
   }}
   inspected++;
  }
 }
 await empty.click({back:'0'});
}
a.equal(inspected,338);a.equal(valid,Object.keys(slots).length);
a.equal(colours.size,11);
const alert=await setup();
await alert.click({new:''});await alert.click({subject:'0'});await alert.click({index:'2',weeks:'2'});
a.match(alert.get('key').innerHTML,/Your choice · Biology · Ch. 3 · 12–25 Jul/);
for(const title of ['Physics','Biology','History']){
 const card=alert.get('key').innerHTML.split('</span>').find(s=>s.includes(title));
 const colour=card.match(/--subject-colour:([^;]+)/)[1];
 a.ok(colours.has(colour));
 const swatch=alert.get('ruler').innerHTML.split('</span>').find(s=>s.includes(title));
 a.ok(swatch.includes(colour),title);
}
alert.projects.push({...physics,id:'biology',title:'Biology',i:2});
await alert.click({refresh:''});
a.match(alert.get('notify').textContent,/reserved this subject/i);a.match(alert.tile('Biology'),/disabled/);
});
const upload=(doc,name)=>Object.assign(doc,{name,text:'',canDelete:true});
test('same filename on two projects: cancel or delete just the Physics review, leaving History intact',async()=>{
 const projects=structuredClone([physics,history]);
 for(const p of projects){
  p.owner='mentor';p.files=files(4);
  upload(p.files[3],'Review "A" <copy>.docx');
 }
 const savedHistory=structuredClone(projects[1]);
 const w=await setup('mentor',projects);
 const id=physics.id;
 a.doesNotMatch(w.ui(),/Delete proposal|Start over/);
 a.match(w.ui(),/data-delete-upload="3"/);
 await w.click({pane:'files'});
 const panel=w.get('more').innerHTML;
 a.match(panel,/<details\s*><summary>Manage proposal<\/summary>/);
 a.equal((panel.match(/Delete proposal/g)||[]).length,1);
 a.match(panel,/data-delete-upload="3"/);
 a.doesNotMatch(panel,/data-delete-upload="[012]"/);
 await w.click({project:history.id,deleteUpload:'3'});
 await w.click({project:id,deleteUpload:'2'});
 a.ok(!w.dialog.open);
 const target={project:id,deleteUpload:'3'};
 await w.click(target);
 a.ok(w.dialog.open);
 a.match(w.dialog.innerHTML,/Physics · Review 1/);
 a.match(w.dialog.innerHTML,/Review &quot;A&quot; &lt;copy&gt;.docx/);
 a.doesNotMatch(w.dialog.innerHTML,/History|<copy>/);
 await w.answer(false);
 await w.answer(true);
 a.equal(w.events.length,0);
 a.equal(w.dialog.open,false);
 await w.click(target);await w.answer(true);
 await w.answer(true);
 a.deepEqual(w.events,[{action:'deleteUpload',id,n:4,rev:0,index:3}]);
 a.deepEqual(projects[1],savedHistory);
 a.equal(projects[0].files.length,3);
 a.equal(projects[0].weeks,1);
 a.match(w.ui(),/data-pane="task" aria-pressed="true"/);
 a.match(w.ui(),/Submit first review/);
});

test('admin can withdraw own earlier upload without leaving a download, filename or attachment in prompts',async()=>{
 const p=structuredClone({...history,files:files(4)});
 upload(p.files[2],'original-secret.docx');
 const w=await setup('admin',[p]);
 await w.click({pane:'files'});
 a.equal((w.get('more').innerHTML.match(/Manage proposal/g)||[]).length,1);
 await w.click({project:p.id,deleteUpload:'2'});
 a.match(w.dialog.innerHTML,/File withdrawn/);
 await w.answer(true);
 a.equal(p.files.length,4);
 a.deepEqual(w.events,[{action:'deleteUpload',id:p.id,n:4,rev:1,index:2}]);
 await w.click({pane:'files'});
 a.match(w.get('more').innerHTML,/File withdrawn/);
 a.doesNotMatch(w.get('more').innerHTML,/original-secret|data-delete-upload="2"|data-download="2"/);
 await w.click({download:'2'});
 a.equal(w.downloads.length,0);
 await w.click({pane:'task'});
 a.doesNotMatch(w.ui(),/original-secret|data-delete-upload="2"|data-download="2"/);
});

test('withdrawing the latest draft reopens its stage and labels feedback on the withdrawn copy',async()=>{
 const p=structuredClone({...history,files:files(3),feedback:[{id:'feedback',draft:2,by:'Peer',body:'Review only',at:history.created}]});
 upload(p.files[2],'DraftOne.docx');
 const w=await setup('admin',[p]);
 await w.click({project:p.id,deleteUpload:'2'});
 await w.answer(true);
 a.equal(p.files.length,2);
 a.equal(p.feedback.length,1);
 await w.click({pane:'task'});
 a.match(w.ui(),/Send draft 1 for review/);
 a.match(w.ui(),/Draft 1 \(withdrawn copy\)/);
});

test('reviewers can remove only their own attachments, including after the review has closed',async()=>{
 const review={...slot(history),rev:1,status:'approved',topic:history.topic,draft:null,withdrawnDraft:true,
  sent:[{id:'note1',draft:2,withdrawnDraft:true,name:'markup.pdf',canDelete:true,body:'Keep this comment',at:history.created}]};
 const myAttachments=[
  {id:'note1',project:history.id,title:'History',chapter:review.chapter,draft:2,name:'markup.pdf',at:history.created,hasBody:true},
  {id:'note2',project:physics.id,title:'Physics',chapter:'Matter',draft:4,name:'markup.pdf',at:history.created,hasBody:false}];
 const w=await setup('peer',[],{reviews:[review],myAttachments});
 await w.click({browse:''});
 a.match(w.ui(),/My review uploads \(2\)/);
 a.match(w.ui(),/The draft was withdrawn/);
 a.doesNotMatch(w.ui(),/data-peer="draft"/);
 await w.click({project:physics.id,deleteNote:'note1'});
 a.ok(!w.dialog.open);
 await w.click({project:physics.id,deleteNote:'note2'});
 a.match(w.dialog.innerHTML,/Physics · Peer feedback on Draft 2/);
 a.match(w.dialog.innerHTML,/markup.pdf/);
 await w.answer(true);
 a.match(w.ui(),/My review uploads \(1\)/);
 await w.click({project:history.id,deleteNote:'note1'});
 a.match(w.dialog.innerHTML,/written feedback will stay/);
 await w.answer(true);
 a.deepEqual(w.events,[{action:'deleteUpload',id:physics.id,note:'note2'},{action:'deleteUpload',id:history.id,note:'note1'}]);
 a.doesNotMatch(w.ui(),/data-delete-note|markup.pdf/);
 a.match(w.ui(),/Keep this comment/);
});

test('book buttons and compact picker isolate drafts and reset to Current task without exposing management',async()=>{
 const projects=structuredClone([history,{...physics,owner:'mentor',files:files(3),topic:'Force & <motion>'}]);
 const w=await setup('mentor',projects);
 const side=()=>w.get('library').innerHTML;
 const active=(id,pane)=>{
  a.equal(w.get('space').dataset.layout,'book');
  a.equal(w.get('library').hidden,false);
  a.ok(side().includes('data-book="'+id+'" aria-pressed="true"'));
  a.ok(side().includes('value="'+id+'" selected'));
  a.ok(w.ui().includes('data-pane="'+pane+'" aria-pressed="true"'));
  a.equal(w.get('more').hidden,pane!=='files');
  a.equal(w.get('year').hidden,pane!=='schedule');
  a.doesNotMatch(w.ui(),/Delete proposal|Start over/);
 };
 active(history.id,'task');
 a.match(side(),/Force &amp; &lt;motion&gt;/);
 a.doesNotMatch(side(),/<motion>/);
 await w.click({pane:'files'});
 active(history.id,'files');
 a.match(w.get('more').innerHTML,/doc-0.txt/);
 a.doesNotMatch(w.ui(),/dtk-send|Mentor deadlines/);
 await w.click({withdraw:''});
 a.match(w.get('more').innerHTML,/Delete this proposal/);
 await w.click({pane:'schedule'});
 active(history.id,'schedule');
 a.equal(w.get('more').innerHTML,'');
 a.match(w.ui(),/Student dates/);a.match(w.ui(),/Mentor deadlines/);
 a.match(w.get('key').innerHTML,/History/);
 await w.click({book:physics.id});
 active(physics.id,'task');
 await w.click({ownerConfirm:''}); // Previous book's pending destructive action was dismissed.
 a.equal(w.events.length,0);
 a.match(w.ui(),/Force &amp; &lt;motion&gt;/);
 w.fill('response','This answer belongs to Physics');
 await w.click({pane:'schedule'});
 await w.pick(history.id);
 active(history.id,'task');
 a.doesNotMatch(w.ui(),/belongs to Physics/);
 await w.pick(physics.id);
 active(physics.id,'task');
 a.match(w.ui(),/This answer belongs to Physics/);
 await w.click({browse:''});
 a.equal(w.get('library').hidden,true);a.equal(w.get('space').dataset.layout,'single');
 await w.click({role:'mentor'});
 active(physics.id,'task');
 a.equal(w.events.length,0);
});

test('mentor file submission requires confirmation for the selected subject, chapter and filename',async()=>{
 const projects=structuredClone([{...physics,owner:'mentor',files:files(3)},history]);
 const w=await setup('mentor',projects);
 const form={id:physics.id,index:'3'};
 const file=new File(['mock review'],'Notes <review> & 1.pdf');
 await w.click({mode:''});
 w.attach(new File(['wrong type'],'notes.exe'));
 await w.submit('send',form);
 a.match(w.get('file-error').textContent,/supported document/);
 a.ok(!w.dialog.open);
 w.attach(file);
 await w.submit('send',{...form,id:history.id});
 a.ok(!w.dialog.open);
 await w.submit('send',form);
 a.equal(w.dialog.open,true);
 a.equal(w.events.length,0);
 a.match(w.dialog.innerHTML,/Upload to Physics/);
 a.match(w.dialog.innerHTML,/Matter/);
 a.match(w.dialog.innerHTML,/Notes &lt;review&gt; &amp; 1.pdf/);
 a.doesNotMatch(w.dialog.innerHTML,/History|<review>|data-confirm-file/);
 await w.answer(false);await w.answer(true);
 a.equal(w.events.length,0);
 await w.click({book:history.id});
 a.doesNotMatch(w.ui(),/Notes &lt;review&gt;/);
 await w.click({book:physics.id});
 a.match(w.ui(),/Notes &lt;review&gt;/);
 w.get('upload').files=[]; // Re-rendered native file fields are empty.
 await w.submit('send',form);
 await w.answer(true);await w.answer(true);
 a.deepEqual(w.events,[{action:'submit',id:physics.id,n:3,rev:0,text:'',changes:false,file}]);
 a.equal(projects[1].files.length,1);
 a.match(w.ui(),/Your latest upload/);
 a.match(w.ui(),/data-delete-upload="3"/);
});

test('peer upload confirmation names the destination, cancels safely and submits once to its own draft',async()=>{
 const reviews=[history,physics].map(p=>({...slot(p),rev:p.rev,status:'approved',topic:p.topic,draft:2,sent:[]}));
 const w=await setup('peer',[],{reviews});
 await w.click({browse:''});
 const file=new File(['mock annotation'],'review.pdf');
 await w.sendReview(history.id,'Annotated',file);
 a.equal(w.dialog.open,true);
 a.equal(w.events.length,0);
 a.match(w.dialog.innerHTML,/Upload to History/);
 a.ok(w.dialog.innerHTML.includes(reviews[0].chapter));
 a.match(w.dialog.innerHTML,/review.pdf/);
 await w.answer(false);
 await w.sendReview(physics.id,'Written comment only');
 a.equal(w.dialog.open,false);
 a.equal(w.events.length,1);
 a.equal(w.events[0].id,physics.id);
 a.equal(w.events[0].file,undefined);
 await w.sendReview(history.id,'Annotated',file);
 await w.answer(true);await w.answer(true);
 a.equal(w.events.length,2);
 a.deepEqual(w.events[1],{action:'peerFeedback',id:history.id,draft:2,rev:history.rev,text:'Annotated',file});
 a.match(w.ui(),/Feedback|feedback/);
});

test('a peer email opens only the approved workbook, including a blank questionnaire at index zero',async()=>{
 const id='4f7ac375-00b7-4117-8840-2549adf64dce';
 const review={...slot(physics),id,rev:1,status:'approved',topic:physics.topic,draft:0,due:Date.parse('2027-01-25T15:00:00Z'),sent:[]};
 const search='?workbook=studio&review='+id;
 const w=await setup('peer',[],{reviews:[review],search});
 a.match(w.ui(),/Download Questionnaire/);
 a.match(w.ui(),/Friday at 5 pm EST/);
 a.match(w.ui(),/Only the owner/);
 a.match(w.ui(),/data-review="/);
 a.doesNotMatch(w.ui(),/Completed questionnaire|Submit answers|data-owner-confirm|Corrected final draft/);
 a.deepEqual(w.scrolls,['#dtk-review-'+id]);
 await w.click({project:id,peer:'draft'});
 a.deepEqual(w.downloads,[[id,0,undefined]]);
 await w.sendReview(id,'Could the owner clarify the units?');
 a.deepEqual(w.events,[{action:'peerFeedback',id,draft:0,rev:1,text:'Could the owner clarify the units?',file:undefined}]);
 a.match(w.ui(),/You · Questionnaire/);
 a.match(w.ui(),/Add more feedback/);
 await w.click({role:'mentor'});
 await w.click({refresh:''});
 a.doesNotMatch(w.ui(),/Download Questionnaire/);
 a.equal(w.scrolls.length,1);
 for(const status of ['pending','declined','removed']){
   const blocked=await setup('peer',[],{reviews:[{...review,status}],search});
   a.doesNotMatch(blocked.ui(),/Download Questionnaire|data-review=/);
   a.equal(blocked.scrolls.length,0);
 }
 const closed=await setup('peer',[],{reviews:[{...review,draft:null,due:null}],search});
 a.doesNotMatch(closed.ui(),/data-peer="draft"|data-review=/);
});

test('message history identifies a peer by display name and escapes it',async()=>{
 const common={turn:1,kind:'Ready',status:'Sent',at:history.created};
 const w=await setup('admin',[{...history,messages:[
   {...common,key:'mail-owner'},
   {...common,key:'mail-peer',recipient:'Meena <Reviewer>'}
 ]}]);
 await w.click({pane:'files'});
 const panel=w.get('more').innerHTML;
 a.match(panel,/Meena &lt;Reviewer&gt;/);
 a.doesNotMatch(panel,/<Reviewer>|undefined/);
});

test('bell opens the specified designer or preparation task in the right mode and preserves an unsent review',async()=>{
 const projects=structuredClone([physics,{...history,owner:'admin',files:files(5)}]);
 const designer={kind:'designer',project:history.id,turn:5,rev:1};
 const w=await setup('admin',projects,{task:designer});
 a.match(w.ui(),/Review draft 2/);
 a.match(w.ui(),/data-id="history-team"/);
 a.deepEqual(w.scrolls,['#dtk-main']);
 w.fill('response','This belongs to History only.');
 await w.click({pane:'schedule'});
 const prepare={kind:'prepare',project:physics.id,turn:0,rev:0};
 a.equal(await w.showTask(prepare),true);
 a.match(w.ui(),/Prepare the questionnaire/);
 a.match(w.ui(),/data-id="physics-team"/);
 a.doesNotMatch(w.ui(),/This belongs to History/);
 a.equal(await w.showTask(designer),true);
 a.match(w.ui(),/This belongs to History only/);
 a.equal(w.events.length,0);
});

test('bell targets the pending applicant without approving them and refuses stale or unauthorized actions',async()=>{
 const member={id:'requested',name:'Second peer',revision:'today',status:'pending'};
 const projects=structuredClone([{...history,reviewers:[{...member,id:'first'},member]},physics]);
 const task={project:history.id,kind:'request',reviewer:member.id,revision:member.revision,rev:1};
 const w=await setup('mentor',projects,{task});
 a.match(w.ui(),/dtk-team" open/);
 a.match(w.ui(),/dtk-request-requested/);
 a.deepEqual(w.scrolls,['#dtk-request-requested']);
 projects[0].reviewers[1].status='approved';
 for(const stale of [task,{...task,reviewer:'first',revision:'yesterday'},
  {project:physics.id,kind:'prepare'}, {project:history.id,kind:'designer',turn:3},
  {project:history.id,kind:'designer',turn:1,rev:0}]){
  a.equal(await w.showTask(stale),false);
  a.match(w.ui(),/no longer pending/);
  a.doesNotMatch(w.ui(),/data-id=|data-decision|data-approve|data-edit/);
 }
 a.equal(w.events.length,0);
 await w.click({refresh:''});
 a.match(w.ui(),/Complete your questionnaire/);
 const unrelated=await setup('admin',projects,{task:{...task,reviewer:'first'}});
 a.match(unrelated.ui(),/no longer pending/);
 a.doesNotMatch(unrelated.ui(),/Prepare the questionnaire|data-edit/);
});

test('bell refreshes the full list after feedback and never retargets a closed or replaced peer task',async()=>{
 const reviews=[physics,history].map(p=>({...slot(p),rev:p.rev,status:'approved',topic:p.topic,draft:0,due:Date.now(),sent:[]}));
 const snapshots=[];
 const task={kind:'peer',project:history.id,turn:1,rev:1};
 const w=await setup('peer',[],{reviews,task,onData:data=>snapshots.push(data),search:'?workbook=studio&review='+physics.id});
 a.deepEqual(w.scrolls,['#dtk-review-history-team']);
 a.equal(snapshots.length,1);
 a.equal(snapshots[0].reviews[1].sent.length,0);
 a.equal(snapshots[0].mailReady,true);
 await w.sendReview(history.id,'Rephrase the question?');
 a.equal(snapshots.length,2);
 a.equal(snapshots[1].reviews[1].sent.length,1);
 a.equal(await w.showTask(task),false);
 a.match(w.ui(),/no longer pending/);
 a.doesNotMatch(w.ui(),/data-review=|data-peer=/);
 reviews[1].sent[0].withdrawnDraft=true;
 reviews[1].rev++;
 a.equal(await w.showTask(task),false);
 a.equal(await w.showTask({...task,rev:2}),true);
 a.match(w.ui(),/Download Questionnaire/);
 reviews[1].due=null;
 a.equal(await w.showTask({...task,rev:2}),false);
 reviews[1].due=Date.now();
 reviews[1].status='removed';
 a.equal(await w.showTask({...task,rev:2}),false);
 a.equal(w.events.length,1);
});

test('cancelling a task switch keeps proposal edits',async t=>{
 const w=await setup();
 const prev=globalThis.confirm;
 t.after(()=>{if(prev===undefined)delete globalThis.confirm;else globalThis.confirm=prev;});
 await w.click({edit:''});
 w.fill('topic','Unsaved topic');
 globalThis.confirm=()=>false;
 const task={kind:'designer',project:history.id,turn:1};
 a.equal(await w.showTask(task),false);
 a.equal(w.get('topic').value,'Unsaved topic');
 globalThis.confirm=()=>true;
 a.equal(await w.showTask(task),true);
 a.match(w.ui(),/Complete your questionnaire/);
 a.equal(w.events.length,0);
});

test('the same teaching guidance appears once in preview, copy and manual copy without editing the proposal',async t=>{
 const original=Object.getOwnPropertyDescriptor(globalThis,'navigator');
 t.after(()=>{if(original)Object.defineProperty(globalThis,'navigator',original);else delete globalThis.navigator});
 const clipboard={};
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{clipboard}});
 for(const n of [0,2,4,6,8]){
  const p=structuredClone({...history,files:files(n),idea:'A letter & a report <compare> "custom"\nWhich came first?',revisionNote:'Keep the Banaras comparison.'});
  if(n===8)p.files[7].changes=true;
  const before=structuredClone(p);
  const w=await setup('admin',[p]);
  let copied;
  clipboard.writeText=async text=>{copied=text};
  await w.click({copy:String(n)});
  a.equal(w.get('copied-'+n).textContent,'Prompt copied.');
  const escaped=copied.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  a.ok(w.ui().includes(escaped),'preview matches copied text at step '+n);
  a.equal(copied.split('Use the D.T.K. Class 8 format.').length,2);
  a.equal(copied.split(JSON.stringify(p.idea)).length,2);
  a.match(copied,/Before asking for an interpretation/);
  a.match(copied,/intent from outcome/);
  a.doesNotMatch(copied,/shared inputs|Reviewer One/);
  if(!n){
   a.match(copied,/Keep the Banaras comparison/);
   a.match(copied,/Produce only the questionnaire/);
   a.match(copied,/There is no minimum/);
  }else{
   a.match(copied,/Completed questionnaire/);
   a.match(copied,/Step 1/);
   a.match(copied,/separate review note/);
   if(n>2)a.match(copied,/Preserve approved material/);
  }
  clipboard.writeText=async()=>{throw new Error('Unavailable')};
  await w.click({copy:String(n)});
  a.equal(w.get('clipboard-'+n).value,copied);
  a.equal(w.get('clipboard-'+n).hidden,false);
  a.deepEqual(p,before);
  a.deepEqual(w.events,[]);
 }
});

test('a short idea gets the relevant discipline in both prompts without importing an example workbook',async()=>{
 for(const [base,rule] of [
  [physics,/without assuming the rule under test/],
  [{...physics,title:'Chemistry'},/particle model/],
  [{...physics,title:'English Grammar'},/linguistics investigation/],
  [{...history,i:13},/limits of its power/],
  [{...physics,title:'Hindi Literature'},/competing readings/],
  [{...physics,title:'Mathematics'},/boundary case/]
 ]){
  for(const n of [0,2]){
   const p={...base,topic:'A question',idea:'Compare two examples.',files:files(n)};
   const w=await setup('admin',[p]);
   a.match(w.ui(),rule);
   a.doesNotMatch(w.ui(),/intent from outcome|Pandey|Newton|Moon’s motion/);
  }
 }
 const mentor=await setup('mentor',[{...history,files:[]}]);
 await mentor.click({copy:'0'});
 a.equal(mentor.get('clipboard-0').value,'');
 a.doesNotMatch(mentor.ui(),/Read prompt|Copy ChatGPT prompt/);
});
