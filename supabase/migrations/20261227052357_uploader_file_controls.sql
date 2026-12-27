-- Withdraw one upload without cascading into another participant's work.
alter table public.studio_documents
  add column withdrawn_at timestamptz,
  alter column path drop not null,
  add constraint studio_file_presence check ((path is null) = (withdrawn_at is not null));

-- A submitted peer review can outlive the file it described. Retain the
-- original draft number separately so a replacement never inherits the review.
alter table public.studio_feedback
  alter column draft drop not null,
  add column withdrawn_draft integer,
  add constraint studio_feedback_origin check (
    (draft is not null and withdrawn_draft is null) or
    (draft is null and withdrawn_draft is not null and withdrawn_draft >= 2 and withdrawn_draft%2=0)
  ),
  add constraint studio_feedback_project foreign key (project)
    references public.studio_projects(id) on delete cascade;
grant update,delete on public.studio_feedback to service_role;

create or replace function private.studio_collect() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if old.path is not null then
   insert into public.studio_cleanup(path) values(old.path) on conflict do nothing;
 end if;
 return old;
end $$;

-- Withdrawals leave a non-downloadable marker only when later work exists.
create trigger studio_collect_replaced after update of path on public.studio_documents
 for each row when (old.path is not null and new.path is null) execute function private.studio_collect();
create trigger studio_collect_attachment after update of path on public.studio_feedback
 for each row when (old.path is not null and new.path is null) execute function private.studio_collect();

create function private.studio_feedback_present() returns trigger language plpgsql
security invoker set search_path='' as $$
begin
 if new.draft is null or not exists (
   select 1 from public.studio_documents d where d.project=new.project and d.n=new.draft and d.path is not null
 ) then raise exception 'Draft withdrawn' using errcode='40001'; end if;
 return new;
end $$;
revoke all on function private.studio_feedback_present() from public,anon,authenticated;
create trigger studio_feedback_present before insert on public.studio_feedback
 for each row execute function private.studio_feedback_present();

