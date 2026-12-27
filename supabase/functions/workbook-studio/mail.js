import { checkGoogle } from "./google-checks.js";
// Resolve verified addresses on the server. Each reviewer gets a separate
// delivery, with no other reviewer addresses or personal messages attached.
// Never accept a recipient, subject, or action URL from a browser.
const env = name => Deno.env.get(name);
const portal = "https://dtkduttacontest.github.io/portal/?workbook=studio";
const date = new Intl.DateTimeFormat("en-IN", {dateStyle:"medium", timeStyle:"short", timeZone:"Asia/Kolkata"});
const line = String.fromCharCode(10);
const crlf = String.fromCharCode(13,10);

export function reviewDue(turn,sentAt,weeks) {
  const days=turn===1 ? weeks*7 : turn===3 ? 7 : turn===5 ? 4 : 2;
  return Date.parse(sentAt)+days*86400000;
}

function peerLetter(p,row,sentAt,name) {
  const n=row.turn;
  const doc=n===1?"questionnaire":n===3?"first draft":n===5?"second draft":n===7?"final draft":"corrected final draft";
  const due=date.format(new Date(reviewDue(n,sentAt,p.target)))+" IST";
  const ready=row.kind==="Ready";
  const subject="Class 8 "+p.title+" • "+(ready?doc+" ready for peer review":"peer review reminder for the "+doc);
  const lead=ready?"The "+doc+" is ready for your feedback.":"We’re waiting for your feedback on the "+doc+".";
  const instructions=n===1
    ?"Please flag any questions that need clarification or anything the workbook should cover. The lead mentor will fill in the questionnaire."
    :n>=7?"Please flag any remaining corrections. The lead mentor will make the final decision."
    :"Please tell us what works, where students may get stuck and what could be clearer.";
  const body=["Hi "+name.trim().split(/\s+/)[0]+",","",lead,
    p.chapter+" · “"+p.topic+"”","",instructions,"The shared deadline is "+due+".",
    "Add a comment or attach an annotated copy under Peer reviews.",
    portal+"&review="+encodeURIComponent(p.id),"",
    "Friday reminders go out at 5 pm EST. They stop when you give feedback on this version, the lead mentor responds or you leave the review.",
    "","Thank you,","D.T.K. Dutta Contest"].join(line);
  return {subject,body};
}

export function letter(p, row, sentAt, name) {
  if(row.reviewer)return peerLetter(p,row,sentAt,name);
  const n = row.turn;
  const task = n===1 ? "completed questionnaire" : n===3 ? "first review" : n===5 ? "second review" : "final review";
  const doc = n===1 ? "questionnaire" : n===3 ? "first draft" : n===5 ? "second draft" : "final draft";
  const due = date.format(new Date(reviewDue(n,sentAt,p.target)))+" IST";
  const brief = n===1 ? "Download the questionnaire, fill it in and submit your completed copy. Your completed questionnaire is due by "+due+"."
    : n>=7 ? "Check the final draft. Approve the workbook or send any corrections you still need."
    : "Download the "+doc+" and submit your review. Tell us what works, where students may get stuck and what needs changing.";
  const subject = "Class 8 "+p.title+" • "+(row.kind==="Ready" ? doc+" ready" : "reminder for your "+task);
  const start = row.kind==="Ready" ? "Your "+doc+" is ready." : "We’re waiting for your "+task+".";
  const body = ["Hi "+name.trim().split(/\s+/)[0]+",","",row.body||start,
    p.chapter+" · “"+p.topic+"”","",brief+(n===1?"":" Your "+task+" is due by "+due+"."),portal,"",
    "You’ll keep receiving reminders every Friday at 5 pm EST until you submit your "+task+".",
    "","Thank you,","D.T.K. Dutta Contest"].join(line);
  return {subject,body};
}
function b64(s) {
  return btoa(Array.from(new TextEncoder().encode(s), b=>String.fromCharCode(b)).join(""));
}

