-- Peer review is independent of the owner's turn, mail queue and final sign-off.
create table public.studio_reviewers (
  project uuid not null references public.studio_projects(id) on delete cascade,
  reviewer uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','approved','declined','removed','withdrawn')),
  changed_at timestamptz not null default clock_timestamp(),
  primary key (project, reviewer)
);
create index studio_reviewers_person on public.studio_reviewers(reviewer,project);
create table public.studio_feedback (
  id uuid primary key default gen_random_uuid(),
  project uuid not null,
  draft integer not null check (draft >= 2 and draft % 2 = 0),
  author uuid references public.profiles(id) on delete set null,
  body text check (length(btrim(body)) between 1 and 20000),
  name text, path text unique,
  created_at timestamptz not null default clock_timestamp(),
  foreign key (project,draft) references public.studio_documents(project,n) on delete cascade,
  check ((name is null) = (path is null) and (body is not null or path is not null))
);
create index studio_feedback_draft on public.studio_feedback(project,draft,created_at);
create index studio_feedback_author on public.studio_feedback(author);
alter table public.studio_reviewers enable row level security;
alter table public.studio_feedback enable row level security;
revoke all on public.studio_reviewers, public.studio_feedback from public, anon, authenticated, service_role;
grant select,insert,update on public.studio_reviewers to service_role;
grant select,insert on public.studio_feedback to service_role;

-- Lock the same project row as studio_advance so feedback cannot land on a
-- superseded draft. Actor identity and owner decisions are checked in the API.
create function private.studio_check_peer() returns trigger language plpgsql
security invoker set search_path='' as $$
declare
  p public.studio_projects%rowtype;
  actor_id uuid;
begin
  select * into strict p from public.studio_projects where id=new.project for update;
  if p.done then raise exception 'Review closed' using errcode='40001'; end if;
  if tg_table_name='studio_feedback' then
    actor_id:=new.author;
    if p.turn<3 or new.draft<>((p.turn-1)/2)*2 then
      raise exception 'Draft changed' using errcode='40001';
    end if;
    if not exists (select from public.studio_reviewers
        where project=p.id and reviewer=actor_id and status='approved') then
      raise insufficient_privilege;
    end if;
  else
    actor_id:=new.reviewer;
    if tg_op='INSERT' and new.status<>'pending' then raise insufficient_privilege; end if;
    if tg_op='UPDATE' then
      if old.project<>new.project or old.reviewer<>new.reviewer or not (
        (old.status='pending' and new.status in ('approved','declined','withdrawn')) or
        (old.status='approved' and new.status in ('removed','withdrawn')) or
        (old.status='withdrawn' and new.status='pending') or
        (old.status in ('declined','removed') and new.status='approved')
      ) then raise insufficient_privilege; end if;
    end if;
    new.changed_at:=clock_timestamp();
    if new.status in ('declined','removed','withdrawn') then return new; end if;
  end if;
  if p.owner=actor_id or not exists (select from public.profiles
    where id=actor_id and (role='admin' or (role='mentor' and approved_at is not null))) then
    raise insufficient_privilege;
  end if;
  return new;
end $$;
revoke all on function private.studio_check_peer() from public, anon, authenticated;
create trigger studio_membership_check before insert or update on public.studio_reviewers
  for each row execute function private.studio_check_peer();
create trigger studio_feedback_check before insert on public.studio_feedback
  for each row execute function private.studio_check_peer();
create trigger studio_feedback_collect after delete on public.studio_feedback
  for each row when (old.path is not null) execute function private.studio_collect();
