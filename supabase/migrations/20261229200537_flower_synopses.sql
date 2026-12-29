-- A revision only changes the synopsis. Version 0 is the text distributed
-- with the tree. Reviews, including pending and imported ones, stay intact.
create table private.flower_synopsis_revisions (
  flower_key text not null references private.flower_catalogue(flower_key),
  version integer not null check (version > 0),
  summary text not null check (char_length(summary) between 1 and 4000 and summary ~ '[^[:space:]]'),
  editor_id uuid references public.profiles(id) on delete set null,
  edited_at timestamptz not null default clock_timestamp(),
  primary key (flower_key, version)
);
create index flower_synopsis_editor_idx on private.flower_synopsis_revisions(editor_id);
alter table private.flower_synopsis_revisions enable row level security;
revoke all on private.flower_synopsis_revisions from public, anon, authenticated;
create policy synopsis_no_direct_access on private.flower_synopsis_revisions
  for all to anon, authenticated using (false) with check (false);

-- Expose only current wording, never the editor or earlier revisions. A
-- visitor may read pending flowers too, but not ones on the ground.
create function flower_access.synopses(p_staff boolean)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_staff is true then
    if private.current_portal_role() is distinct from 'mentor' or not exists (
      select from public.profiles where id = auth.uid() and role = 'mentor' and approved_at is not null
    ) then
      raise exception 'Approved mentor sign-in required.' using errcode = '42501';
    end if;
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'key', s.flower_key, 'summary', s.summary, 'version', s.version
    ) order by s.flower_key), '[]'::jsonb)
    from (
      select distinct on (r.flower_key) r.flower_key, r.summary, r.version
      from private.flower_synopsis_revisions r
      join private.flower_catalogue c on c.flower_key = r.flower_key and c.active
      where p_staff is true or not exists (
        select from flower_access.public_decisions d where d.key = r.flower_key and d.status = 'rejected'
      )
      order by r.flower_key, r.version desc
    ) s
  );
end;
$$;

create function private.save_flower_synopsis(p_key text, p_summary text, p_expected integer)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  latest integer;
  wording text := regexp_replace(p_summary, '^[[:space:]]+|[[:space:]]+$', '', 'g');
begin
  if private.current_portal_role() is distinct from 'mentor' then
    raise exception 'Approved mentor sign-in required.' using errcode = '42501';
  end if;
  perform 1 from public.profiles p
    where p.id = actor and p.role = 'mentor' and p.approved_at is not null for share;
  if not found then
    raise exception 'Approved mentor sign-in required.' using errcode = '42501';
  end if;
  if wording is null or char_length(wording) not between 1 and 4000 or p_expected is null or p_expected < 0 then
    raise exception 'Check the synopsis and version.' using errcode = '22023';
  end if;
  -- Lock the catalogue row even for the first edit, when no revision exists.
  perform 1 from private.flower_catalogue c where c.flower_key = p_key and c.active for update;
  if not found then
    raise exception 'This flower is unavailable.' using errcode = '22023';
  end if;
  select coalesce(max(r.version), 0) into latest
    from private.flower_synopsis_revisions r where r.flower_key = p_key;
  if latest <> p_expected then
    raise exception 'The synopsis has changed.' using errcode = 'PT409';
  end if;
  insert into private.flower_synopsis_revisions(flower_key, version, summary, editor_id)
    values (p_key, latest + 1, wording, actor);
  return jsonb_build_object('key', p_key, 'summary', wording, 'version', latest + 1);
end;
$$;

create function public.flower_synopses(p_staff boolean default false)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select flower_access.synopses(p_staff) $$;

create function public.save_flower_synopsis(p_key text, p_summary text, p_expected integer)
returns jsonb language sql security invoker set search_path = ''
as $$ select private.save_flower_synopsis(p_key, p_summary, p_expected) $$;

revoke all on function flower_access.synopses(boolean), public.flower_synopses(boolean),
  private.save_flower_synopsis(text,text,integer), public.save_flower_synopsis(text,text,integer)
  from public, anon, authenticated;
grant execute on function flower_access.synopses(boolean), public.flower_synopses(boolean)
  to anon, authenticated;
grant execute on function private.save_flower_synopsis(text,text,integer), public.save_flower_synopsis(text,text,integer)
  to authenticated;
notify pgrst, 'reload schema';
