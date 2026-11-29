-- ISOLATED TEST PROJECT ONLY. All identities below are fictitious and cannot log in.
begin;
do $$
begin
  if to_regclass('public.profiles') is null or exists(select 1 from auth.users)
     or exists(select 1 from public.profiles) or to_regclass('public.student_consent_requests') is not null then
    raise exception 'STOP: expected a fresh project with only the baseline installed.';
  end if;
end $$;
insert into auth.users (id, aud, role, email, email_confirmed_at, created_at, updated_at)
select uid::uuid, 'authenticated', 'authenticated', email, now(), now(), now()
from (values
  ('00000000-0000-4000-8000-000000000001', 'legacy8@example.invalid'),
  ('00000000-0000-4000-8000-000000000002', 'pending8@example.invalid'),
  ('00000000-0000-4000-8000-000000000003', 'student9@example.invalid'),
  ('00000000-0000-4000-8000-000000000004', 'mentor@example.invalid'),
  ('00000000-0000-4000-8000-000000000005', 'other8@example.invalid'),
  ('00000000-0000-4000-8000-000000000006', 'pendingmentor@example.invalid')
) as f(uid,email);
insert into public.profiles (id,display_name,role,school,class_level,section)
values ('00000000-0000-4000-8000-000000000001','Dummy Legacy Student','student','St. Joseph''s Bhagalpur',8,'A');
-- Existing student accounts remain active; new Class 8 accounts await a mentor.
-- This migration does not revoke access for students already using the portal.
-- Class 9 keeps its existing access; no Class 9 consent is implied or recorded.
alter table public.profiles add column if not exists consent_status text;
update public.profiles set consent_status = 'legacy' where consent_status is null;
alter table public.profiles alter column consent_status set default 'pending';
alter table public.profiles alter column consent_status set not null;
alter table public.profiles add constraint profile_consent_status_check
  check (consent_status in ('pending', 'approved', 'changes_requested', 'legacy'));

create table public.student_consent_requests (
  id uuid primary key,
  student_id uuid not null references public.profiles(id),
  storage_path text not null unique,
  original_filename text not null,
  byte_size bigint not null check (byte_size between 1 and 10485760),
  status text not null default 'uploading' check (status in ('uploading', 'pending', 'approved', 'changes_requested', 'superseded')),
  review_note text,
  reviewed_by uuid references public.profiles(id),
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  submitted_at timestamptz
);
create index on public.student_consent_requests (student_id, created_at desc);
create index on public.student_consent_requests (status, submitted_at);
-- A student can have at most one in-flight or reviewable form.
create unique index one_active_parent_consent_per_student
  on public.student_consent_requests (student_id) where status in ('uploading', 'pending');
alter table public.student_consent_requests enable row level security;
-- No client table policies: all access is checked in server-side functions.
revoke all on table public.student_consent_requests from public, anon, authenticated;
grant all on table public.student_consent_requests to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('parent-consents', 'parent-consents', false, 10485760, array['application/pdf'])
on conflict (id) do update set public = false, file_size_limit = 10485760, allowed_mime_types = array['application/pdf'];

create or replace function private.can_upload_parent_consent(candidate_path text)
returns boolean language sql stable security definer set search_path = public, pg_catalog
as $$
  select exists (
    select 1 from public.student_consent_requests r
    join public.profiles p on p.id = r.student_id
    where r.student_id = auth.uid() and p.role = 'student' and p.class_level = 8
      and p.consent_status in ('pending', 'changes_requested') and r.status = 'uploading'
      and r.storage_path = candidate_path and r.created_at > now() - interval '2 hours'
  )
$$;
revoke all on function private.can_upload_parent_consent(text) from public;
grant execute on function private.can_upload_parent_consent(text) to authenticated;
create policy "students upload only their allocated consent PDF"
on storage.objects for insert to authenticated
with check (bucket_id = 'parent-consents' and owner_id = (select auth.uid())::text
  and (select private.can_upload_parent_consent(name)));

