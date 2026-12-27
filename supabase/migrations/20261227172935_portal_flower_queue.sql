-- Use the same shared queue as the Tree of Inquiry. The public decisions view
-- includes only the latest active accepted or rejected decisions. New flowers
-- and those reopened for review are therefore both pending.
create function private.portal_flower_queue() returns jsonb
language plpgsql stable security definer set search_path = '' as $queue$
declare
  remaining integer;
begin
  if not exists (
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
$queue$;
revoke all on function private.portal_flower_queue() from public,anon,authenticated;
grant execute on function private.portal_flower_queue() to authenticated;

-- Older portal tabs ignore the optional count and keep displaying their tasks.
create or replace function public.portal_pending_tasks() returns jsonb
language sql stable security invoker set search_path = '' as $rpc$
  select private.portal_pending_tasks() || private.portal_flower_queue()
$rpc$;
revoke all on function public.portal_pending_tasks() from public,anon,authenticated;
grant execute on function public.portal_pending_tasks() to authenticated;
