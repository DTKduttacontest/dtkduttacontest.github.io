import {letter,worker,delivery} from "./mail.js";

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
    if(error.code==="23P01")throw new Failure("Those dates were just reserved. Refresh to see the remaining dates.",409);
    if(["40001","23505","P0002","23503"].includes(error.code))throw new Failure("The workbook has changed. Refresh before continuing.",409);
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
async function list(db,me){
  const admin=me.role==="admin";
  const health=await result(db.from("studio_health").select("provider").maybeSingle());
  const mailReady=["gmail","resend","apps_script"].includes(health?.provider);
  const projects=await result(db.from("studio_projects").select("id,title,i,weeks,starts,ends"));
  const busy=projects.map(p=>({...p,a:Date.parse(p.starts)/86400000,b:Date.parse(p.ends)/86400000}));
  let query=db.from("studio_projects").select("*").order("changed_at",{ascending:false});
  if(!admin)query=query.eq("owner",me.id);
  const rows=await result(query);
  if(!rows.length)return {items:[],busy,mailReady};
  const ids=rows.map(r=>r.id);
  const [docs,owners,removed,messages]=await Promise.all([
    result(db.from("studio_documents").select("project,n,name,label,changes,text_content,created_at").in("project",ids).order("n")),
    admin?result(db.from("profiles").select("id,display_name").in("id",[...new Set(rows.map(p=>p.owner))])):[me],
    admin?result(db.from("studio_hidden").select("project,key").in("project",ids)):[],
    admin?result(db.from("studio_mail").select("*").in("project",ids).order("created_at",{ascending:false})):[]
  ]);
  const items=rows.map(p=>{
    const mentor=owners.find(o=>o.id===p.owner)?.display_name||"Mentor";
    const files=docs.filter(d=>d.project===p.id).map(d=>({name:d.name,label:d.label,at:Date.parse(d.created_at),text:d.text_content||"",changes:d.changes}));
    check(files.length===p.turn,"A document just changed. Refresh to see the current task.",409);
    const hidden=removed.filter(r=>r.project===p.id).map(r=>r.key);
    const mail=messages.filter(m=>m.project===p.id&&!hidden.includes(m.id)).map(m=>({
      key:m.id,kind:m.kind,status:m.status,turn:m.turn,at:Date.parse(m.sent_at||m.created_at),
      ...letter(p,m,files[0]?.at?new Date(files[0].at).toISOString():p.changed_at,mentor)
    }));
    const {id,owner,title,i,weeks,topic,idea,target}=p;
    return {id,owner,mentor,title,i,weeks,topic,idea,target,created:Date.parse(p.created_at),files,removed:hidden,messages:mail};
  });
  return {items,busy,mailReady};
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
    check(!q.text&&file.size>0&&file.size<=maxBytes,"Choose a non-empty document of up to 15 MB.");
    name=file.name.replace(/[^\p{L}\p{N}._ -]/gu,"_").trim();
    check(name.length<=200&&/\.(pdf|docx?|odt|rtf|txt|md|pptx)$/i.test(name),"Choose a supported document with a shorter filename.");
    bytes=file;
  }else{
    text=valid(q.text,200000);
    name="Class-8-"+label.replaceAll(" ","-")+"-"+(n+1)+".txt";
    bytes=new TextEncoder().encode(text);
  }
  const path=p.id+"/"+n+"-"+crypto.randomUUID();
  const store=db.storage.from(bucket);
  const {error}=await store.upload(path,bytes,{contentType:"application/octet-stream",cacheControl:"0",upsert:false});
  check(!error,"The document could not be uploaded. Please try again.",503);
  let insert;
  try{
    insert=await db.from("studio_documents").insert({project:p.id,n,actor:me.id,name,path,label,changes,text_content:text});
  }catch{throw new Failure("Connection interrupted. Refresh to check whether your document was received.",503);}
  if(insert.error){
    // Never remove the winning request's file when two browsers submit together.
    const {data:confirmed,error:uncertain}=await db.from("studio_documents").select("path").eq("path",path).maybeSingle();
    if(!uncertain&&!confirmed){
      const {error:cleanup}=await store.remove([path]);
      if(cleanup)await db.from("studio_cleanup").upsert({path});
    }
    if(!confirmed)await result(insert);
  }
  return {};
}
async function route(db,slots,me,q,file){
  const admin=me.role==="admin";
  check(q&&typeof q.action==="string"&&(!file||q.action==="submit"));
  if(q.action==="list")return await list(db,me);
  if(q.action==="propose"){
    const {title,i,weeks,target}=q;
    check(typeof title==="string"&&!title.includes("|")&&Number.isInteger(i)&&[1,2].includes(weeks)&&[1,2,3,4].includes(target));
    const slot=slots[title+"|"+i+"|"+weeks];
    check(!!slot,"Choose an available chapter and workbook period.");
    const [starts,ends,chapter]=slot;
    return await result(db.from("studio_projects").insert({owner:me.id,title,i,weeks,target,chapter,starts,ends,
      topic:valid(q.topic,160),idea:valid(q.idea,12000)}).select("id").single());
  }
  const id=q.id;
  check(uuid.test(id));
  const p=await result(db.from("studio_projects").select("*").eq("id",id).maybeSingle());
  check(p&&(admin||p.owner===me.id),"Workbook not found.",404);
  if(q.action==="download"){
    check(Number.isInteger(q.index)&&q.index>=0&&q.index<p.turn);
    const f=await result(db.from("studio_documents").select("path,name").eq("project",id).eq("n",q.index).single());
    const signed=await result(db.storage.from(bucket).createSignedUrl(f.path,90,{download:true}));
    return {url:signed.signedUrl,name:f.name};
  }
  if(q.action==="submit")return await submit(db,me,p,q,file);
  check(admin,"Super mentor access required.",403);
  if(q.action==="message"){
    check(p.turn===q.n&&p.turn%2===1&&!p.done,"The mentor has already responded. Refresh this page.",409);
    await result(db.from("studio_mail").insert({project:id,turn:p.turn,kind:"Personal",body:valid(q.body,5000)}));
  }else if(q.action==="delete"){
    await result(db.from("studio_projects").delete().eq("id",id));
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
