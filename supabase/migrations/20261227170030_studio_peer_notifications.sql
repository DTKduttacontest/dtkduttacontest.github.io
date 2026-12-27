-- Notifications for the lead designer and the approved peers of this workbook.
-- Existing messages stay addressed to the owner. Removing a profile must never
-- turn a reviewer delivery into an owner delivery.
alter table public.studio_mail
  add column reviewer uuid references public.profiles(id) on delete cascade,
  add constraint studio_peer_mail_kind check (reviewer is null or kind in ('Ready','Reminder'));

drop index public.studio_mail_automatic;
create unique index studio_mail_automatic on public.studio_mail(project,turn,kind,created_at)
  where reviewer is null and kind<>'Personal';
create unique index studio_peer_automatic on public.studio_mail(project,turn,kind,created_at,reviewer)
  where reviewer is not null and status<>'cancelled';

-- Zero is the super mentor's blank questionnaire. Odd document numbers are
-- the designer's answers, official reviews and decisions and stay private.
alter table public.studio_feedback
  drop constraint studio_feedback_draft_check,
  drop constraint studio_feedback_origin,
  add constraint studio_feedback_draft_check check (draft>=0 and draft%2=0),
  add constraint studio_feedback_origin check (
    (draft is not null and withdrawn_draft is null) or
    (draft is null and withdrawn_draft is not null and withdrawn_draft>=0 and withdrawn_draft%2=0)
  );

CREATE OR REPLACE FUNCTION private.studio_check_peer()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  p public.studio_projects%rowtype;
  actor_id uuid;
begin
  select * into strict p from public.studio_projects where id=new.project for update;
  if p.done then raise exception 'Review closed' using errcode='40001'; end if;
  if tg_table_name='studio_feedback' then
    actor_id:=new.author;
    if p.turn<1 or p.turn=2 or new.draft<>((p.turn-1)/2)*2 then
      raise exception 'Draft changed' using errcode='40001';
    end if;
    if not exists (select from public.studio_reviewers
        where project=p.id and reviewer=actor_id and status='approved') then
      raise insufficient_privilege;
    end if;
  else
    actor_id:=new.reviewer;
    if tg_op='INSERT' and new.status<>'pending' then raise insufficient_privilege; end if;
    if tg_op='UPDATE' then
      if old.project<>new.project or old.reviewer<>new.reviewer or not (
        (old.status='pending' and new.status in ('approved','declined','withdrawn')) or
        (old.status='approved' and new.status in ('removed','withdrawn')) or
        (old.status='withdrawn' and new.status='pending') or
        (old.status in ('declined','removed') and new.status='approved')
      ) then raise insufficient_privilege; end if;
    end if;
    new.changed_at:=clock_timestamp();
    if new.status in ('declined','removed','withdrawn') then return new; end if;
  end if;
  if p.owner=actor_id or not exists (select from public.profiles
    where id=actor_id and (role='admin' or (role='mentor' and approved_at is not null))) then
    raise insufficient_privilege;
  end if;
  return new;
end $function$;

-- One eligibility rule for Ready, Friday reminders, worker and single-use
-- Apps Script callbacks. A removed attachment is not an outstanding response
-- if the reviewer also left text or another comment on this same version.
create view public.studio_peer_tasks with (security_invoker=true) as
  select p.id as project,p.turn,p.rev,r.reviewer,d.created_at as delivered_at,r.changed_at as approved_at
    from public.studio_projects p
    join public.studio_documents d on d.project=p.id and d.n=p.turn-1
    join public.studio_reviewers r on r.project=p.id and r.reviewer<>p.owner
    join public.profiles a on a.id=r.reviewer
   where not p.done and p.turn%2=1 and d.path is not null and d.withdrawn_at is null
     and d.created_at=p.changed_at and r.status='approved'
     and (a.role='admin' or (a.role='mentor' and a.approved_at is not null))
     and not exists (select 1 from public.studio_feedback f where f.project=p.id
       and f.author=r.reviewer and f.draft=d.n);
revoke all on public.studio_peer_tasks from public,anon,authenticated;
grant select on public.studio_peer_tasks to service_role;

