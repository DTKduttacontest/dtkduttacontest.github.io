-- Staff must complete the second factor in their current Supabase session.
-- Only the verified top-level AAL is authoritative. Missing AAL fails closed.
-- Existing SECURITY DEFINER functions own this helper's execution path.
create function private.staff_mfa_verified() returns boolean
language sql stable security invoker set search_path = '' as $mfa$
  select coalesce((auth.jwt() ->> 'aal') = 'aal2', false)
$mfa$;
revoke all on function private.staff_mfa_verified() from public, anon, authenticated;

-- The profile policy still permits reading one's own row to enroll or challenge.
-- private.is_active_staff() calls this function, as does workbook eligibility.
-- Submissions and feedback inherit the same staff check through their RLS policies.
create or replace function private.current_portal_role() returns public.portal_role
language sql stable security definer set search_path = '' as $role$
  select p.role from public.profiles p
    where p.id = auth.uid()
      and (p.role not in ('mentor','admin') or private.staff_mfa_verified())
$role$;

-- Recheck the current role on staging writes, including uploads begun before
-- a sign-out or a role change. Student submissions still work with AAL1.
CREATE OR REPLACE FUNCTION private.can_stage_portal_pdf(candidate_path text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select exists (
    select 1
    from public.submissions
    where student_id = auth.uid()
      and private.current_portal_role() = 'student'
      and status = 'uploading'
      and drive_file_id is null
      and staging_path = candidate_path
      and created_at > now() - interval '2 hours'
  ) or exists (
    select 1
    from public.workbook_versions
    where uploaded_by = auth.uid()
      and private.is_active_staff()
      and is_current = false
      and drive_file_id is null
      and staging_path = candidate_path
      and created_at > now() - interval '2 hours'
  );
$function$;

-- Both components of the bell are SECURITY DEFINER functions. For staff
-- without AAL2, return the same empty result as an inactive profile.
CREATE OR REPLACE FUNCTION private.portal_pending_tasks()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with me as materialized (
    select id, role from public.profiles
    where id=(select auth.uid()) and (role='student' or private.staff_mfa_verified()) and
      (role in ('student','admin') or (role='mentor' and approved_at is not null))
  ), studio as (
    select p.id, p.title, p.turn, p.rev, p.changed_at, p.target,
      case when p.turn%2=0 then 'prepare' else 'designer' end as kind
    from me join public.studio_projects p on
      ((me.role='admin' and p.turn%2=0) or
       (me.role in ('mentor','admin') and p.owner=me.id and p.turn%2=1))
    where not p.done
    union all
    select t.project, p.title, t.turn, t.rev, t.delivered_at, p.target, 'peer'
      from me join public.studio_peer_tasks t on t.reviewer=me.id
      join public.studio_projects p on p.id=t.project
      where me.role in ('mentor','admin')
  ), pending(item) as (
    -- A previous version, a removed PDF or a staging upload cannot fulfil this version.
    select jsonb_build_object(
      'kind',case when s.status='needs_revision' then 'revise' else 'submit' end,
      'subject',w.subject_slug,'version',w.id,'number',w.version_number,
      'submission',s.id,'since',coalesce(s.updated_at,w.uploaded_at))
      from me join public.workbook_versions w on me.role='student' and w.is_current
      left join lateral (
        select x.id,x.status,x.updated_at from public.submissions x
        where x.student_id=me.id and x.workbook_version_id=w.id and x.subject_slug=w.subject_slug
          and x.status<>'uploading' and x.drive_file_id is not null and x.pdf_removed_at is null
          and not x.pdf_removal_pending
        order by x.submitted_at desc nulls last,x.created_at desc,x.id limit 1
      ) s on true
      where w.drive_file_id is not null and w.pdf_removed_at is null and not w.pdf_removal_pending
        and (s.id is null or s.status='needs_revision')
    union all
    -- Review is shared. Mark reviewed resolves the same item for every staff member.
    select jsonb_build_object('kind','submission','subject',s.subject_slug,'submission',s.id,
        'name',s.student_display_name,'class',s.class_level,'section',s.section,'since',s.submitted_at)
      from me join public.submissions s on me.role in ('mentor','admin')
      where s.status='submitted' and s.drive_file_id is not null and s.pdf_removed_at is null
        and not s.pdf_removal_pending
    union all
    select jsonb_build_object('kind',kind,'project',id,'title',title,'turn',turn,'rev',rev,
      'since',changed_at,'due',case when kind<>'prepare' then changed_at+
        (case turn when 1 then target*7 when 3 then 7 when 5 then 4 else 2 end)*interval '24 hours' end)
      from studio
    union all
    select jsonb_build_object('kind','request','project',p.id,'title',p.title,'rev',p.rev,
        'reviewer',r.reviewer,'name',a.display_name,'revision',r.changed_at,'since',r.changed_at)
      from me join public.studio_projects p on p.owner=me.id and not p.done
      join public.studio_reviewers r on r.project=p.id and r.status='pending'
      join public.profiles a on a.id=r.reviewer
      where me.role in ('mentor','admin') and
        (a.role='admin' or (a.role='mentor' and a.approved_at is not null))
    union all
    select jsonb_build_object('kind','approval','approval',r.id,'name',a.display_name,'since',r.created_at)
      from me join public.mentor_approval_requests r on me.role='admin'
      join public.profiles a on a.id=r.applicant_id
      where r.status='pending' and r.expires_at>now() and a.role='mentor_pending'
  )
  select jsonb_build_object('account',(select id from me),'items',coalesce(jsonb_agg(item),'[]'::jsonb))
    from pending
$function$;

CREATE OR REPLACE FUNCTION private.portal_flower_queue()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  remaining integer;
begin
  if not private.staff_mfa_verified() or not exists (
    select from public.profiles p
    where p.id=auth.uid() and p.role='mentor' and p.approved_at is not null
  ) then
    return '{}'::jsonb;
  end if;

  select count(*) into remaining from private.flower_catalogue c
    where c.active and not exists (
      select from flower_access.public_decisions d where d.key=c.flower_key
    );
  return jsonb_build_object('flowerCount',remaining);
end
$function$;

-- Gate review history and mutations at the innermost privileged function.
-- The v2 writer calls save_flower_review before changing anything else.
-- Public decisions and publicly shared comments remain available as before.
CREATE OR REPLACE FUNCTION private.flower_reviews()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not private.staff_mfa_verified() then
    raise exception 'Verify your sign-in in the portal to review flowers.' using errcode = '42501';
  end if;
  if not exists (
    select from public.profiles as p where p.id = auth.uid()
      and p.role = 'mentor' and p.approved_at is not null
  ) then
    raise exception 'Please sign in as an approved mentor.' using errcode = '42501';
  end if;
  return (
    select coalesce(jsonb_agg(private.flower_review_payload(e)
      order by e.reviewed_at desc, e.revision desc, e.flower_key), '[]'::jsonb)
    from private.flower_review_events as e
  );
end;
$function$;

CREATE OR REPLACE FUNCTION private.save_flower_review(p_key text, p_status text, p_comment text, p_expected integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := auth.uid();
  actor_name text;
  previous_revision integer;
  event_row private.flower_review_events%rowtype;
begin
  if not private.staff_mfa_verified() then
    raise exception 'Verify your sign-in in the portal to review flowers.' using errcode = '42501';
  end if;
  -- The session supplies identity. Profile and key locks last until commit.
  select p.display_name into actor_name
  from public.profiles as p
  where p.id = actor and p.role = 'mentor' and p.approved_at is not null
  for share;
  if not found then
    raise exception 'Please sign in as an approved mentor.' using errcode = '42501';
  end if;

  if p_status is null or p_status not in ('accepted', 'rejected', 'pending')
     or p_expected is null or p_expected < 0 or char_length(coalesce(p_comment,'')) > 2000 then
    raise exception 'Check the decision, revision and 2,000-character comment limit.' using errcode = '22023';
  end if;

  -- Serialize even the first two reviews of the same flower. Other flowers
  -- can still be reviewed concurrently.
  perform 1 from private.flower_catalogue as c
  where c.flower_key = p_key and c.active for update;
  if not found then
    raise exception 'This flower is unavailable. Reload the current tree.' using errcode = '22023';
  end if;

  select coalesce(max(e.revision), 0) into previous_revision
  from private.flower_review_events as e where e.flower_key = p_key;
  if previous_revision <> p_expected then
    raise exception 'Another review was saved. Reload this flower before deciding.' using errcode = 'PT409';
  end if;

  insert into private.flower_review_events
    (flower_key, revision, decision, mentor_id, mentor_name, mentor_comment)
  values
    (p_key, previous_revision + 1, p_status, actor, actor_name, btrim(coalesce(p_comment,'')))
  returning * into event_row;

  return jsonb_build_object(
    'key', event_row.flower_key, 'status', event_row.decision,
    'reviewer', event_row.mentor_name, 'at', event_row.reviewed_at,
    'rev', event_row.revision, 'comment', event_row.mentor_comment
  );
end;
$function$;

CREATE OR REPLACE FUNCTION private.edit_flower_comment(p_key text, p_rev integer, p_comment text, p_public boolean, p_version integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid := auth.uid();
  entry private.flower_review_events%rowtype;
  note text := btrim(coalesce(p_comment, ''));
  changed_at timestamptz;
begin
  if not private.staff_mfa_verified() then
    raise exception 'Verify your sign-in in the portal to review flowers.' using errcode = '42501';
  end if;
  perform 1 from public.profiles as p
    where p.id = actor and p.role = 'mentor' and p.approved_at is not null for share;
  if not found then
    raise exception 'Please sign in as an approved mentor.' using errcode = '42501';
  end if;
  if p_rev is null or p_rev < 1 or p_version is null or p_version < 1
      or char_length(coalesce(p_comment, '')) > 2000 then
    raise exception 'Check the revision, version and 2,000-character limit.' using errcode = '22023';
  end if;
  perform 1 from private.flower_catalogue as c
    where c.flower_key = p_key and c.active for share;
  if not found then
    raise exception 'This flower is unavailable.' using errcode = '22023';
  end if;

  -- Lock the specific review, even when someone else has since reviewed
  -- this flower. Display names alone never establish ownership.
  select e.* into entry from private.flower_review_events as e
  where e.flower_key = p_key and e.revision = p_rev
    and e.mentor_id = actor and e.review_origin = 'mentor'
  for update;
  if not found then
    raise exception 'You can edit only your own comments.' using errcode = '42501';
  end if;
  if entry.comment_version <> p_version then
    raise exception 'This comment has changed. Read the latest version before editing.' using errcode = 'PT409';
  end if;

  changed_at := clock_timestamp();
  insert into private.flower_comment_history
    (flower_key, revision, comment_version, mentor_comment, comment_public, comment_edited_at, replaced_at)
  values
    (entry.flower_key, entry.revision, entry.comment_version, entry.mentor_comment,
     entry.comment_public, entry.comment_edited_at, changed_at);

  update private.flower_review_events as e
  set mentor_comment = note, comment_public = p_public is true and note ~ '[^[:space:]]',
      comment_version = e.comment_version + 1, comment_edited_at = changed_at
  where e.flower_key = p_key and e.revision = p_rev
    and e.mentor_id = actor and e.review_origin = 'mentor' and e.comment_version = p_version
  returning e.* into strict entry;
  return private.flower_review_payload(entry);
end;
$function$;
