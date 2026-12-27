-- Retry private uploads without changing who can review student work.
alter table public.studio_health
  add column drive_status text,
  add column approval_status text,
  add column google_checked_at timestamptz;

CREATE OR REPLACE FUNCTION public.publish_workbook_version(target_workbook_id uuid, actor_profile_id uuid)
 RETURNS workbook_versions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  target public.workbook_versions%rowtype;
begin
  -- Take the same subject lock (and in the same order) as removal.
  select * into target from public.workbook_versions where id = target_workbook_id;
  if target.id is null then raise exception 'Workbook upload was not found'; end if;
  perform pg_advisory_xact_lock(hashtext('dtk-workbook:' || target.subject_slug));
  select * into target from public.workbook_versions
  where id = target_workbook_id for update;
  if target.id is null then
    raise exception 'Workbook upload was not found';
  end if;
  if actor_profile_id is null or target.uploaded_by is distinct from actor_profile_id then
    raise exception 'Only the mentor who started this workbook upload may publish it';
  end if;
  if target.drive_file_id is null or target.drive_folder_id is null
      or target.pdf_removed_at is not null or target.pdf_removal_pending then
    raise exception 'This file is not available for publication';
  end if;
  if target.is_current then return target; end if;
  if target.staging_path is null or exists (
    select from public.workbook_versions w
    where w.subject_slug=target.subject_slug and w.is_current
      and (w.version_number, w.created_at) >= (target.version_number, target.created_at)
  ) then
    raise exception 'A newer workbook is already available' using errcode='PT409';
  end if;
  update public.workbook_versions
  set is_current = false
  where subject_slug = target.subject_slug and is_current = true;
  update public.workbook_versions
  set is_current = true, uploaded_at = now()
  where id = target_workbook_id
  returning * into target;
  return target;
end;
$function$;

-- Only return the requesting uploader's unfinished, fully staged PDFs.
-- Joined Storage metadata stays private. Never expose object paths, folder
-- IDs, provider responses, approval codes, recipients or OAuth credentials.
create function private.portal_transfer_status() returns jsonb
language plpgsql stable security definer set search_path = '' as $status$
declare
  actor uuid := auth.uid();
  actor_role public.portal_role := private.current_portal_role();
  pending jsonb := '[]'::jsonb;
  health jsonb;
begin
  if actor is null or actor_role is null or actor_role not in ('student','mentor','admin') then
    return jsonb_build_object('pending',pending);
  end if;
  if actor_role='student' then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id',s.id,'subject',s.subject_slug,'name',s.original_filename,
      'kind','submission','at',s.created_at,'version',w.version_number
    ) order by s.created_at desc),'[]'::jsonb) into pending
    from public.submissions s
    join public.workbook_versions w on w.id=s.workbook_version_id and w.is_current
    join storage.objects o on o.bucket_id='portal-staging' and o.name=s.staging_path
    where s.student_id=actor and s.status='uploading' and s.pdf_removed_at is null
      and not s.pdf_removal_pending and w.subject_slug=s.subject_slug
      and not exists(select from public.submissions newer where newer.student_id=actor
        and newer.workbook_version_id=s.workbook_version_id and newer.created_at>s.created_at
        and newer.status<>'uploading' and newer.pdf_removed_at is null);
  elsif private.staff_mfa_verified() and exists(
    select from public.profiles p where p.id=actor and (p.role='admin' or p.approved_at is not null)
  ) then
    select coalesce(jsonb_agg(jsonb_build_object(
      'id',w.id,'subject',w.subject_slug,'name',w.original_filename,
      'kind','workbook','at',w.created_at,'version',w.version_number
    ) order by w.created_at desc),'[]'::jsonb) into pending
    from public.workbook_versions w
    join storage.objects o on o.bucket_id='portal-staging' and o.name=w.staging_path
    where w.uploaded_by=actor and not w.is_current and w.pdf_removed_at is null and not w.pdf_removal_pending
      and not exists(select from public.workbook_versions newer where newer.subject_slug=w.subject_slug
        and newer.is_current and (newer.version_number,newer.created_at)>=(w.version_number,w.created_at));

    if actor_role='admin' then
      select jsonb_build_object(
        'checked',h.google_checked_at,'drive',h.drive_status,'approvals',h.approval_status,
        'studio',h.provider,'mailChecked',h.checked_at,
        'late',(select count(*) from public.studio_mail m where
          (m.status='queued' and m.due_at<now()-interval '15 minutes') or
          (m.status='sending' and m.last_attempt<now()-interval '15 minutes')),
        'unconfirmed',(select count(*) from public.studio_mail m where m.status='failed'
          and m.last_attempt>now()-interval '7 days'),
        'staged',(select count(*) from storage.objects o where o.bucket_id='portal-staging'
          and o.created_at < now()-interval '2 hours')
      ) into health from public.studio_health h where h.singleton;
    end if;
  end if;
  return jsonb_strip_nulls(jsonb_build_object('pending',pending,'health',health));
end $status$;
revoke all on function private.portal_transfer_status() from public,anon,authenticated;
grant execute on function private.portal_transfer_status() to authenticated;
create function public.portal_transfer_status() returns jsonb
language sql stable security invoker set search_path = '' as $status$
  select private.portal_transfer_status()
$status$;
revoke all on function public.portal_transfer_status() from public,anon,authenticated;
grant execute on function public.portal_transfer_status() to authenticated;

-- The existing server-only dispatcher issues a one-use, probe-only ticket.
-- Run away from the Friday batch. The regular five-minute worker is unchanged.
select cron.schedule('dtk-portal-google-check','17 * * * *','select private.studio_dispatch(true)');
