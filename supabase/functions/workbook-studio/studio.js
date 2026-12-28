import { hasStaffSession, staffSessionMessage } from "../_shared/staff-mfa.js";
import {letter,worker,delivery,reviewDue} from "./mail.js";

const cors={
  "Access-Control-Allow-Origin":"https://dtkduttacontest.github.io",
  "Access-Control-Allow-Methods":"POST, OPTIONS",
  "Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type, x-supabase-api-version",
  "Cache-Control":"no-store", "Vary":"Origin"
};
const bucket="workbook-studio",maxBytes=15*1024*1024;
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const response=(value,status=200)=>Response.json(value,{status,headers:cors});
class Failure extends Error{constructor(message,status=400){super(message);this.status=status;}}
function check(ok,message="Please check the submitted fields.",status=400){ if(!ok)throw new Failure(message,status); }
function valid(value,limit){
  check(typeof value==="string"&&value.trim().length>0&&value.length<=limit&&!value.includes(String.fromCharCode(0)));
  return value.trim();
}
async function result(q){
  const {data,error}=await q;
  if(error){
    if(error.code==="23505"&&/studio_one_subject/.test(error.message||""))throw new Failure("This subject already has a workbook. Refresh to choose another subject.",409);
    if(error.code==="23P01")throw new Failure("Those dates were just reserved. Refresh to see the remaining dates.",409);
    if(["40001","23505","P0002","23503","PGRST116"].includes(error.code))throw new Failure("The workbook has changed. Refresh before continuing.",409);
    if(error.code==="42501")throw new Failure("This action is not available to your account.",403);
    throw new Failure("The portal could not complete the request. Refresh and try again.",503);
  }
  return data;
}
function stageLabel(n,changes){
  if(n<7)return ["Questionnaire","Completed questionnaire","Draft 1","Review 1","Draft 2","Review 2","Final draft"][n];
  return n%2===0?"Corrected final draft":changes?"Requested corrections":"Final approval";
}
function profileOK(p){
  return p?.role==="admin"||(p?.role==="mentor"&&!!p.approved_at);
}
// A peer never receives the owner's project object. Membership is per project,
// only the open blank questionnaire or latest draft. Never expose the answers.
const latest=p=>p.turn===1?0:p.turn>=3?Math.floor((p.turn-1)/2)*2:null;
async function reviewData(db,me,projects){
  const admin=me.role==="admin";
  const own=projects.filter(p=>admin||p.owner===me.id).map(p=>p.id);
  const readMembers=()=>db.from("studio_reviewers").select("project,reviewer,status,changed_at");
  const readNotes=()=>db.from("studio_feedback").select("id,project,draft,withdrawn_draft,author,body,name,created_at").order("created_at",{ascending:false});
  const [mine,team,notes,sent]=await Promise.all([
    result(readMembers().eq("reviewer",me.id)),
    own.length?result(readMembers().in("project",own)):[],
    own.length?result(readNotes().in("project",own)):[],
    result(readNotes().eq("author",me.id))
  ]);
  const ids=[...new Set([...team.map(t=>t.reviewer),...notes.map(n=>n.author)].filter(Boolean))];
  const names=ids.length?await result(db.from("profiles").select("id,display_name").in("id",ids)):[];
  const label=id=>names.find(n=>n.id===id)?.display_name||"Mentor";
  const describe=n=>({id:n.id,draft:n.draft??n.withdrawn_draft,withdrawnDraft:n.withdrawn_draft!=null,
    body:n.body,name:n.name,canDelete:n.author===me.id&&!!n.name,at:Date.parse(n.created_at)});
  // Authors can withdraw their own attachments even after a review closes.
  // Do not disclose the draft, proposal or other people's feedback here.
  const myAttachments=sent.filter(n=>n.name).map(n=>{
    const p=projects.find(p=>p.id===n.project);
    return {id:n.id,project:n.project,title:p?.title||"Workbook",chapter:p?.chapter||"",
      draft:n.draft??n.withdrawn_draft,name:n.name,at:Date.parse(n.created_at),hasBody:!!n.body};
  });
  const active=projects.filter(p=>!p.done&&latest(p)!==null&&mine.some(m=>m.project===p.id&&m.status==="approved"));
  const existing=active.length?await result(db.from("studio_documents").select("project,n,withdrawn_at").in("project",active.map(p=>p.id))):[];
  function inbox(p){
    return {
      reviewers:team.filter(m=>m.project===p.id&&m.status!=="withdrawn").map(m=>({
        id:m.reviewer,name:label(m.reviewer),status:m.status,revision:m.changed_at
      })),
      feedback:notes.filter(n=>n.project===p.id).map(n=>({
        ...describe(n),by:label(n.author)
      }))
    };
  }
  const reviews=projects.filter(p=>!p.done&&p.owner!==me.id).map(p=>{
    const m=mine.find(m=>m.project===p.id);
    const row={id:p.id,rev:p.rev??0,title:p.title,chapter:p.chapter,starts:p.starts,ends:p.ends,status:m?.status||"none",revision:m?.changed_at};
    if(row.status==="approved"){
      row.topic=p.topic;
      row.withdrawnDraft=existing.some(d=>d.project===p.id&&d.n===latest(p)&&!!d.withdrawn_at);
      row.draft=row.withdrawnDraft?null:latest(p);
      row.due=row.draft!==null&&p.turn%2===1?reviewDue(p.turn,p.changed_at,p.target):null;
      row.sent=sent.filter(n=>n.project===p.id).map(describe);
    }
    return row;
  });
  return {inbox,reviews,myAttachments};
}
async function membership(db,me,p,q){
  check(!p.done,"This workbook is already approved.",409);
  const deciding=q.action==="reviewDecision";
  const reviewer=deciding?q.reviewer:me.id;
  check(!deciding||p.owner===me.id,"Only the workbook owner can decide on requests.",403);
  check(typeof reviewer==="string"&&uuid.test(reviewer)&&reviewer!==p.owner,"You cannot join your own review.",403);
  const m=await result(db.from("studio_reviewers").select("status,changed_at").eq("project",p.id).eq("reviewer",reviewer).maybeSingle());
  let status;
  if(deciding){
    status=q.status;
    check((status==="approved"&&["pending","declined","removed"].includes(m?.status))||
      (status==="declined"&&m?.status==="pending")||(status==="removed"&&m?.status==="approved"),
      "This request has changed. Refresh before continuing.",409);
  }else if(q.action==="joinReview"){
    if(!m){
      await result(db.from("studio_reviewers").insert({project:p.id,reviewer,status:"pending",project_rev:p.rev??0}));
      return {};
    }
    check(m.status==="withdrawn","You already have a decision or a request for this workbook.",409);
    status="pending";
  }else{
    check(["pending","approved"].includes(m?.status),"Your request has changed. Refresh to continue.",409);
    status="withdrawn";
  }
  check(q.revision===m.changed_at,"This request has changed. Refresh before continuing.",409);
  await result(db.from("studio_reviewers").update({status,project_rev:p.rev??0}).eq("project",p.id).eq("reviewer",reviewer)
    .eq("status",m.status).eq("changed_at",m.changed_at).select("status").single());
  return {};
}
async function checkPeer(db,me,p){
  const m=await result(db.from("studio_reviewers").select("status").eq("project",p.id).eq("reviewer",me.id).maybeSingle());
  // Keep the questionnaire hidden from mentors who never joined this review.
  if(p.turn===1)check(m,"Workbook not found.",404);
  check(!p.done&&me.id!==p.owner&&m?.status==="approved","This draft is not available to your account.",403);
}
function filename(file){
  check(file.size>0&&file.size<=maxBytes,"Choose a non-empty document of up to 15 MB.");
  const name=file.name.replace(/[^\p{L}\p{N}._ -]/gu,"_").trim();
  check(name.length<=200&&/\.(pdf|docx?|odt|rtf|txt|md|pptx)$/i.test(name),"Choose a supported document with a shorter filename.");
  return name;
}
async function feedback(db,me,p,q,file){
  await checkPeer(db,me,p);
  check(latest(p)!==null&&q.draft===latest(p),"A newer draft is available. Refresh before sending feedback.",409);
  const draft=await result(db.from("studio_documents").select("withdrawn_at").eq("project",p.id).eq("n",q.draft).maybeSingle());
  check(draft&&!draft.withdrawn_at,"That draft has been withdrawn. Refresh before continuing.",409);
  const body=file&&!q.text?null:valid(q.text,20000);
  const name=file?filename(file):null;
  const path=file?p.id+"/feedback-"+crypto.randomUUID():null;
  const record={project:p.id,project_rev:p.rev??0,draft:q.draft,author:me.id,name,path,body};
  if(!file)await result(db.from("studio_feedback").insert(record));
  else await storeDocument(db,"studio_feedback",record,file);
  return {};
}
async function signedFile(db,f){
  check(f?.path,"This file has been withdrawn.",404);
  const signed=await result(db.storage.from(bucket).createSignedUrl(f.path,90,{download:true}));
  return {url:signed.signedUrl,name:f.name};
}
async function list(db,me){
  const admin=me.role==="admin";
  const health=await result(db.from("studio_health").select("provider").maybeSingle());
  const mailReady=["gmail","resend","apps_script"].includes(health?.provider);
  const projects=await result(db.from("studio_projects").select("id,title,i,weeks,starts,ends,owner,turn,done,chapter,topic,changed_at,target,rev").order("starts"));
  const {reviews,inbox,myAttachments}=await reviewData(db,me,projects);
  const busy=projects.map(p=>({id:p.id,title:p.title,i:p.i,weeks:p.weeks,starts:p.starts,ends:p.ends,a:Date.parse(p.starts)/86400000,b:Date.parse(p.ends)/86400000}));
  let query=db.from("studio_projects").select("*").order("changed_at",{ascending:false});
  if(!admin)query=query.eq("owner",me.id);
  const rows=await result(query);
  if(!rows.length)return {items:[],busy,mailReady,reviews,myAttachments};
  const ids=rows.map(r=>r.id);
  const [docs,owners,removed,messages]=await Promise.all([
    result(db.from("studio_documents").select("project,n,actor,name,label,changes,text_content,created_at,withdrawn_at").in("project",ids).order("n")),
    admin?result(db.from("profiles").select("id,display_name").in("id",[...new Set(rows.map(p=>p.owner))])):[me],
    admin?result(db.from("studio_hidden").select("project,key").in("project",ids)):[],
    admin?result(db.from("studio_mail").select("*").in("project",ids).order("created_at",{ascending:false})):[]
  ]);
  const items=rows.map(p=>{
    const mentor=owners.find(o=>o.id===p.owner)?.display_name||"Mentor";
    const files=docs.filter(d=>d.project===p.id).map(d=>({
      name:d.name,label:d.label,at:Date.parse(d.created_at),text:d.text_content||"",changes:d.changes,
      removed:!!d.withdrawn_at,canDelete:d.actor===me.id&&!d.withdrawn_at&&d.text_content==null
    }));
    check(files.length===p.turn,"A document just changed. Refresh to see the current task.",409);
    const hidden=removed.filter(r=>r.project===p.id).map(r=>r.key);
    const team=inbox(p);
    const mail=messages.filter(m=>m.project===p.id&&!hidden.includes(m.id)).map(m=>{
      const recipient=m.reviewer?(team.reviewers.find(r=>r.id===m.reviewer)?.name||"Peer reviewer"):mentor;
      return {
        key:m.id,kind:m.kind,status:m.status,turn:m.turn,at:Date.parse(m.sent_at||m.created_at),
        ...(m.reviewer?{recipient}:{}),
        ...letter(p,m,files[m.turn-1]?.at?new Date(files[m.turn-1].at).toISOString():p.changed_at,recipient)
      };
    });
    const {id,owner,title,i,weeks,topic,idea,target}=p;
    return {id,owner,mentor,title,i,weeks,topic,idea,target,rev:p.rev??0,revisionNote:p.revision_note||"",created:Date.parse(p.created_at),files,...team,removed:hidden,messages:mail};
  });
  return {items,busy,mailReady,reviews,myAttachments};
}
async function submit(db,me,p,q,file){
  const n=q.n;
  check(!p.done&&n===p.turn,"This task is no longer open. Refresh to see who is next.",409);
  check(n%2===0?me.role==="admin":p.owner===me.id,"This task belongs to someone else.",403);
  const changes=q.changes===true;
  check(q.changes===undefined||typeof q.changes==="boolean");
  if(n>=7&&n%2===1&&!changes){
    check(q.changes===false&&!file&&q.text==="Approved","Approve the final draft or request corrections.");
  }
  check(!changes||(n>=7&&n%2===1));
  const label=stageLabel(n,changes);
  let name,bytes,text=null;
  if(file){
    check(!q.text);name=filename(file);bytes=file;
  }else{
    text=valid(q.text,200000);
    name="Class-8-"+label.replaceAll(" ","-")+"-"+(n+1)+".txt";
    bytes=new TextEncoder().encode(text);
  }
  const path=p.id+"/"+n+"-"+crypto.randomUUID();
  return await storeDocument(db,"studio_documents",{project:p.id,project_rev:p.rev??0,n,actor:me.id,name,path,label,changes,text_content:text},bytes);
}
async function storeDocument(db,table,record,bytes){
  const {path}=record;
  const store=db.storage.from(bucket);
  const {error}=await store.upload(path,bytes,{contentType:"application/octet-stream",cacheControl:"0",upsert:false});
  check(!error,"The document could not be uploaded. Please try again.",503);
  let insert;
  try{
    insert=await db.from(table).insert(record);
  }catch{throw new Failure("Connection interrupted. Refresh to check whether your document was received.",503);}
  if(insert.error){
    // Never remove the winning request's file when two browsers submit together.
    const {data:confirmed,error:uncertain}=await db.from(table).select("path").eq("path",path).maybeSingle();
    if(!uncertain&&!confirmed){
      const {error:cleanup}=await store.remove([path]);
      if(cleanup)await db.from("studio_cleanup").upsert({path});
    }
    if(!confirmed)await result(insert);
  }
  return {};
}
function proposalFields(slots,q){
  const {title,i,weeks,target}=q;
  check(typeof title==="string"&&!title.includes("|")&&Number.isInteger(i)&&[1,2].includes(weeks)&&[1,2,3,4].includes(target));
  const slot=slots[title+"|"+i+"|"+weeks];
  check(!!slot,"Choose an available chapter and workbook period.");
  const [starts,ends,chapter]=slot;
  return {title,i,weeks,target,chapter,starts,ends,topic:valid(q.topic,160),idea:valid(q.idea,12000)};
}
async function ownerAction(db,slots,me,p,q){
  const staffDelete=me.role==="admin"&&q.action==="delete";
  check(p.owner===me.id||staffDelete,"Only the proposer can change this workbook.",403);
  const rev=p.rev??0;
  check(Number.isInteger(q.n)&&Number.isInteger(q.rev),"Open the latest proposal before making changes.",409);
  check(q.n===p.turn&&q.rev===rev,"Your proposal has changed. Refresh before continuing.",409);
  let details={};
  if(q.action==="edit"){
    check(q.restart===undefined||typeof q.restart==="boolean");
    details={...proposalFields(slots,q),restart:q.restart===true};
  }else if(q.action==="rewind"){
    const keep=q.keep;
    check(Number.isInteger(keep)&&keep>=0&&keep<p.turn&&(keep===0||keep%2===1),"Select a response to reopen.");
    details={keep,reason:keep===0&&q.reason?valid(q.reason,1000):""};
  }
  return await result(db.rpc("studio_owner_action",{book_id:p.id,actor_id:me.id,expected_turn:p.turn,
    expected_rev:rev,operation:q.action,details}));
}
// The browser supplies a position and a revision, never a storage path.
// Ownership is checked again under the project lock before changing any row.
async function deleteUpload(db,me,p,q){
  const peer=q.note!==undefined;
  let item;
  if(peer){
    check(typeof q.note==="string"&&uuid.test(q.note)&&q.index===undefined);
    item=await result(db.from("studio_feedback").select("path").eq("project",p.id)
      .eq("id",q.note).eq("author",me.id).maybeSingle());
  }else{
    check(Number.isInteger(q.index)&&q.index>=0&&q.index<p.turn,"Select an existing file.");
    check(q.rev===p.rev&&q.n===p.turn,"The workbook changed. Refresh before removing a file.",409);
    item=await result(db.from("studio_documents").select("path,text_content").eq("project",p.id)
      .eq("n",q.index).eq("actor",me.id).maybeSingle());
  }
  check(item?.path&&item.text_content==null&&item.path.startsWith(p.id+"/"),"You can only delete a file you uploaded.",403);
  const outcome=await result(db.rpc("studio_delete_upload",{book_id:p.id,actor_id:me.id,
    expected_turn:p.turn,expected_rev:p.rev,file_index:peer?null:q.index,note_id:peer?q.note:null}));
  // The transaction has already revoked access and queued private storage cleanup.
  // A temporary storage outage leaves that job for the existing retry worker.
  try{
    const {error}=await db.storage.from(bucket).remove([item.path]);
    if(!error)await db.from("studio_cleanup").delete().eq("path",item.path);
  }catch{/* The queue owns retries. */}
  return outcome;
}
async function route(db,slots,me,q,file){
  const admin=me.role==="admin";
  check(q&&typeof q.action==="string"&&(!file||["submit","peerFeedback"].includes(q.action)));
  if(q.action==="list")return await list(db,me);
  if(q.action==="propose"){
    return await result(db.from("studio_projects").insert({owner:me.id,...proposalFields(slots,q)}).select("id").single());
  }
  const id=q.id;
  check(uuid.test(id));
  const p=await result(db.from("studio_projects").select("*").eq("id",id).maybeSingle());
  check(p,"Workbook not found.",404);
  if(q.action==="deleteUpload")return await deleteUpload(db,me,p,q);
  if(["edit","rewind","delete"].includes(q.action)){
    check(admin||p.owner===me.id,"Workbook not found.",404);
    return await ownerAction(db,slots,me,p,q);
  }
  if(["submit","joinReview","leaveReview","reviewDecision","peerFeedback","message","hide"].includes(q.action)){
    check((q.rev??0)===(p.rev??0),"This proposal has changed. Refresh before continuing.",409);
  }
  if(["joinReview","leaveReview","reviewDecision"].includes(q.action))return await membership(db,me,p,q);
  if(q.action==="peerFeedback")return await feedback(db,me,p,q,file);
  if(q.action==="feedbackDownload"){
    check(uuid.test(q.note));
    const f=await result(db.from("studio_feedback").select("author,path,name").eq("project",id).eq("id",q.note).maybeSingle());
    check(f?.path,"Attachment not found.",404);
    if(!admin&&p.owner!==me.id){
      await checkPeer(db,me,p);
      check(f.author===me.id,"Attachment not found.",404);
    }
    return await signedFile(db,f);
  }
  if(!admin&&p.owner!==me.id){
    check(!p.done&&q.action==="download"&&latest(p)!==null&&q.index===latest(p),"Workbook not found.",404);
    await checkPeer(db,me,p);
  }
  if(q.action==="download"){
    check(Number.isInteger(q.index)&&q.index>=0&&q.index<p.turn);
    const f=await result(db.from("studio_documents").select("path,name").eq("project",id).eq("n",q.index).single());
    return await signedFile(db,f);
  }
  if(q.action==="submit")return await submit(db,me,p,q,file);
  check(admin,"Super mentor access required.",403);
  if(q.action==="message"){
    check(p.turn===q.n&&p.turn%2===1&&!p.done,"The mentor has already responded. Refresh this page.",409);
    await result(db.from("studio_mail").insert({project:id,turn:p.turn,kind:"Personal",project_rev:p.rev??0,body:valid(q.body,5000)}));
  }else if(q.action==="hide"){
    const key=valid(q.key,80);
    check(typeof q.hidden==="boolean");
    if(uuid.test(key)){
      check(!!await result(db.from("studio_mail").select("id").eq("project",id).eq("id",key).maybeSingle()));
    }else{
      const num=Number(key.slice(7));
      check(/^prompt-\d+$/.test(key)&&num<=p.turn&&num%2===0);
    }
    if(q.hidden)await result(db.from("studio_hidden").upsert({project:id,key}));
    else await result(db.from("studio_hidden").delete().eq("project",id).eq("key",key));
  }else throw new Failure("Unknown workbook action.");
  return {};
}
export async function handle(req,db,slots){
  try{
    if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
    check(req.method==="POST","POST required.",405);
    const token=req.headers.get("x-studio-delivery");
    if(token){
      const message=await delivery(db,token);
      check(message,"Invalid or expired delivery.",401);
      return response(message);
    }
    const task=req.headers.get("x-studio-task");
    if(task){
      check(await worker(db,task),"Invalid or expired ticket.",401);
      return response({ok:true});
    }
    const jwt=req.headers.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
    check(jwt,"Sign in to continue.",401);
    const auth=await db.auth.getUser(jwt);
    check(!auth.error&&auth.data.user?.id,"Please sign in again.",401);
    const me=await result(db.from("profiles").select("id,role,display_name,approved_at").eq("id",auth.data.user.id).maybeSingle());
    check(profileOK(me),"Approved mentor access required.",403);
    check(await hasStaffSession(db.auth,jwt,me.id),staffSessionMessage,403);
    const multipart=req.headers.get("content-type")?.includes("multipart/form-data");
    check(Number(req.headers.get("content-length")||0)<=(multipart?maxBytes+65536:1300000),"This request is too large.",413);
    let q,file=null;
    try{
      if(multipart){
        const form=await req.formData();q=JSON.parse(form.get("payload"));file=form.get("file");
        if(!(file instanceof File))throw new Error();
      }else q=await req.json();
    }catch{throw new Failure("Check the workbook details and try again.");}
    return response(await route(db,slots,me,q,file));
  }catch(e){
    return response({error:e instanceof Failure?e.message:"The portal could not complete your request. Please try again."},e instanceof Failure?e.status:500);
  }
}
