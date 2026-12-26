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
async function setup(who='mentor',projects=structuredClone([history,physics])){
 const events=[], nodes={}, handles={};
 const node=key=>nodes[key]??={innerHTML:'',textContent:'',value:'',dataset:{},hidden:true,disabled:false,id:key.slice(1),setAttribute(){},removeAttribute(){},select(){},focus(){},setCustomValidity(){},reportValidity(){},querySelector:node};
 const container={querySelector:()=>({querySelector:node,addEventListener:(key,handler)=>handles[key]=handler,querySelectorAll:()=>[],setAttribute(){},getBoundingClientRect:()=>({top:0})})};
 const request=async(action,q={})=>{
  if(action==='list')return structuredClone({items:projects.filter(p=>who==='admin'||p.owner===who),busy:projects.map(slot),mailReady:true,reviews:[]});
  events.push({action,...q});
  if(action==='propose')return {id:'new-book'};
  const p=projects.find(p=>p.id===q.id);
  if(!p||p.owner!==who||q.n!==p.files.length||p.rev!==q.rev)throw new Error('Invalid edit version or owner');
  if(action==='edit'){
   const {id,n,rev,restart,...fields}=q;
   const candidate=slot({...p,...fields});
   if(projects.some(other=>other!==p&&(other.title===candidate.title||slot(other).a<=candidate.b&&candidate.a<=slot(other).b)))throw new Error('Conflict');
   Object.assign(p,fields);if(restart)p.files=[];
  }else if(action==='rewind'){ p.files=p.files.slice(0,q.keep);p.revisionNote=q.reason; }
  else if(action==='delete')projects.splice(projects.indexOf(p),1);
  else if(action==='submit')p.files.push({label:'Updated',text:q.text,at:Date.now(),name:'updated.txt',changes:false});
  else throw new Error('Unsupported offline action '+action);
  ++p.rev;
  return {id:q.id};
 };
 await mountStudio(container,{profile:{id:who,role:who==='admin'?'admin':'mentor'},request,download:async()=>{throw new Error('No downloads')}});
 const get=k=>node('#dtk-'+k);
 const ui=()=>get('main').innerHTML;
 const click=dataset=>handles.click({target:{closest:()=>({type:'button',dataset})}});
 const choose=value=>handles.change({target:{name:'target',value:String(value)}});
 const change=(key,checked)=>handles.change({target:{id:'dtk-'+key,checked}});
 const fill=(key,value)=>{const target=get(key);target.value=value;return handles.input({target})};
 const submit=(key='form',dataset={})=>handles.submit({target:{id:'dtk-'+key,dataset},preventDefault(){}});
 const tile=title=>[...ui().matchAll(/<button[^>]*data-subject="(\d+)"[^>]*>.*?<\/button>/gs)].find(m=>+m[1]===indexOf(title))?.[0]??'';
 const picker=(i,w)=>[...ui().matchAll(/<button[^>]*data-index="(\d+)" data-weeks="(\d+)"[^>]*>.*?<\/button>/gs)].find(m=>+m[1]===i&&+m[2]===w)?.[0]??'';
 return {get,ui,click,choose,fill,submit,change,events,tile,picker,projects};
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
await a1.click({withdraw:''});await a1.click({cancel:''});a.equal(a1.events.length,2);
await a1.click({withdraw:''});await a1.click({ownerConfirm:''});a.equal(a1.events.at(-1).action,'delete');
a.match(a1.tile('History'),/History/);a.doesNotMatch(a1.tile('History'),/disabled/);
const b=await setup();await b.click({edit:''});b.projects[0].rev++;await b.click({refresh:''});
a.match(b.get('notify').textContent,/changed while/);
const c=await setup('mentor',structuredClone([{...history,files:files(8)}]));
a.match(c.get('more').innerHTML,/Reopen completed questionnaire/);
await c.click({undo:'1'});a.match(c.ui(),/later drafts/);await c.click({ownerConfirm:''});
a.equal(c.projects[0].files.length,1);a.match(c.ui(),/Step 1/);
c.fill('response','Updated');await c.submit('send',{id:'history-team',index:'1'});
a.equal(c.projects[0].files[1].text,'Updated');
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
a.equal(inspected,512);a.equal(valid,Object.keys(slots).length);
a.equal(colours.size,12);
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