create or replace function private.is_approved_student()
returns boolean language sql stable security definer set search_path = public, pg_catalog
as $$
  select coalesce((select role = 'student' and (class_level = 9 or (class_level = 8 and consent_status in ('approved', 'legacy')))
    from public.profiles where id = auth.uid()), false)
$$;
revoke all on function private.is_approved_student() from public;
grant execute on function private.is_approved_student() to authenticated;

drop policy if exists "students read current workbooks and staff read all workbook versions" on public.workbook_versions;
create policy "approved students read current workbooks and staff read all workbook versions"
on public.workbook_versions for select to authenticated
using ((private.is_approved_student() and is_current) or private.is_active_staff());

drop policy if exists "students read their submissions and staff read all submissions" on public.submissions;
create policy "approved students read own submissions and staff read all submissions"
on public.submissions for select to authenticated
using ((student_id = auth.uid() and private.is_approved_student()) or private.is_active_staff());

create or replace function private.can_view_submission(target_submission_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_catalog
as $$
  select private.is_active_staff() or (private.is_approved_student() and exists (
    select 1 from public.submissions where id = target_submission_id and student_id = auth.uid()
  ))
$$;
create or replace function private.can_comment_on_submission(target_submission_id uuid)
returns boolean language sql stable security definer set search_path = public, pg_catalog
as $$
  select private.is_active_staff() or (private.is_approved_student() and exists (
    select 1 from public.submissions where id = target_submission_id and student_id = auth.uid()
  ))
$$;

-- An unfinished workbook submission allocated before a consent-status change
-- must not remain an alternative upload path for an unapproved student.
create or replace function private.can_stage_portal_pdf(candidate_path text)
returns boolean language sql stable security definer set search_path = public, pg_catalog
as $$
  select (private.is_approved_student() and exists (
    select 1 from public.submissions
    where student_id = auth.uid() and status = 'uploading'
      and drive_file_id is null and staging_path = candidate_path
      and created_at > now() - interval '2 hours'
  )) or (private.is_active_staff() and exists (
    select 1 from public.workbook_versions
    where uploaded_by = auth.uid() and is_current = false
      and drive_file_id is null and staging_path = candidate_path
      and created_at > now() - interval '2 hours'
  ))
$$;

-- Serialise starts and decisions on a per-student transaction lock.
create or replace function public.start_parent_consent(target_student uuid, request_id uuid, filename text, size_bytes bigint)
returns public.student_consent_requests language plpgsql security definer set search_path = public, pg_catalog
as $$
declare result public.student_consent_requests%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended('consent:' || target_student::text, 0));
  if not exists (select 1 from public.profiles where id = target_student and role = 'student' and class_level = 8 and consent_status in ('pending', 'changes_requested')) then
    raise exception 'A student awaiting approval is required';
  end if;
  if exists (select 1 from public.student_consent_requests where student_id = target_student and status = 'pending') then
    raise exception 'Your form is already waiting for mentor review';
  end if;
  update public.student_consent_requests set status = 'superseded' where student_id = target_student and status = 'uploading';
  insert into public.student_consent_requests(id, student_id, storage_path, original_filename, byte_size)
  values (request_id, target_student, target_student::text || '/' || request_id::text || '.pdf', filename, size_bytes)
  returning * into result;
  update public.profiles set consent_status = 'pending' where id = target_student;
  return result;
end;
$$;

-- Finalization uses the same lock as starting a replacement and reviewing a form.
-- The Edge Function verifies the private object's size and PDF signature first.
create or replace function public.finish_parent_consent(target_request uuid, target_student uuid)
returns public.student_consent_requests language plpgsql security definer set search_path = public, pg_catalog
as $$
declare result public.student_consent_requests%rowtype;
begin
  perform pg_advisory_xact_lock(hashtextextended('consent:' || target_student::text, 0));
  if not exists (select 1 from public.profiles where id = target_student and role = 'student' and class_level = 8 and consent_status in ('pending', 'changes_requested')) then
    raise exception 'A Class 8 student awaiting approval is required';
  end if;
  update public.student_consent_requests
    set status = 'pending', submitted_at = now()
    where id = target_request and student_id = target_student and status = 'uploading'
    returning * into result;
  if result.id is null then raise exception 'This upload is no longer active'; end if;
  insert into public.audit_events(actor_id, event_type, target_id)
    values (target_student, 'parent_consent_submitted', target_request);
  return result;
