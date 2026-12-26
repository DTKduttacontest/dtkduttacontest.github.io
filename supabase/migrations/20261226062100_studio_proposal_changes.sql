-- One reservation per subject, including approved workbooks. The existing
-- exclusion constraint also protects against overlaps across subjects.
create unique index studio_one_subject on public.studio_projects(title);
alter table public.studio_projects add column rev integer not null default 0,
 add column revision_note text check(length(revision_note)<=1000);
alter table public.studio_documents add column project_rev integer not null default 0;
alter table public.studio_feedback add column project_rev integer not null default 0;
alter table public.studio_reviewers add column project_rev integer not null default 0;
alter table public.studio_mail add column project_rev integer not null default 0;
grant delete on public.studio_reviewers to service_role;

-- Runs before studio_advance / studio_*_check, catching uploads in flight
-- even if a restarted project has reached the same step again.
create function private.studio_check_revision() returns trigger
language plpgsql security invoker set search_path='' as $$
declare current_rev integer; current_turn integer; finished boolean;
begin
 select rev,turn,done into strict current_rev,current_turn,finished from public.studio_projects where id=new.project for update;
 if new.project_rev is distinct from current_rev then
   raise exception 'Proposal changed' using errcode='40001';
 end if;
 if tg_table_name='studio_mail' then
   if finished or new.turn is distinct from current_turn then
     raise exception 'Task changed' using errcode='40001';
   end if;
 end if;
 return new;
end $$;
revoke all on function private.studio_check_revision() from public,anon,authenticated;
create trigger studio_00_revision before insert on public.studio_documents
 for each row execute function private.studio_check_revision();
create trigger studio_00_revision before insert on public.studio_feedback
 for each row execute function private.studio_check_revision();
create trigger studio_00_revision before insert or update on public.studio_reviewers
 for each row execute function private.studio_check_revision();

-- The database already generates its own Ready and Reminder records.
create trigger studio_00_revision before insert on public.studio_mail
 for each row when (new.kind='Personal') execute function private.studio_check_revision();

-- The Edge Function authenticates the actor and supplies dates from the
-- canonical slot list. This service-only transaction locks the project
-- before permission, version and workflow checks or any file cleanup.
create function public.studio_owner_action(book_id uuid, actor_id uuid, expected_turn integer,
 expected_rev integer, operation text, details jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
 p public.studio_projects%rowtype;
 manager boolean;
 retained integer;
 delivered timestamptz;
begin
 select * into strict p from public.studio_projects where id=book_id for update;
 select role='admin' into manager from public.profiles where id=actor_id and
   (role='admin' or (role='mentor' and approved_at is not null));
 if manager is null or (p.owner<>actor_id and not (manager and operation='delete')) then
   raise insufficient_privilege;
 end if;
 if expected_turn is distinct from p.turn or expected_rev is distinct from p.rev then
   raise exception 'Proposal changed' using errcode='40001';
 end if;
 if operation='delete' then
   delete from public.studio_projects where id=p.id;
   return jsonb_build_object('id',p.id);
 elsif operation='edit' then
   update public.studio_projects set title=details->>'title', chapter=details->>'chapter',
     revision_note=case when title=details->>'title' and i=(details->>'i')::smallint then revision_note end,
     i=(details->>'i')::smallint, weeks=(details->>'weeks')::smallint,
     starts=(details->>'starts')::date, ends=(details->>'ends')::date,
     topic=details->>'topic', idea=details->>'idea', target=(details->>'target')::smallint
   where id=p.id;
   if (details->>'restart')::boolean then retained:=0; end if;
   -- Do not carry approved peer access across a switch of subject.
   if p.title is distinct from (details->>'title') and retained is null then
     delete from public.studio_reviewers where project=p.id;
   end if;
 elsif operation='rewind' then
   retained:=(details->>'keep')::integer;
   if retained is null or retained<0 or retained>=p.turn or (retained>0 and retained%2=0)
     then raise check_violation; end if;
 else raise check_violation;
 end if;
 if retained is not null then
   if retained>0 then
     select created_at into strict delivered from public.studio_documents where project=p.id and n=retained-1;
   else
     delete from public.studio_reviewers where project=p.id;
   end if;
   delete from public.studio_hidden where project=p.id and (
     case when key ~ '^prompt-[0-9]+$' then substring(key from 8)::numeric>=retained
     else key in (select id::text from public.studio_mail where project=p.id and turn>retained) end);
   delete from public.studio_mail where project=p.id and turn>retained;
   update public.studio_mail set status='cancelled',relay_token=null
     where project=p.id and status in ('queued','sending');
   -- Cascades only to feedback on removed drafts. Existing delete triggers
   -- enqueue the associated private files for cleanup after commit.
   delete from public.studio_documents where project=p.id and n>=retained;
   update public.studio_projects set turn=retained,done=false,
     changed_at=coalesce(delivered,clock_timestamp()),
     revision_note=case when retained=0 then nullif(btrim(details->>'reason'),'') else revision_note end
     where id=p.id;
 end if;
 update public.studio_projects set rev=rev+1 where id=p.id;
 return jsonb_build_object('id',p.id);
end $$;
revoke all on function public.studio_owner_action(uuid,uuid,integer,integer,text,jsonb)
 from public,anon,authenticated;
grant execute on function public.studio_owner_action(uuid,uuid,integer,integer,text,jsonb) to service_role;
