-- Derive outstanding work from its source. Opening the bell never marks work done.
-- The RPC has no user parameter and returns no contact details, document paths,
-- approval codes, comments, answers or proposal text.
create function private.portal_pending_tasks() returns jsonb
language sql stable security definer set search_path = '' as $tasks$
  with me as materialized (
    select id, role from public.profiles
    where id=(select auth.uid()) and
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
$tasks$;
revoke all on function private.portal_pending_tasks() from public,anon,authenticated;
grant execute on function private.portal_pending_tasks() to authenticated;

create function public.portal_pending_tasks() returns jsonb
language sql stable security invoker set search_path = '' as $rpc$
  select private.portal_pending_tasks()
$rpc$;
revoke all on function public.portal_pending_tasks() from public,anon,authenticated;
grant execute on function public.portal_pending_tasks() to authenticated;