end;
$$;

create or replace function public.review_parent_consent(target_request uuid, reviewer uuid, decision text, note text)
returns public.student_consent_requests language plpgsql security definer set search_path = public, pg_catalog
as $$
declare result public.student_consent_requests%rowtype; student uuid;
begin
  if decision not in ('approved', 'changes_requested') then raise exception 'Invalid review decision'; end if;
  if not exists (select 1 from public.profiles where id = reviewer and role in ('mentor', 'admin')) then raise exception 'Mentor access required'; end if;
  select r.student_id into student from public.student_consent_requests r
    join public.profiles p on p.id = r.student_id
    where r.id = target_request and p.role = 'student' and p.class_level = 8;
  if student is null then raise exception 'Request not found'; end if;
  perform pg_advisory_xact_lock(hashtextextended('consent:' || student::text, 0));
  update public.student_consent_requests
    set status = decision, reviewed_by = reviewer, reviewed_at = now(), review_note = nullif(left(trim(coalesce(note, '')), 1000), '')
    where id = target_request and status = 'pending' returning * into result;
  if result.id is null then raise exception 'This request is no longer awaiting review'; end if;
  update public.profiles set consent_status = decision where id = student and role = 'student' and class_level = 8;
  if not found then raise exception 'The student is no longer in Class 8'; end if;
  insert into public.audit_events(actor_id, event_type, target_id) values (reviewer, 'parent_consent_' || decision, student);
  return result;
end;
$$;
revoke all on function public.start_parent_consent(uuid, uuid, text, bigint) from public, anon, authenticated;
revoke all on function public.finish_parent_consent(uuid, uuid) from public, anon, authenticated;
revoke all on function public.review_parent_consent(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.start_parent_consent(uuid, uuid, text, bigint) to service_role;
grant execute on function public.finish_parent_consent(uuid, uuid) to service_role;
grant execute on function public.review_parent_consent(uuid, uuid, text, text) to service_role;

insert into public.profiles (id,display_name,role,school,class_level,section) values
('00000000-0000-4000-8000-000000000002','Dummy Pending Student','student','St. Joseph''s Bhagalpur',8,'A'),
('00000000-0000-4000-8000-000000000003','Dummy Class Nine','student','St. Joseph''s Bhagalpur',9,'A'),
('00000000-0000-4000-8000-000000000004','Dummy Mentor','mentor',null,null,null),
('00000000-0000-4000-8000-000000000005','Dummy Other Student','student','St. Joseph''s Bhagalpur',8,'A'),
('00000000-0000-4000-8000-000000000006','Dummy Pending Mentor','mentor_pending',null,null,null);
insert into public.workbook_versions (id,subject_slug,version_number,drive_file_id,original_filename,uploaded_by,is_current)
values ('10000000-0000-4000-8000-000000000001','physics',1,'dummy-drive-workbook-id','dummy.pdf','00000000-0000-4000-8000-000000000004',true);
insert into public.submissions (id,student_id,subject_slug,drive_file_id,original_filename,status,submitted_at,student_display_name,school,class_level,section)
values
('20000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000002','physics','dummy-drive-submission-8','dummy.pdf','submitted',now(),'Dummy Pending Student','St. Joseph''s Bhagalpur',8,'A'),
('20000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000003','physics','dummy-drive-submission-9','dummy.pdf','submitted',now(),'Dummy Class Nine','St. Joseph''s Bhagalpur',9,'A');
commit;
