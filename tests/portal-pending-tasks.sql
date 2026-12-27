-- Run as the migration owner after portal_pending_tasks is installed.
-- Check the existing accounts as authenticated users, with no fixture writes.
-- Task keys are compared in both directions to catch missing, stale, duplicate
-- and cross-account tasks. Only task categories appear in failure messages.
begin isolation level repeatable read read only;
set local lock_timeout = '3s';
do $test$
declare
  caller name := current_user;
  viewer record;
  staff boolean;
  payload jsonb;
  mismatch text;
  checked integer := 0;
  pending_flowers integer;
begin
  if has_function_privilege('anon','public.portal_pending_tasks()','execute')
     or not has_function_privilege('authenticated','public.portal_pending_tasks()','execute') then
    raise exception 'Pending tasks must be restricted to signed-in users';
  end if;
  -- Independent check against revision history, including reopened questions.
  select count(*) into pending_flowers from private.flower_catalogue c
  where c.active and coalesce((select e.decision from private.flower_review_events e
    where e.flower_key=c.flower_key order by e.revision desc limit 1),'pending')='pending';
  for viewer in select id,role,approved_at from public.profiles loop
    staff := viewer.role='admin' or (viewer.role='mentor' and viewer.approved_at is not null);
    perform set_config('request.jwt.claim.sub',viewer.id::text,true);
    perform set_config('request.jwt.claims',
      jsonb_build_object('sub',viewer.id,'role','authenticated')::text,true);
    perform set_config('role','authenticated',true);
    payload := public.portal_pending_tasks();
    perform set_config('role',caller,true);

    if viewer.role='mentor' and viewer.approved_at is not null then
      if payload->'flowerCount' is distinct from to_jsonb(pending_flowers) then
        raise exception 'The shared flower count is incorrect';
      end if;
    elsif payload ? 'flowerCount' then
      raise exception 'A non-reviewer received the flower queue';
    end if;
    if not staff and viewer.role<>'student' then
      if payload is distinct from '{"account":null,"items":[]}'::jsonb then
        raise exception 'Inactive account received task data';
      end if;
      continue;
    end if;
    if payload->>'account' is distinct from viewer.id::text
       or jsonb_typeof(payload->'items') is distinct from 'array' then
      raise exception 'Incorrect account or missing task list for %',viewer.role;
    end if;
    checked := checked+1;

    with current_work as (
      select w.id,s.status
      from public.workbook_versions w
      left join lateral (
        select s.status from public.submissions s
        where s.student_id=viewer.id and s.workbook_version_id=w.id
          and s.subject_slug=w.subject_slug and s.status<>'uploading'
          and s.drive_file_id is not null and s.pdf_removed_at is null and not s.pdf_removal_pending
        order by s.submitted_at desc nulls last,s.id desc limit 1
      ) s on true
      where viewer.role='student' and w.is_current and w.drive_file_id is not null
        and w.pdf_removed_at is null and not w.pdf_removal_pending
    ), expected(kind,destination,detail) as (
      select case when status='needs_revision' then 'revise' else 'submit' end,id::text,null::text
      from current_work where status is null or status='needs_revision'
      union all
      select 'submission',s.id::text,null
      from public.submissions s
      where staff and s.status='submitted' and s.drive_file_id is not null
        and s.pdf_removed_at is null and not s.pdf_removal_pending
      union all
      select 'prepare',p.id::text,p.turn::text
      from public.studio_projects p where viewer.role='admin' and not p.done and p.turn%2=0
      union all
      select 'designer',p.id::text,p.turn::text
      from public.studio_projects p where staff and p.owner=viewer.id and not p.done and p.turn%2=1
      union all
      select 'request',p.id::text,r.reviewer::text
      from public.studio_projects p
      join public.studio_reviewers r on r.project=p.id
      join public.profiles a on a.id=r.reviewer
      where staff and p.owner=viewer.id and not p.done and r.status='pending'
        and (a.role='admin' or (a.role='mentor' and a.approved_at is not null))
      union all
      select 'peer',t.project::text,t.turn::text
      from public.studio_peer_tasks t where staff and t.reviewer=viewer.id
      union all
      select 'approval',r.id::text,null
      from public.mentor_approval_requests r join public.profiles p on p.id=r.applicant_id
      where viewer.role='admin' and p.role='mentor_pending'
        and r.status='pending' and r.expires_at>now()
    ), actual as (
      select item->>'kind' as kind,
        case item->>'kind' when 'submission' then item->>'submission'
          when 'submit' then item->>'version' when 'revise' then item->>'version'
          when 'approval' then item->>'approval' else item->>'project' end as destination,
        case when item->>'kind'='request' then item->>'reviewer'
          when item->>'kind' in ('peer','prepare','designer') then item->>'turn' end as detail
      from jsonb_array_elements(payload->'items') item
    ), differences as (
      (select * from expected except all select * from actual)
      union all
      (select * from actual except all select * from expected)
    )
    select string_agg(distinct coalesce(kind,'unknown'),', ') into mismatch from differences;
    if mismatch is not null then
      raise exception 'Pending tasks mismatch for % (%)',viewer.role,mismatch;
    end if;
  end loop;
  if checked=0 then raise exception 'Need an active account for this integration test'; end if;
end $test$;
select 'PASS: signed-in account scope, pending task destinations, flower queue and exact counts' as checks;
rollback;
