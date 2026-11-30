-- Run after the migration in an isolated Supabase project. This check is
-- read-only; it does not call the publishing function or alter workbook data.
do $$
declare
  target regprocedure := 'public.publish_workbook_version(uuid,uuid)'::regprocedure;
begin
  if has_function_privilege('anon', target, 'EXECUTE') then
    raise exception 'anon must not be able to publish workbook versions';
  end if;
  if has_function_privilege('authenticated', target, 'EXECUTE') then
    raise exception 'authenticated must not be able to publish workbook versions';
  end if;
  if not has_function_privilege('service_role', target, 'EXECUTE') then
    raise exception 'service_role must be able to publish workbook versions';
  end if;
  if exists (
    select 1
    from pg_proc p,
      lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) acl
    where p.oid = target and acl.grantee = 0 and acl.privilege_type = 'EXECUTE'
  ) then
    raise exception 'PUBLIC must not be able to publish workbook versions';
  end if;
end;
$$;
