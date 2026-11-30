-- Publishing workbook versions is a privileged server operation. PostgreSQL
-- grants function execution to PUBLIC by default, and Supabase default grants
-- may also grant it directly to API roles.
revoke execute on function public.publish_workbook_version(uuid, uuid) from public, anon, authenticated;
grant execute on function public.publish_workbook_version(uuid, uuid) to service_role;
