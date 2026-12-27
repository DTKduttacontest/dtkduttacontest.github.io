-- Run as the migration owner after installing staff MFA and the flower queue.
-- No writes, delivery attempts, data exports or calls to mutation RPCs.
-- Use a test project with at least one active mentor or admin and one student.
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
  level_name text;
  test_claims jsonb;
  sample_flower text;
  sample_other uuid;
  stage_path text;
  expected_profiles bigint;
  expected_submissions bigint;
  expected_workbooks bigint;
  expected_comments bigint;
  checked_staff integer := 0;
  checked_students integer := 0;
begin
  if has_function_privilege('anon','public.portal_pending_tasks()','execute')
     or not has_function_privilege('authenticated','public.portal_pending_tasks()','execute') then
    raise exception 'Pending tasks must be restricted to signed-in users';
  end if;
  if has_table_privilege('authenticated','public.studio_peer_tasks','select')
     or has_table_privilege('anon','public.studio_peer_tasks','select')
     or not has_table_privilege('service_role','public.studio_peer_tasks','select') then
    raise exception 'Studio worker access changed';
  end if;

  -- The public Tree must remain usable without a portal account.
  select flower_key into sample_flower from private.flower_catalogue where active limit 1;
  perform set_config('request.jwt.claim.sub','',true);
  perform set_config('request.jwt.claims','{"role":"anon"}',true);
  perform set_config('role','anon',true);
  perform public.flower_statuses();
  if sample_flower is not null then
    perform public.flower_comments(sample_flower);
  end if;
  perform set_config('role',caller,true);

  -- Independent check against revision history, including reopened questions.
  select count(*) into pending_flowers from private.flower_catalogue c
  where c.active and coalesce((select e.decision from private.flower_review_events e
    where e.flower_key=c.flower_key order by e.revision desc limit 1),'pending')='pending';
  for viewer in select id,role,approved_at from public.profiles loop
    staff := viewer.role='admin' or (viewer.role='mentor' and viewer.approved_at is not null);
    perform set_config('request.jwt.claim.sub',viewer.id::text,true);
    test_claims := jsonb_build_object('sub',viewer.id,'role','authenticated');
    select id into sample_other from public.submissions
      where student_id is distinct from viewer.id limit 1;
    stage_path := null;
    if staff then
      checked_staff := checked_staff+1;
      select staging_path into stage_path from public.workbook_versions
      where uploaded_by=viewer.id and staging_path is not null and not is_current
        and drive_file_id is null and created_at>now()-interval '2 hours' limit 1;

      -- An AAL1 login and a missing AAL must both fail closed. Reading one's
      -- own profile is necessary so a new mentor can start MFA enrollment.
      foreach level_name in array array['aal1','missing'] loop
        perform set_config('request.jwt.claims',
          (case when level_name='missing' then test_claims
            else test_claims || jsonb_build_object('aal',level_name) end)::text,true);
        perform set_config('role','authenticated',true);
        if private.is_active_staff() or private.current_portal_role() is not null then
          raise exception 'Unverified session kept privileged role for % (%)',viewer.role,level_name;
        end if;
        if (select count(*) from public.profiles)<>1 or not exists(
            select from public.profiles where id=viewer.id and role=viewer.role) then
          raise exception 'Unverified profile access is not self-only for % (%)',viewer.role,level_name;
        end if;
        if exists(select from public.submissions where student_id is distinct from viewer.id)
           or exists(select from public.workbook_versions)
           or exists(select from public.submission_comments c where not exists (
             select from public.submissions s where s.id=c.submission_id and s.student_id=viewer.id)) then
          raise exception 'Unverified session received staff-only data for % (%)',viewer.role,level_name;
        end if;
        if sample_other is not null and (private.can_comment_on_submission(sample_other)
            or private.can_view_submission(sample_other)) then
          raise exception 'Unverified session allowed feedback for % (%)',viewer.role,level_name;
        end if;
        if stage_path is not null and private.can_stage_portal_pdf(stage_path) then
          raise exception 'Unverified session kept staff staging access for % (%)',viewer.role,level_name;
        end if;
        if public.portal_pending_tasks() is distinct from '{"account":null,"items":[]}'::jsonb then
          raise exception 'Unverified session received task data for % (%)',viewer.role,level_name;
        end if;
        begin
          perform public.flower_reviews();
          raise exception 'Unverified session received flower history for % (%)',viewer.role,level_name;
        exception when insufficient_privilege then null;
        end;
        perform set_config('role',caller,true);
      end loop;
    elsif viewer.role='student' then
      checked_students := checked_students+1;
      select staging_path into stage_path from public.submissions
      where student_id=viewer.id and staging_path is not null and status='uploading'
        and drive_file_id is null and created_at>now()-interval '2 hours' limit 1;
    end if;

    -- Compute visibility as the migration owner and compare only totals while
    -- acting as each account. The original task assertions below compare keys.
    select count(*) into expected_profiles from public.profiles where staff or id=viewer.id;
    select count(*) into expected_submissions from public.submissions where staff or student_id=viewer.id;
    select count(*) into expected_workbooks from public.workbook_versions
      where staff or (viewer.role='student' and is_current);
    select count(*) into expected_comments from public.submission_comments c
      where staff or exists(select from public.submissions s where s.id=c.submission_id and s.student_id=viewer.id);
    perform set_config('request.jwt.claims',
      (test_claims || jsonb_build_object('aal',case when staff then 'aal2' else 'aal1' end))::text,true);
    perform set_config('role','authenticated',true);
    if private.is_active_staff() is distinct from staff then
      raise exception 'Incorrect staff status for %',viewer.role;
    end if;
    if (select count(*) from public.profiles)<>expected_profiles
       or (select count(*) from public.submissions)<>expected_submissions
       or (select count(*) from public.workbook_versions)<>expected_workbooks
       or (select count(*) from public.submission_comments)<>expected_comments then
      raise exception 'Unexpected row visibility for %',viewer.role;
    end if;
    if viewer.role='student' and (
         private.current_portal_role() is distinct from 'student'::public.portal_role
         or exists(select from public.submissions where student_id is distinct from viewer.id)
         or exists(select from public.workbook_versions where not is_current)
         or exists(select from public.submissions s where not private.can_comment_on_submission(s.id)
                  or not private.can_view_submission(s.id))) then
      raise exception 'Student access changed at AAL1';
    end if;
    if sample_other is not null and (private.can_view_submission(sample_other) is distinct from staff
      or private.can_comment_on_submission(sample_other) is distinct from staff) then
      raise exception 'Incorrect cross-account feedback access for %',viewer.role;
    end if;
    if stage_path is not null and private.can_stage_portal_pdf(stage_path) is not true then
      raise exception 'Valid staging permission changed for %',viewer.role;
    end if;
    if viewer.role='mentor' and staff then
      perform public.flower_reviews();
    else
      begin
        perform public.flower_reviews();
        raise exception 'Non-reviewer received flower history for %',viewer.role;
      exception when insufficient_privilege then null;
      end;
    end if;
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
  if checked_staff=0 or checked_students=0 then
    raise exception 'Need active staff and student accounts to check both assurance levels';
  end if;
end $test$;
select 'PASS: staff AAL1/missing denial, AAL2 staff and AAL1 student access, public Tree, pending tasks, flower queue and exact counts' as checks;
rollback;
