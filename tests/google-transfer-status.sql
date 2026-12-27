-- Exercise actual grants, role filtering and the current staging inventory without writes.
begin isolation level repeatable read read only;
do $check$
declare
  owner_role name:=current_user;
  viewer record;
  level_name text;
  observed jsonb;
  f jsonb;
  checked int := 0;
begin
  if has_function_privilege('anon','public.portal_transfer_status()','execute')
    or has_function_privilege('authenticated','public.publish_workbook_version(uuid,uuid)','execute')
    or has_function_privilege('authenticated','private.studio_dispatch(boolean)','execute')
    or has_table_privilege('authenticated','public.studio_health','select')
    then raise exception 'Transfer grants are incorrect'; end if;

  for viewer in select id,role,approved_at from public.profiles loop
    foreach level_name in array array['aal1','aal2'] loop
      perform set_config('request.jwt.claim.sub',viewer.id::text,true);
      perform set_config('request.jwt.claims',
        jsonb_build_object('sub',viewer.id,'role','authenticated','aal',level_name)::text,true);
      perform set_config('role','authenticated',true);
      observed := public.portal_transfer_status();
      perform set_config('role',owner_role,true);
      if jsonb_typeof(observed->'pending') is distinct from 'array' then raise exception 'Missing list'; end if;
      if observed ? 'health' and (viewer.role<>'admin' or level_name<>'aal2') then
        raise exception 'Service diagnostics escaped admin access';
      end if;
      if viewer.role='admin' and level_name='aal2' and exists(select from public.studio_health)
        and not (observed ? 'health') then raise exception 'Missing diagnostic report'; end if;
      if (viewer.role='mentor_pending' or (viewer.role<>'student' and level_name<>'aal2'))
        and observed<>'{"pending":[]}'::jsonb then raise exception 'Unverified staff access'; end if;
      for f in select * from jsonb_array_elements(observed->'pending') loop
        if f-'{id,kind,subject,name,at,version}'::text[] <> '{}'::jsonb then raise exception 'Unexpected metadata'; end if;
        if not exists(select from public.submissions s where s.student_id=viewer.id and s.id=(f->>'id')::uuid
          and f->>'kind'='submission' and s.status='uploading') and not exists(
          select from public.workbook_versions w where w.uploaded_by=viewer.id and w.id=(f->>'id')::uuid
          and f->>'kind'='workbook' and not w.is_current) then raise exception 'Wrong owner'; end if;
      end loop;
      checked := checked+1;
    end loop;
  end loop;
  if checked=0 then raise exception 'No profiles to test'; end if;
  if (select count(*) from cron.job where jobname='dtk-portal-google-check' and active)<>1
    then raise exception 'Expected one hourly check'; end if;
end $check$;
select 'PASS: isolated recovery and verified admin diagnostics' as result;
rollback;