async function transport(db){
  const {data:config,error}=await db.from("studio_relay").select("url").maybeSingle();
  if(error)throw error;
  if(config){
    if(!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]{12,250}\/exec$/.test(config.url))throw Error("Invalid relay");
    async function relay(payload){
      const r=await fetch(config.url,{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify(payload),signal:AbortSignal.timeout(payload.probe?8000:25000)});
      const ok=r.ok&&(await r.json()).ok===true;
      return {ok,status:ok?200:400};
    }
    // The relay's no-send check verifies MailApp access and available quota.
    // Check before claiming a batch, even when this isn't a diagnostic job.
    if(!(await relay({probe:true})).ok)return {provider:"mail_paused"};
    return {provider:"apps_script",send:(_email,_msg,_id,ticket)=>relay({ticket})};
  }
  const api = env("RESEND_API_KEY"), from = env("WORKBOOK_FROM_EMAIL")||env("RESEND_FROM_EMAIL");
  if(api && from) return {provider:"resend", async send(to,msg,id) {
    return await fetch("https://api.resend.com/emails",{
      method:"POST",headers:{Authorization:"Bearer "+api,"Content-Type":"application/json","Idempotency-Key":"dtk-"+id},
      body:JSON.stringify({from,to:[to],subject:msg.subject,text:msg.body}),signal:AbortSignal.timeout(12000)
    });
  }};
  const refresh = env("WORKBOOK_GOOGLE_REFRESH_TOKEN")||env("GOOGLE_REFRESH_TOKEN");
  if(!refresh)return {provider:"missing_mail_authorization"};
  const response=await fetch("https://oauth2.googleapis.com/token",{
    method:"POST",body:new URLSearchParams({
      client_id:env("GOOGLE_CLIENT_ID"), client_secret:env("GOOGLE_CLIENT_SECRET"),
      refresh_token:refresh, grant_type:"refresh_token"
    }),signal:AbortSignal.timeout(10000)
  });
  const auth=await response.json();
  if(!response.ok || !auth.access_token)return {provider:"google_refresh_unavailable"};
  const scopes=String(auth.scope||"").split(" ");
  if(!scopes.some(s=>["https://www.googleapis.com/auth/gmail.send","https://www.googleapis.com/auth/gmail.compose","https://www.googleapis.com/auth/gmail.modify","https://mail.google.com/"].includes(s))){
    return {provider:"gmail_send_authorization_needed"};
  }
  return {provider:"gmail",async send(to,msg,id){
    const raw=["To: "+to,"Subject: =?UTF-8?B?"+b64(msg.subject)+"?=","MIME-Version: 1.0",
      "Message-ID: <"+id+"@dtkduttacontest.github.io>","Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: base64","",b64(msg.body).match(/.{1,76}/g).join(crlf)].join(crlf);
    return await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send",{
      method:"POST",headers:{Authorization:"Bearer "+auth.access_token,"Content-Type":"application/json"},
      body:JSON.stringify({raw:b64(raw).replaceAll("+","-").replaceAll("/","_").replace(/=+$/,"")}),
      signal:AbortSignal.timeout(12000)
    });
  }};
}

async function activeLetter(db,row){
  const {data:p,error}=await db.from("studio_projects").select("*").eq("id",row.project).maybeSingle();
  if(error)throw error;
  if(!p||p.done||p.turn!==row.turn){return null;}
  const recipient=row.reviewer??p.owner;
  const peer=row.reviewer!=null;
  if(peer&&(recipient===p.owner||!["Ready","Reminder"].includes(row.kind)||row.body!=null))return null;
  const [{data:profile,error:pe},{data:account,error:ae}]=await Promise.all([
    db.from("profiles").select("display_name,role,approved_at").eq("id",recipient).single(),
    db.auth.admin.getUserById(recipient)
  ]);
  if(pe||ae)throw new Error("Recipient check failed.");
  const email=account.user?.email;
  if(!account.user?.email_confirmed_at||!email||/[\r\n,;<>]/.test(email)||
    !(profile.role==="admin"||(profile.role==="mentor"&&profile.approved_at))){
    return null;
  }
  const msg=letter(p,row,p.changed_at,profile.display_name);
  // Called once by the worker and again when the relay consumes its ticket.
  // This view joins the current document, membership and outstanding feedback.
  const eligible=peer
    ? db.from("studio_peer_tasks").select("project").eq("project",p.id).eq("turn",row.turn)
        .eq("reviewer",recipient).eq("delivered_at",p.changed_at)
    : db.from("studio_projects").select("id").eq("id",p.id).eq("turn",row.turn).eq("done",false);
  const [task,claim]=await Promise.all([
    eligible.maybeSingle(),
    db.from("studio_mail").select("id").eq("id",row.id).eq("status","sending").maybeSingle()
  ]);
  if(task.error||claim.error)throw new Error("Delivery check failed.");
  if(!task.data||!claim.data)return null;
  return {to:email,...msg};
}

