import test from 'node:test';
import assert from 'node:assert/strict';
import {describeTask,orderTasks,taskListHtml,taskBell} from '../portal/pending-tasks.js';

const escape = text => String(text).replaceAll('&','&amp;').replaceAll('<','&lt;');
const subject = key => key === 'history' ? 'History' : 'Physics';
const assignment = {kind:'submit',subject:'history',version:'book-1',number:1};
const shared = {kind:'submission',subject:'history',submission:'paper-1',name:'<Sample>',class:8,section:'A',since:'2027-02-10T00:00:00Z'};
const peer = {kind:'peer',title:'History',project:'hist',turn:5,due:'2027-02-11T00:00:00Z'};

test('the bell names the actual next step, including questionnaires and corrected drafts', () => {
  assert.equal(describeTask(assignment,'History').action,'Submit your History workbook');
  assert.match(describeTask({...assignment,kind:'revise'},'History').action,/Revise/);
  for (const [turn,doc] of [[0,'questionnaire'],[2,'Draft 1'],[4,'Draft 2'],[6,'final draft'],[8,'corrected final draft']]) {
    assert.ok(describeTask({...peer,turn,kind:'prepare'}).action.includes(doc));
    assert.ok(describeTask({...peer,turn:turn+1}).action.includes(doc));
    assert.ok(describeTask({...peer,turn:turn+1,kind:'designer'}).action.includes(doc));
  }
  assert.match(describeTask(peer,'',Date.parse('2027-02-12')).deadline,/Overdue.*11 Feb.*5:30.*IST/);
  assert.match(describeTask(peer,'',Date.parse('2027-02-08')).deadline,/^Due /);
});

test('sort by deadline, keep shared reviews separate, escape names, and show an empty state',()=>{
  const rows=orderTasks([shared,{...peer,project:'phys',due:'2027-02-14T00:00:00Z'},
    {kind:'approval',name:'<script>'},peer,{kind:'request',name:'<svg>',title:'Physics'}]);
  assert.equal(rows[0],peer);
  assert.equal(rows.at(-1),shared);
  const markup=taskListHtml(rows,subject,escape);
  assert.equal(markup.match(/data-task=/g).length,rows.length);
  assert.doesNotMatch(markup,/<Sample>|<script>|<svg>’s/);
  assert.match(markup,/&lt;Sample>/);
  assert.match(markup,/Shared student reviews/);
  assert.match(taskListHtml([],subject,escape),/No pending tasks/);
});

function mock(t,read,navigate=async()=>{}){
  const original = {document:globalThis.document,window:globalThis.window};
  class Node {
    constructor(){this.classList={add(){},remove(){}};this.attrs={};this.events={};}
    setAttribute(k,v){this.attrs[k]=v;}
    addEventListener(k,fn){this.events[k]=fn;}
    replaceChildren(){this.innerHTML='';}
    focus(){document.activeElement=this;}
    querySelectorAll(){return [];}
  }
  globalThis.document=new Node();
  globalThis.window=new Node();
  const fields={},host=new Node();
  host.querySelector=k=>fields[k]??=new Node();
  const bell=taskBell(host,{read,navigate,label:subject,escape});
  t.after(()=>{bell.connect(null);Object.assign(globalThis,original);});
  return {bell,host,toggle:fields['#portal-task-toggle'],panel:fields['#portal-task-panel'],
    badge:fields['.portal-task-count'],list:fields['.portal-task-list'],status:fields['.portal-task-status']};
}
const nextTick=()=>new Promise(resolve=>setImmediate(resolve));

test('opening or revisiting a task never marks it done, completion drops its count',async t=>{
  let items=[assignment], selected;
  const {bell,toggle,panel,badge,list}=mock(t,async()=>({account:'a',items}),async task=>{selected=task;});
  bell.connect('a'); await nextTick();
  assert.equal(badge.textContent,'1');
  toggle.events.click();
  assert.equal(panel.hidden,false);
  assert.equal(toggle.attrs['aria-label'],'1 pending task');
  await list.events.click({target:{closest:()=>({dataset:{task:'0'}})}});
  await nextTick();
  assert.equal(selected,assignment);
  assert.equal(panel.hidden,true);
  assert.equal(badge.textContent,'1');
  items=[];
  await bell.refresh();
  assert.equal(badge.hidden,true);
  assert.match(list.innerHTML,/No pending tasks/);
});

test('late responses cannot cross accounts, undo completion or expose prior tasks on sign out',async t=>{
  const waiting=[];
  const {bell,host,badge,list}=mock(t,()=>new Promise(resolve=>waiting.push(resolve)));
  bell.connect('first');bell.connect('second');
  waiting[1]({account:'second',items:[peer]});await nextTick();
  waiting[0]({account:'first',items:[shared,assignment]});await nextTick();
  assert.equal(badge.textContent,'1');
  assert.doesNotMatch(list.innerHTML,/Sample/);
  const older=bell.refresh(),latest=bell.refresh();
  waiting[3]({account:'second',items:[]});await latest;
  waiting[2]({account:'second',items:[shared]});await older;
  assert.equal(badge.hidden,true);
  bell.connect(null);
  assert.equal(host.hidden,true);
  assert.equal(list.innerHTML,'');
});

test('unavailable tasks never become a false all-clear and can be retried',async t=>{
  let offline=true;
  const {bell,list,badge,status}=mock(t,async()=>{
    if(offline)throw Error('offline');
    return {account:'a',items:[assignment]};
  });
  bell.connect('a');await nextTick();
  assert.match(status.textContent,/couldn’t load/);
  assert.doesNotMatch(list.innerHTML,/caught up/);
  offline=false;await bell.refresh();assert.equal(badge.textContent,'1');
  offline=true;await bell.refresh();assert.equal(badge.textContent,'1');
  assert.match(status.textContent,/last update/);
});

test('the shared Tree queue counts as one task after personal deadlines, and clears when empty',()=>{
  const rows = orderTasks([shared,peer],1034);
  assert.equal(rows.length,3);
  assert.deepEqual(rows.map(t=>t.kind),['peer','flowers','submission']);
  const html = taskListHtml(rows,subject,escape);
  assert.equal(html.match(/Review flowers/g).length,1);
  assert.equal(html.match(/<h3>/g).length,1);
  assert.match(html,/Tree of Inquiry · 1,034 questions pending/);
  assert.match(taskListHtml(orderTasks([],1),subject,escape),/1 question pending/);
  for (const n of [0,null,undefined,-1]) assert.deepEqual(orderTasks([peer],n),[peer]);
});

test('the flower shortcut opens the shared queue and the badge refreshes when returning from the tree',async t=>{
  let flowerCount=12, selected;
  const {bell,badge,list,toggle}=mock(t,async()=>({account:'mentor',items:[],flowerCount}),async task=>{selected=task;});
  bell.connect('mentor');await nextTick();
  assert.equal(badge.textContent,'1');
  toggle.events.click();
  await list.events.click({target:{closest:()=>({dataset:{task:'0'}})}});
  await nextTick();
  assert.deepEqual(selected,{kind:'flowers',count:12});
  flowerCount=11;window.events.pageshow({persisted:true});await nextTick();
  assert.match(list.innerHTML,/11 questions pending/);
  assert.equal(badge.textContent,'1');
  flowerCount=0;window.events.pageshow({persisted:true});await nextTick();
  assert.equal(badge.hidden,true);
  assert.doesNotMatch(list.innerHTML,/Review flowers/);
});