create function public.studio_delete_upload(
 book_id uuid, actor_id uuid, expected_turn integer, expected_rev integer, file_index integer, note_id uuid
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
 p public.studio_projects%rowtype;
 f public.studio_documents%rowtype;
 note public.studio_feedback%rowtype;
 step integer;
 delivered timestamptz;
begin
 if (file_index is null)=(note_id is null) then raise check_violation; end if;
 select * into strict p from public.studio_projects where id=book_id for update;
 if not exists (select 1 from public.profiles where id=actor_id and
   (role='admin' or (role='mentor' and approved_at is not null))) then raise insufficient_privilege; end if;

 if note_id is not null then
   select * into strict note from public.studio_feedback
     where project=p.id and id=note_id and author=actor_id and path is not null for update;
   if note.body is null then
     delete from public.studio_feedback where id=note.id;
   else
     update public.studio_feedback set name=null,path=null where id=note.id;
   end if;
   return jsonb_build_object('removed',true,'reopened',false);
 end if;
 if expected_turn is distinct from p.turn or expected_rev is distinct from p.rev then
   raise exception 'Workbook changed' using errcode='40001';
 end if;
 select * into strict f from public.studio_documents
   where project=p.id and n=file_index and n<p.turn and actor=actor_id
     and path is not null and text_content is null for update;
 update public.studio_feedback set withdrawn_draft=draft,draft=null
   where project=p.id and draft=f.n;
 if f.n < p.turn-1 then
   update public.studio_documents set name='File withdrawn',path=null,withdrawn_at=clock_timestamp()
     where project=p.id and n=f.n;
   update public.studio_projects set rev=rev+1 where id=p.id;
   return jsonb_build_object('removed',true,'reopened',false);
 end if;
 -- If previously withdrawn steps now trail the last real file, reopen the
 -- first vacant step. Never remove another user's actual response.
 select d.n+1,d.created_at into step,delivered from public.studio_documents d
   where d.project=p.id and d.n<f.n and d.path is not null order by d.n desc limit 1;
 step:=coalesce(step,0);
 delete from public.studio_hidden where project=p.id and
   case when key ~ '^prompt-[0-9]+$' then substring(key from 8)::numeric>=step
        else key in (select id::text from public.studio_mail where project=p.id and turn>step) end;
 delete from public.studio_mail where project=p.id and turn>step;
 update public.studio_mail set status='cancelled',relay_token=null
   where project=p.id and status in ('queued','sending');
 delete from public.studio_documents where project=p.id and n>=step and (n=f.n or path is null);
 update public.studio_projects set turn=step,rev=rev+1,done=false,
   changed_at=coalesce(delivered,clock_timestamp()) where id=p.id;
 return jsonb_build_object('removed',true,'reopened',true,'turn',step);
end $$;
revoke all on function public.studio_delete_upload(uuid,uuid,integer,integer,integer,uuid)
  from public,anon,authenticated;
grant execute on function public.studio_delete_upload(uuid,uuid,integer,integer,integer,uuid) to service_role;

-- Keep submission threads, workbook references and version numbers intact.
-- Only a withdrawn, previously submitted PDF may lose its Drive link.
alter table public.submissions
  add column pdf_removed_at timestamptz,
  add column pdf_removal_pending boolean not null default false,
  drop constraint submitted_file_required,
  add constraint submitted_file_required check (
    (pdf_removed_at is null and not pdf_removal_pending and
      (status='uploading' or (drive_file_id is not null and submitted_at is not null)))
    or (pdf_removed_at is not null and status<>'uploading' and submitted_at is not null
      and drive_file_id is null and drive_folder_id is null and staging_path is null)
  );
alter table public.workbook_versions
  add column pdf_removed_at timestamptz,
  add column pdf_removal_pending boolean not null default false,
  add constraint workbook_removed_unpublished check (
    (pdf_removed_at is null and not pdf_removal_pending)
    or (pdf_removed_at is not null and not is_current and drive_file_id is null
      and drive_folder_id is null and staging_path is null)
  );

-- These IDs never enter client-visible rows once removal begins. Keep just
-- enough to retry the same trash operation after a timeout or interrupted tab.
create table private.portal_pdf_removals (
  kind text not null check(kind in ('submission','workbook')),
  item uuid not null,
  uploader uuid not null,
  file_id text not null unique,
  folder_id text not null,
  started_at timestamptz not null default now(),
  primary key(kind,item)
);
alter table private.portal_pdf_removals enable row level security;
revoke all on private.portal_pdf_removals from public, anon, authenticated, service_role;
grant usage on schema private to service_role;
grant select, insert, delete on private.portal_pdf_removals to service_role;

-- The Edge Function supplies the verified Auth user and the server-inspected
-- file identity. Never use a Drive ID from a client, even on a retry.
create function public.portal_upload_removal(
  upload_kind text, upload_id uuid, actor uuid, expected_current boolean,
  operation text, expected_file text, expected_folder text
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  doc record;
  job private.portal_pdf_removals%rowtype;
  subject_key text;
  f text;
  folder text;
  stage text;
begin
  if operation is null or operation not in ('inspect','detach','finish')
    or upload_kind is null or upload_kind not in ('workbook','submission') then
    raise check_violation;
  end if;
  if not exists(
    select 1 from public.profiles p where p.id=actor and (
      (upload_kind='submission' and p.role='student') or
      (upload_kind='workbook' and (p.role='admin' or (p.role='mentor' and p.approved_at is not null)))
    )
  ) then raise insufficient_privilege; end if;

  if upload_kind='workbook' then
    select subject_slug into strict subject_key from public.workbook_versions
      where id=upload_id and uploaded_by=actor;
    -- Share the existing publication lock. A new version published in the
    -- meantime must never be replaced by an older fallback.
    perform pg_advisory_xact_lock(hashtext('dtk-workbook:' || subject_key));
    select w.*, w.staging_path is null as completed into strict doc
      from public.workbook_versions w where w.id=upload_id and w.uploaded_by=actor
        and w.subject_slug=subject_key for update;
    if doc.pdf_removed_at is null and doc.is_current is distinct from expected_current then
      raise exception 'Workbook availability changed' using errcode='40001';
    end if;
  else
    select s.*, (s.status<>'uploading' and s.submitted_at is not null and s.staging_path is null) as completed
      into strict doc from public.submissions s where s.id=upload_id and s.student_id=actor for update;
  end if;
  if doc.pdf_removed_at is not null then
    if not doc.pdf_removal_pending then return jsonb_build_object('state','done'); end if;
    select * into strict job from private.portal_pdf_removals
      where kind=upload_kind and item=upload_id and uploader=actor;
    f:=job.file_id;
    folder:=job.folder_id;
    stage:='pending';
  else
    if not doc.completed or doc.drive_file_id is null or doc.drive_folder_id is null or doc.byte_size is null then
      raise exception 'Incomplete upload' using errcode='40001';
    end if;
    f:=doc.drive_file_id;
    folder:=doc.drive_folder_id;
    stage:='active';
  end if;
  if operation<>'inspect' and (f is distinct from expected_file or folder is distinct from expected_folder) then
    raise exception 'Upload changed' using errcode='40001';
  end if;
  if exists(select 1 from public.submissions where drive_file_id=f and (upload_kind<>'submission' or id<>upload_id))
     or exists(select 1 from public.workbook_versions where drive_file_id=f and (upload_kind<>'workbook' or id<>upload_id))
     or exists(select 1 from private.portal_pdf_removals where file_id=f and (kind<>upload_kind or item<>upload_id)) then
    raise exception 'Drive link is shared' using errcode='40001';
  end if;
  if operation='inspect' then
    return jsonb_build_object('state',stage,'fileId',f,'folderId',folder,'size',doc.byte_size);
  end if;
  if operation='finish' then
    if stage<>'pending' then raise exception 'Removal not started' using errcode='40001'; end if;
    if upload_kind='workbook' then
      update public.workbook_versions set pdf_removal_pending=false where id=upload_id;
    else
      update public.submissions set pdf_removal_pending=false where id=upload_id;
    end if;
    delete from private.portal_pdf_removals where kind=upload_kind and item=upload_id and uploader=actor;
    insert into public.audit_events(actor_id,event_type,target_id,metadata)
      values(actor,upload_kind || '_pdf_removed',upload_id,jsonb_build_object('subject',doc.subject_slug));
    return jsonb_build_object('state','done');
  end if;
  if stage='active' then
    insert into private.portal_pdf_removals(kind,item,uploader,file_id,folder_id)
      values(upload_kind,upload_id,actor,f,folder);
    if upload_kind='workbook' then
      update public.workbook_versions set is_current=false, drive_file_id=null, drive_folder_id=null,
        pdf_removed_at=now(), pdf_removal_pending=true where id=upload_id;
      if doc.is_current then
        update public.workbook_versions set is_current=true
        where id=(
          select w.id from public.workbook_versions w where w.subject_slug=subject_key
            and w.pdf_removed_at is null and w.drive_file_id is not null and w.drive_folder_id is not null
            and w.staging_path is null
          order by w.version_number desc,w.uploaded_at desc,w.id desc limit 1
        );
      end if;
    else
      update public.submissions set drive_file_id=null, drive_folder_id=null, drive_path=null,
        pdf_removed_at=now(), pdf_removal_pending=true where id=upload_id;
    end if;
  end if;
  return jsonb_build_object('state','pending');
end
$$;
revoke all on function public.portal_upload_removal(text,uuid,uuid,boolean,text,text,text)
  from public, anon, authenticated;
grant execute on function public.portal_upload_removal(text,uuid,uuid,boolean,text,text,text)
  to service_role;