// A short-lived callback can consume only one pending, server-addressed letter.
export async function delivery(db,ticket){
  if(!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(ticket))return null;
  const cutoff=new Date(Date.now()-90000).toISOString();
  const {data:row,error}=await db.from("studio_mail").update({relay_token:null})
    .eq("relay_token",ticket).eq("status","sending").gt("last_attempt",cutoff).select("*").maybeSingle();
  if(error||!row)return null;
  return await activeLetter(db,row);
}

export async function worker(db, ticket) {
  if(!/^[\da-f-]{36}$/.test(ticket))return false;
  const started=Date.now(),now=new Date(started).toISOString();
  const {data:task}=await db.from("studio_tickets").delete().eq("id",ticket).gt("expires_at",now).select("probe").maybeSingle();
  if(!task)return false;
  const health=provider=>db.from("studio_health").upsert({
    singleton:true,provider,checked_at:new Date().toISOString()
  });
  const checkTransport=()=>transport(db).catch(()=>({provider:"provider_unreachable"}));
  if(task.probe){
    // A diagnostic run must never claim mail or touch documents.
    const [channel, google] = await Promise.all([checkTransport(), checkGoogle(db)]);
    const {error} = await db.from("studio_health").upsert({
      singleton:true, provider:channel.provider, checked_at:new Date().toISOString(), ...google
    });
    if (error) throw new Error("Could not save service status.");
    return true;
  }
  const {data:cleanup}=await db.from("studio_cleanup").select("path").limit(100);
  if(cleanup?.length){
    const paths=cleanup.map(r=>r.path);
    const {error}=await db.storage.from("workbook-studio").remove(paths);
    if(!error)await db.from("studio_cleanup").delete().in("path",paths);
  }
  const {data:queue}=await db.from("studio_mail").select("*").eq("status","queued").lte("due_at",now).order("due_at").limit(15);
  if(!queue?.length)return true;
  const channel=await checkTransport();
  if(!channel.send){
    await health(channel.provider);
    return true; // No claims or attempts spent on a provider outage.
  }
  const relay=channel.provider==="apps_script";
  for(const row of queue){
    // The dispatcher waits 45 seconds. Reserve 25 seconds for one relay call
    // and a margin for the final write. Cron takes the remaining rows.
    if(relay&&Date.now()-started>=15000)break;
    const attempt=row.attempts+1;
    const {data:claim}=await db.from("studio_mail").update({
      status:"sending",last_attempt:new Date().toISOString(),attempts:attempt
    }).eq("id",row.id).eq("status","queued").eq("attempts",row.attempts).lte("due_at",now).select("id").maybeSingle();
    if(!claim)continue;
    const finish=data=>db.from("studio_mail").update({...data,relay_token:null})
      .eq("id",row.id).eq("status","sending").eq("attempts",attempt);
    const retry=()=>finish(attempt>=5?{status:"failed"}:{
      status:"queued",due_at:new Date(Date.now()+300000*2**row.attempts).toISOString()
    });
    let sending=false;
    const token=relay?crypto.randomUUID():null;
    try{
      const letterData=await activeLetter(db,row);
      if(!letterData){await finish({status:"cancelled"});continue;}
      const {to:email,...msg}=letterData;
      if(token){
        const {data:ready,error}=await db.from("studio_mail").update({relay_token:token,last_attempt:new Date().toISOString()})
          .eq("id",row.id).eq("status","sending").eq("attempts",attempt).select("id").maybeSingle();
        if(error)throw error;
        if(!ready)continue;
      }
      sending=true;
      const sent=await channel.send(email,msg,row.id,token);
      if(sent.ok)await finish({status:"sent",sent_at:new Date().toISOString()});
      else if(relay)throw Error("Relay did not confirm delivery");
      else if(sent.status===429||sent.status>=500)await retry();
      else await finish({status:"failed"});
    }catch{
      if(sending&&relay){
        // Revoke the exact unused ticket and requeue in ONE update. If the
        // callback consumed it, the message may already have been sent.
        // Never replay that handoff, even on a timeout or a negative reply.
        const {data:unused}=await retry().eq("relay_token",token).select("id").maybeSingle();
        if(!unused)await finish({status:"failed"});
        await health("mail_paused");
        return true; // Leave the rest of the batch untouched.
      }
      if(sending&&channel.provider!=="resend")await finish({status:"failed"});
      else await retry();
    }
  }
  await health(channel.provider);
  return true;
}
