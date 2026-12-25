-- Private relay URL and one-use handles for messages already in the studio queue.
create table public.studio_relay (
 singleton boolean primary key default true check (singleton),
 url text not null check (url ~ '^https://script[.]google[.]com/macros/s/[A-Za-z0-9_-]{12,250}/exec$')
);
alter table public.studio_relay enable row level security;
revoke all on public.studio_relay from public, anon, authenticated;
grant select on public.studio_relay to service_role;
alter table public.studio_mail add column relay_token uuid;
create unique index studio_mail_single_delivery on public.studio_mail(relay_token) where relay_token is not null;
