-- Prior decisions from the contest's manually reviewed neighbourhood reading list.
-- The database records the import time. No individual mentor or earlier date is inferred.
alter table private.flower_review_events
  add column if not exists review_origin text not null default 'mentor'
  check (review_origin = 'mentor' or
         (review_origin = 'reading_list' and revision = 1 and decision = 'accepted' and mentor_id is null));

with reading_list(flower_key) as (
  values
    ('TOI-2001-3f943f1c11db7f9a'),
    ('TOI-2007-dc2f35d8487617e3'),
    ('TOI-2008-4912d373bbebe2f8'),
    ('TOI-2009-11e5fdf3c0a421b5'),
    ('TOI-2010-1a34e092dc9b6ab4'),
    ('TOI-2011-130de55fc70585b1'),
    ('TOI-2012-152e8929fb227fef'),
    ('TOI-2014-d74edced7ed08078'),
    ('TOI-2015-324c6c5f0b2c94a9'),
    ('TOI-2016-e987d3f9392a2886'),
    ('TOI-2017-5e02c374aac7f5db'),
    ('TOI-2018-a72ca8a749e7d849'),
    ('TOI-2019-494c5daa3cdc873b'),
    ('TOI-2020-a5a3df16eaf838f0'),
    ('TOI-2021-07d9ef4cae4250f8'),
    ('TOI-2022-d02c5298605153af'),
    ('TOI-2023-bf57d2b8c3c778cc'),
    ('TOI-2024-f3d2f94ef96ff7fa'),
    ('TOI-2026-fb2ec25adc268203'),
    ('TOI-2027-9ca6da308b409ae8'),
    ('TOI-2029-920509318a1f65e2'),
    ('TOI-2031-31dbb1da8182c74b'),
    ('TOI-2032-d65f620a4652899a'),
    ('TOI-2033-b215a9b8cb1f5318'),
    ('TOI-2035-5582d3e0e8e2152f'),
    ('TOI-2037-6d84524a5ff3034c'),
    ('TOI-2038-71ec872ef236e16b'),
    ('TOI-2039-ddab4857e364b7ea'),
    ('TOI-2040-60a7023ac11df602'),
    ('TOI-2041-f9d29b2918bc20b7'),
    ('TOI-2042-b7fb7ea15e397318'),
    ('TOI-2044-c157618f22959647'),
    ('TOI-2045-94d7a61090e28748'),
    ('TOI-2046-ff8832037b0216de')
), new_keys as (
  insert into private.flower_catalogue (flower_key)
  select flower_key from reading_list
  on conflict (flower_key) do nothing
  returning flower_key
)
insert into private.flower_review_events
  (flower_key, revision, decision, mentor_name, review_origin)
select flower_key, 1, 'accepted', 'DTK Dutta Contest reading list', 'reading_list'
from new_keys;

create or replace view flower_access.public_decisions with (security_barrier=true) as
  with latest as (
    select distinct on (e.flower_key)
      e.flower_key, e.revision, e.decision, e.mentor_name, e.mentor_id, e.reviewed_at, e.review_origin
    from private.flower_review_events as e
    join private.flower_catalogue as c on c.flower_key = e.flower_key and c.active
    order by e.flower_key, e.revision desc
  )
  select l.flower_key as key, l.decision as status,
    case when l.decision = 'accepted' and p.id is not null then l.mentor_name end as reviewer,
    case when l.decision = 'accepted' and l.review_origin = 'mentor' then l.reviewed_at end as "at",
    l.revision as rev, l.review_origin as origin
  from latest as l
  left join public.profiles as p on p.id = l.mentor_id
    and p.role = 'mentor' and p.approved_at is not null
  where l.decision <> 'pending';
revoke all on flower_access.public_decisions from public, anon, authenticated;
grant select on flower_access.public_decisions to anon, authenticated;

create or replace function public.flower_statuses()
returns jsonb
language sql stable security invoker
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'key', d.key, 'status', d.status, 'reviewer', d.reviewer, 'at', d."at", 'rev', d.rev, 'origin', d.origin
  ) order by d.key), '[]'::jsonb)
  from flower_access.public_decisions as d;
$$;

-- One JSON value preserves a full review history beyond PostgREST's row cap.
create or replace function private.flower_reviews()
returns jsonb
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not exists (
    select from public.profiles as p where p.id = auth.uid()
      and p.role = 'mentor' and p.approved_at is not null
  ) then
    raise exception 'Please sign in as an approved mentor.' using errcode = '42501';
  end if;

  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'key', e.flower_key, 'status', e.decision, 'reviewer', e.mentor_name,
      'at', e.reviewed_at, 'rev', e.revision, 'comment', e.mentor_comment, 'origin', e.review_origin
    ) order by e.reviewed_at desc, e.revision desc, e.flower_key), '[]'::jsonb)
    from private.flower_review_events as e
  );
end;
$$;

revoke all on function private.flower_reviews() from public, anon, authenticated;
grant execute on function private.flower_reviews() to authenticated;
revoke all on function public.flower_statuses() from public, anon, authenticated;
grant execute on function public.flower_statuses() to anon, authenticated;
notify pgrst, 'reload schema';
