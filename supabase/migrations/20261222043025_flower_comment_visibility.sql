-- Opt-in public comments for Tree of Inquiry reviews only.
-- Old reviews and writes from old clients remain private. A comment has its
-- own version so editing an earlier note cannot change the flower's decision.
alter table private.flower_review_events
  add column if not exists comment_public boolean not null default false,
  add column if not exists comment_version integer not null default 1 check (comment_version >= 1),
  add column if not exists comment_edited_at timestamptz;

-- Retain each superseded note for internal audit. Neither the visitor nor
-- the mentor API reads this table, including notes that used to be public.
create table if not exists private.flower_comment_history (
  flower_key text not null,
  revision integer not null,
  comment_version integer not null,
  mentor_comment text not null,
  comment_public boolean not null,
  comment_edited_at timestamptz,
  replaced_at timestamptz not null,
  primary key (flower_key, revision, comment_version),
  foreign key (flower_key, revision)
    references private.flower_review_events(flower_key, revision) on delete cascade
);
alter table private.flower_comment_history enable row level security;
revoke all on private.flower_comment_history from public, anon, authenticated;

-- Shared representation for approved mentors. No client-supplied identity.
create or replace function private.flower_review_payload(e private.flower_review_events)
returns jsonb language sql stable security invoker set search_path = ''
as $$
  select jsonb_build_object(
    'key', (e).flower_key, 'status', (e).decision, 'reviewer', (e).mentor_name,
    'at', (e).reviewed_at, 'rev', (e).revision, 'origin', (e).review_origin,
    'comment', (e).mentor_comment, 'is_public', (e).comment_public,
    'mine', (e).review_origin = 'mentor' and coalesce((e).mentor_id = auth.uid(), false),
    'version', (e).comment_version, 'edited_at', (e).comment_edited_at
  );
$$;
revoke all on function private.flower_review_payload(private.flower_review_events)
  from public, anon, authenticated;

create or replace function private.flower_reviews()
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
begin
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
$$;

create or replace function private.save_flower_review_v2(
  p_key text, p_status text, p_comment text, p_expected integer, p_public boolean
)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  saved jsonb;
  entry private.flower_review_events%rowtype;
begin
  -- Reuse the original approval, input and concurrency checks. Its locks
  -- remain held until commit. Only this new review can opt into publication.
  saved := private.save_flower_review(p_key, p_status, p_comment, p_expected);
  update private.flower_review_events as e
  set comment_public = p_public is true and e.mentor_comment ~ '[^[:space:]]'
  where e.flower_key = p_key and e.revision = (saved->>'rev')::integer
    and e.mentor_id = auth.uid() and e.review_origin = 'mentor'
  returning e.* into strict entry;
  return private.flower_review_payload(entry);
end;
$$;

create or replace function private.edit_flower_comment(
  p_key text, p_rev integer, p_comment text, p_public boolean, p_version integer
)
returns jsonb language plpgsql volatile security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  entry private.flower_review_events%rowtype;
  note text := btrim(coalesce(p_comment, ''));
  changed_at timestamptz;
begin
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
$$;

-- Keep the public comment reader separate from flower_statuses. No access
-- to schema private is granted to visitors. A fallen flower may have an
-- explicitly shared note, but no decision, account ID or hidden text is sent.
create or replace function flower_access.visible_comments(p_key text)
returns jsonb language sql stable security definer set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'reviewer', e.mentor_name, 'comment', e.mentor_comment,
    'at', e.reviewed_at, 'edited_at', e.comment_edited_at
  ) order by e.revision desc), '[]'::jsonb)
  from private.flower_review_events as e
  join private.flower_catalogue as c on c.flower_key = e.flower_key and c.active
  join public.profiles as p on p.id = e.mentor_id
    and p.role = 'mentor' and p.approved_at is not null
  where e.flower_key = p_key and e.review_origin = 'mentor'
    and e.comment_public and e.mentor_comment ~ '[^[:space:]]';
$$;

create or replace function public.flower_comments(p_key text)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select flower_access.visible_comments(p_key); $$;

create or replace function public.save_flower_review_v2(
  p_key text, p_status text, p_comment text, p_expected integer, p_public boolean
)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.save_flower_review_v2(p_key, p_status, p_comment, p_expected, p_public); $$;

create or replace function public.edit_flower_comment(
  p_key text, p_rev integer, p_comment text, p_public boolean, p_version integer
)
returns jsonb language sql volatile security invoker set search_path = ''
as $$ select private.edit_flower_comment(p_key, p_rev, p_comment, p_public, p_version); $$;

revoke all on function
  private.flower_reviews(), private.save_flower_review_v2(text,text,text,integer,boolean),
  private.edit_flower_comment(text,integer,text,boolean,integer),
  public.save_flower_review_v2(text,text,text,integer,boolean),
  public.edit_flower_comment(text,integer,text,boolean,integer),
  flower_access.visible_comments(text), public.flower_comments(text)
from public, anon, authenticated;
grant execute on function
  private.flower_reviews(), private.save_flower_review_v2(text,text,text,integer,boolean),
  private.edit_flower_comment(text,integer,text,boolean,integer),
  public.save_flower_review_v2(text,text,text,integer,boolean),
  public.edit_flower_comment(text,integer,text,boolean,integer)
to authenticated;
grant execute on function flower_access.visible_comments(text), public.flower_comments(text)
to anon, authenticated;
notify pgrst, 'reload schema';