-- Insert Ready after the document exists. One statement dispatches all recipients.
CREATE OR REPLACE FUNCTION private.studio_advance()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  p public.studio_projects%rowtype;
  staff boolean;
  finished boolean;
begin
  select * into strict p from public.studio_projects where id=new.project for update;
  if p.done or p.turn<>new.n then
    raise exception 'That task has already changed.' using errcode='40001';
  end if;
  select role='admin' into staff from public.profiles
  where id=new.actor and (role='admin' or (role='mentor' and approved_at is not null));
  if staff is null or (p.turn%2=0 and not staff) or (p.turn%2=1 and new.actor<>p.owner)
  then raise insufficient_privilege; end if;
  if new.changes and (new.n<7 or new.n%2=0) then raise check_violation; end if;
  finished:=new.n>=7 and new.n%2=1 and not new.changes;
  new.created_at:=clock_timestamp();
  update public.studio_projects set turn=turn+1,changed_at=new.created_at,done=finished where id=new.project;
  update public.studio_mail set status='cancelled',relay_token=null
    where project=new.project and status in ('queued','sending');
  return new;
end $function$;

create function private.studio_document_ready() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  insert into public.studio_mail(project,turn,kind,created_at,reviewer,project_rev)
    select new.project,new.n+1,'Ready',new.created_at,null::uuid,new.project_rev
    union all
    select t.project,t.turn,'Ready',t.delivered_at,t.reviewer,t.rev
      from public.studio_peer_tasks t where t.project=new.project and t.turn=new.n+1;
  return new;
end $$;
revoke all on function private.studio_document_ready() from public,anon,authenticated;
create trigger studio_document_ready after insert on public.studio_documents
  for each row when (new.n%2=0) execute function private.studio_document_ready();

-- One notice on late approval while there is still a task to review.
create function private.studio_peer_change() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if tg_op='UPDATE' and new.status='approved' then
    insert into public.studio_mail(project,turn,kind,created_at,reviewer,project_rev)
      select project,turn,'Ready',delivered_at,reviewer,rev from public.studio_peer_tasks
      where project=new.project and reviewer=new.reviewer
      on conflict do nothing;
  else
    update public.studio_mail set status='cancelled',relay_token=null
      where project=old.project and reviewer=old.reviewer and status in ('queued','sending');
  end if;
  return null;
end $$;
revoke all on function private.studio_peer_change() from public,anon,authenticated;
create trigger studio_peer_change after update of status or delete on public.studio_reviewers
  for each row execute function private.studio_peer_change();

create function private.studio_peer_answered() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  update public.studio_mail set status='cancelled',relay_token=null
    where project=new.project and reviewer=new.author and turn=new.draft+1
      and status in ('queued','sending');
  return null;
end $$;
revoke all on function private.studio_peer_answered() from public,anon,authenticated;
create trigger studio_peer_answered after insert on public.studio_feedback
  for each row execute function private.studio_peer_answered();

-- Keep one scheduled job at 22:00 UTC on Fridays (fixed 5 pm EST).
create function private.studio_queue_reminders(tick timestamptz) returns void
language plpgsql security invoker set search_path='' as $$
begin
  tick:=date_trunc('hour',tick,'UTC');
  if extract(isodow from tick at time zone 'UTC')<>5 or extract(hour from tick at time zone 'UTC')<>22 then return; end if;
  insert into public.studio_mail(project,turn,kind,created_at,reviewer,project_rev)
    select id,turn,'Reminder',tick,null::uuid,rev from public.studio_projects
     where not done and turn%2=1 and changed_at<tick
    union all
    select project,turn,'Reminder',tick,reviewer,rev from public.studio_peer_tasks
     where delivered_at<tick and approved_at<tick
    on conflict do nothing;
end $$;
revoke all on function private.studio_queue_reminders(timestamptz) from public,anon,authenticated;
grant execute on function private.studio_queue_reminders(timestamptz) to service_role;
create or replace function private.studio_friday() returns void
language plpgsql security invoker set search_path='' as $$
begin
  perform private.studio_queue_reminders(now());
end $$;
