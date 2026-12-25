-- Workbook design is independent of the student-facing workbook_versions library.
-- Deploy through Supabase migrations. Only the authenticated edge handler uses these tables.
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

insert into storage.buckets(id,name,public,file_size_limit)
values ('workbook-studio','workbook-studio',false,15728640);

create table public.studio_projects(
  id uuid primary key default gen_random_uuid(),
  owner uuid not null references public.profiles(id),
  title text not null, i smallint not null check (i between 0 and 99),
  chapter text not null, weeks smallint not null check (weeks in (1,2)),
  starts date not null, ends date not null, check(ends-starts=7*weeks-1),
  topic text not null check(length(btrim(topic)) between 1 and 160),
  idea text not null check(length(btrim(idea)) between 1 and 12000),
  target smallint not null check(target between 1 and 4),
  created_at timestamptz not null default now(),
  turn integer not null default 0, changed_at timestamptz not null default now(),
  done boolean not null default false,
  exclude using gist (daterange(starts,ends,'[]') with &&)
);
create index studio_projects_owner on public.studio_projects(owner);

create table public.studio_documents(
  project uuid not null references public.studio_projects on delete cascade,
  n integer not null check(n>=0), actor uuid not null references public.profiles(id),
  name text not null, label text not null, path text unique not null,
  text_content text check(length(text_content)<=200000),
  changes boolean not null default false, created_at timestamptz not null default now(),
  primary key(project,n)
);
create index studio_documents_actor on public.studio_documents(actor);
create table public.studio_mail(
  id uuid primary key default gen_random_uuid(),
  project uuid not null references public.studio_projects on delete cascade,
  turn integer not null check(turn>0 and turn%2=1),
  kind text not null check(kind in ('Ready','Reminder','Personal')),
  body text check(length(body) between 1 and 5000),
  created_at timestamptz not null default now(), due_at timestamptz not null default now(),
  status text not null default 'queued' check(status in ('queued','sending','sent','cancelled','failed')),
  attempts int not null default 0, sent_at timestamptz, last_attempt timestamptz,
  check((kind='Personal')=(body is not null))
);
create unique index studio_mail_automatic on public.studio_mail(project,turn,kind,created_at) where kind<>'Personal';
create index studio_mail_project on public.studio_mail(project,turn);
create index studio_mail_due on public.studio_mail(due_at) where status='queued';
create table public.studio_hidden(
  project uuid not null references public.studio_projects on delete cascade,
  key text not null check(length(key)<=80), primary key(project,key)
);
-- One-use worker tickets expire in two minutes. No service key in scheduled SQL.
create table public.studio_tickets(
  id uuid primary key default gen_random_uuid(),
  expires_at timestamptz not null default now()+interval '2 minutes',
  probe boolean not null default false
);
create table public.studio_health(
  singleton boolean primary key default true check(singleton),
  checked_at timestamptz not null default now(), provider text not null
);
create table public.studio_cleanup(
  path text primary key, created_at timestamptz not null default now()
);
do $permissions$
declare t text;
begin
 foreach t in array array['studio_projects','studio_documents','studio_mail','studio_hidden','studio_tickets','studio_health','studio_cleanup'] loop
   execute format('alter table public.%I enable row level security',t);
   execute format('revoke all on public.%I from public,anon,authenticated',t);
   execute format('grant select,insert,update,delete on public.%I to service_role',t);
 end loop;
end $permissions$;

create function private.studio_advance() returns trigger
language plpgsql security invoker set search_path='' as $$
declare
  p public.studio_projects%rowtype;
  staff boolean;
  finished boolean;
begin
  select * into strict p from public.studio_projects where id=new.project for update;
  if p.done or p.turn<>new.n then
    raise exception 'That task has already changed.' using errcode='40001';
  end if;
  select role='admin' into staff from public.profiles
  where id=new.actor and (role='admin' or (role='mentor' and approved_at is not null));
  if staff is null or (p.turn%2=0 and not staff) or (p.turn%2=1 and new.actor<>p.owner)
  then raise insufficient_privilege; end if;
  if new.changes and (new.n<7 or new.n%2=0) then raise check_violation; end if;
  finished:=new.n>=7 and new.n%2=1 and not new.changes;
  new.created_at:=clock_timestamp();
  update public.studio_projects set turn=turn+1,changed_at=new.created_at,done=finished where id=new.project;
  update public.studio_mail set status='cancelled' where project=new.project and status='queued';
  if new.n%2=0 then
    insert into public.studio_mail(project,turn,kind,created_at) values(new.project,new.n+1,'Ready',new.created_at);
  end if;
  return new;
end $$;
create trigger studio_advance before insert on public.studio_documents for each row execute function private.studio_advance();

create function private.studio_collect() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 insert into public.studio_cleanup(path) values(old.path) on conflict do nothing;
 return old;
end $$;
create trigger studio_collect after delete on public.studio_documents for each row execute function private.studio_collect();

create function private.studio_friday() returns void
language plpgsql security invoker set search_path='' as $$
declare
 tick timestamptz := date_trunc('hour',now(),'UTC');
begin
 if extract(isodow from tick at time zone 'UTC')<>5 or extract(hour from tick at time zone 'UTC')<>22 then return; end if;
 insert into public.studio_mail(project,turn,kind,created_at)
 select id,turn,'Reminder',tick from public.studio_projects
 where not done and turn%2=1 and changed_at<tick
 on conflict do nothing;
end $$;

-- Run as the scheduler or from the narrowly scoped queue triggers, never from the browser.
create function private.studio_dispatch(check_provider boolean default false) returns bigint
language plpgsql security definer set search_path='' as $$
declare
 ticket uuid;
 request_id bigint;
begin
 delete from public.studio_tickets where expires_at<=now();
 update public.studio_mail set status='failed' where status='sending' and last_attempt<now()-interval '15 minutes';
 if not check_provider and not exists(select 1 from public.studio_mail where status='queued' and due_at<=now())
   and not exists(select 1 from public.studio_cleanup) then return null; end if;
 insert into public.studio_tickets(probe) values(check_provider) returning id into ticket;
 select net.http_post(
   url:='https://nkxfrjmutoqlcqxubctr.supabase.co/functions/v1/workbook-studio',
   headers:=jsonb_build_object('Content-Type','application/json','x-studio-task',ticket::text),
   body:='{}'::jsonb,timeout_milliseconds:=45000
 ) into request_id;
 return request_id;
end $$;
create function private.studio_notify() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 perform private.studio_dispatch(false);
 return null;
exception when others then
 -- The retry job will pick up any queued work after a temporary scheduler outage.
 return null;
end $$;
revoke all on function private.studio_dispatch(boolean),private.studio_notify(),private.studio_collect(),private.studio_friday(),private.studio_advance() from public,anon,authenticated;
grant usage on schema private to service_role;
grant execute on function private.studio_dispatch(boolean) to service_role;
create trigger studio_notify after insert on public.studio_mail for each statement execute function private.studio_notify();
create trigger studio_cleanup_notify after delete on public.studio_projects for each statement execute function private.studio_notify();
select cron.schedule('dtk-studio-friday-est','0 22 * * 5','select private.studio_friday()');
select cron.schedule('dtk-studio-queue','*/5 * * * *','select private.studio_dispatch(false)');
