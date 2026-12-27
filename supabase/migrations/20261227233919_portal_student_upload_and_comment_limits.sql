set local lock_timeout = '4s';
-- Charge a start once, under a per-account transaction lock. A finish,
-- retry of a staged file, and queue drain update the original row.
create index if not exists portal_student_recent on public.submissions(student_id, created_at desc);
create or replace function private.guard_student_upload()
returns trigger language plpgsql security definer set search_path = '' as $limits$
declare
  starts integer;
  active integer;
  recent_workbook integer;
  day_count integer;
  day_bytes bigint;
begin
  if new.status <> 'uploading' or new.staging_path is null then return new; end if;
  if new.byte_size is null or new.byte_size not between 1 and 26214400 then
    raise exception 'Choose a PDF of up to 25 MB.' using errcode='P4100';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('portal-upload:' || new.student_id::text, 0));
  select
    count(*) filter(where created_at > now() - interval '10 minutes'),
    count(*) filter(where status = 'uploading' and staging_path is not null
                     and created_at > now() - interval '2 hours'),
    count(*) filter(where workbook_version_id = new.workbook_version_id and (status <> 'uploading' or staging_path is not null)
                     and created_at > now() - interval '1 hour'),
    count(*) filter(where status <> 'uploading' or (staging_path is not null and created_at > now() - interval '2 hours')),
    coalesce(sum(byte_size) filter(where status <> 'uploading' or (staging_path is not null and created_at > now() - interval '2 hours')),0)
  into starts, active, recent_workbook, day_count, day_bytes
  from public.submissions
  where student_id = new.student_id and created_at > now() - interval '24 hours';
  if active >= 3 then
    raise exception 'Three uploads are already in progress. Finish a pending PDF or wait up to two hours for unused slots to expire.' using errcode='P4101';
  elsif starts >= 6 then
    raise exception 'You started six uploads in ten minutes. Wait a few minutes before starting another.' using errcode='P4102';
  elsif recent_workbook >= 3 then
    raise exception 'This workbook has three submissions or pending uploads in the last hour. Finish any pending file or try again later.' using errcode='P4103';
  elsif day_count >= 12 or day_bytes + new.byte_size > 104857600 then
    raise exception 'Your limit is 12 PDFs or 100 MB in 24 hours, including pending files. Try again as earlier uploads leave that window.' using errcode='P4104';
  end if;
  return new;
end;
$limits$;
revoke execute on function private.guard_student_upload() from public, anon, authenticated;
-- Alphabetical order makes personal limits run before shared staging capacity.
create trigger guard_student_upload before insert on public.submissions
  for each row execute function private.guard_student_upload();

create index if not exists portal_comment_author_recent on public.submission_comments(author_id,created_at desc);
create or replace function private.guard_student_comment()
returns trigger language plpgsql security definer set search_path = '' as $comments$
begin
  if new.author_role <> 'student' then return new; end if;
  if new.body !~ '[^[:space:]]' then
    raise exception 'Write a comment before posting it.' using errcode='P4107';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('portal-comment:' || new.author_id::text, 0));
  if exists (
    select 1 from public.submission_comments
    where author_id=new.author_id and submission_id=new.submission_id
      and created_at > now() - interval '2 minutes'
      and lower(btrim(regexp_replace(body,'[[:space:]]+',' ','g'))) =
          lower(btrim(regexp_replace(new.body,'[[:space:]]+',' ','g')))
  ) then
    raise exception 'That comment was just posted. Refresh to see it.' using errcode='P4105';
  end if;
  if (select count(*) from public.submission_comments
      where author_id=new.author_id and created_at > now() - interval '1 minute') >= 5 then
    raise exception 'You posted five comments in a minute. Please wait a minute before posting again.' using errcode='P4106';
  end if;
  return new;
end;
$comments$;
revoke execute on function private.guard_student_comment() from public, anon, authenticated;
-- The existing set_submission_comment_author trigger assigns the signed-in
-- identity first. Row-level access checks still run after both triggers.
create trigger stop_student_comment_spam before insert on public.submission_comments
  for each row execute function private.guard_student_comment();
