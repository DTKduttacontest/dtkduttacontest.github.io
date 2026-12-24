'use strict';
// Offline data and UI-state checks. The generated cards use the tree's real
// renderer with the drawing layer omitted. No user or database is needed.
const fs=require('node:fs'),assert=require('node:assert/strict');
const html=fs.readFileSync(process.argv[2]||(__dirname+'/../tree-of-inquiry/index.html'),'utf8');
const source=html.split("<script>'use strict';")[1].split("</script>")[0];
function part(a,b){
 const i=source.indexOf(a),j=source.indexOf(b,i);
 assert(i>=0&&j>i,a);return source.slice(i,j);
}
const preview=source.includes('const PREVIEW=true;');
const code=part('const data=', '// Ink and wash stamps')+
part('const esc=s','let pins=')+part('const flowerKeys=','for(let w of works){w.key=')+
part('const row=(act','function projectList()')+part('const publicationId=','function togglePin')+
part('const fold=s','function showIndex(')+
part('const mentorProfiles=','// A quiet game of hide-and-seek')+
part('let backend=null','let voice=null')+part('function applyCard','async function refreshReviews')+
part('let drifts=[]','const fallenDiameter=')+part('function inspectGround(','function landFlower(');
const extra=part('const readingList=','function graft(');
const header="const PREVIEW="+preview+";let captured,mode='',selected,detail,searchActive=false,pins=[],examples=false; const openPanel=(k,text)=>{mode=k;captured=text},paperContact=()=>'',frame=()=>{},exampleOnly=()=>false; ";
const run=header+extra+code+ `
const small=false,focusObj=()=>{},endVisit=()=>{},visitAfterZoom=()=>{};
assert.equal(works.length,1000);
{
 for(const z of readingList){z.t=byName(z.site);z.type=z.kind;z.kind='flower';z.parent=z.t;z.g=z.t.g;works.push(z)}
}
assert.equal(works.length,1034);assert.equal(mentorProfiles.length,15);
assert.equal(mentorProfiles.filter(p=>p.reflection).length,8);
for (const person of mentorProfiles.filter(p=>p.reflection)) {
 assert.equal(person.source,'https://drive.google.com/file/d/1nLz-sWKJtcog7IIYso8b1VP65Lm3u6z1/preview');
 assert(person.page);
}
assert.equal(new Set(Object.values(flowerKeys)).size,works.length);
assert.equal(readingList.length,34);
assert(!/Another leaf|Follow an ant|lilac|Watch it fall/i.test(html));
assert(!/An idea for Bhagalpur|w\\.idea\\b/i.test(html),'Remove local prompts from both cards and search');
assert(html.includes('Yellow · reviewed'));
const malicious='<script>sample</script>';
function bindReview(){};function home(){captured=null}
for(const [i,w] of works.entries()){
 assert(!('idea' in w),'The public data must omit the local prompt');
 w.key=flowerKeys[w.id];assert.match(w.key,/^TOI-[0-9]{4,}-[a-f0-9]{16}$/);
 w.x=40+1520*(i/works.length);
 w.src='pink';
 staffMode=false;setHistory([]);showWork(w,false);
 assert(captured.includes(esc(w.q))&&captured.includes(esc(w.summary))&&captured.includes('Awaiting mentor review'));assert(!captured.includes('reviewForm'));
 if(w.row){
   setHistory([{key:w.key,status:'accepted',origin:'reading_list',rev:1}]);showWork(w,false);
   assert(isReviewed(w));assert(captured.includes('Reviewed · D.T.K. Dutta Contest reading list'));assert(!captured.includes('undefined'));
   assert(w.method && captured.includes(esc(w.method)));
 }
 const e={key:w.key,status:'accepted',reviewer:'A test mentor',comment:malicious,rev:1,at:'2026-12-20'};
 setHistory([e]);showWork(w,false);assert(captured.includes('Reviewed by A test mentor')&&!captured.includes('sample</script>'));
 staffMode=true;setHistory([e]);showWork(w,false);
 assert(captured.includes('reviewForm')&&captured.includes('reviewNote')&&captured.includes('Review history (1)'));
 assert(!captured.includes(malicious));assert(captured.includes(esc(malicious)));
 staffMode=false;setHistory([{...e,status:'rejected'}]);captured=null;showWork(w,false);assert.equal(captured,null);
}
for(const n of [1,15,100,works.length]){
 setHistory(works.slice(0,n).map(w=>({key:w.key,status:'rejected',rev:1})));
 placeFallen();assert.equal(groundByKey.size,n);assert.equal(publicWorks().length,works.length-n);
 for(const b of drifts){
   assert(fallen.every(f=>Math.hypot(b.x-f.x,b.y-f.y)>=61));
   inspectGround(b);
   assert.equal(captured.replace(/<[^>]*>/g,'').trim(),'A mentor has set this question aside.');
 }
}
setHistory([]);placeFallen();assert.equal(drifts.length,0);
console.log('Passed for '+works.length+' flowers, '+mentorProfiles.length+' portraits, review gates, private comments, landing groups and fruit clearance.');
`;
new Function('assert','document','html',run)(assert,{getElementById:()=>({setAttribute(){}})},html);
