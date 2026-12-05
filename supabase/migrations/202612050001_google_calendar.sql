begin;

create table public.google_calendar_connections (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  refresh_token text not null,
  access_token text not null,
  expires_at timestamptz not null,
  connected_at timestamptz not null default now()
);
alter table public.google_calendar_connections enable row level security;
revoke all on public.google_calendar_connections from public, anon, authenticated;
grant select, insert, update, delete on public.google_calendar_connections to service_role;
create policy server_manages_google_calendar_connections on public.google_calendar_connections
  for all to service_role using (true) with check (true);

create table public.google_calendar_event_overrides (
  owner_id uuid not null references auth.users(id) on delete cascade,
  event_id text not null check (char_length(event_id) between 1 and 256),
  event_date date not null,
  overridden boolean not null default true check (overridden),
  created_at timestamptz not null default now(),
  primary key (owner_id, event_id, event_date)
);
alter table public.google_calendar_event_overrides enable row level security;
revoke all on public.google_calendar_event_overrides from public, anon, authenticated;
grant select, insert, update, delete on public.google_calendar_event_overrides to service_role;
grant select, insert, delete on public.google_calendar_event_overrides to authenticated;
create policy owner_reads_google_calendar_overrides on public.google_calendar_event_overrides
  for select to authenticated using (owner_id = (select auth.uid()) and exists (
    select 1 from public.calendar_members where user_id = (select auth.uid()) and role = 'owner'
  ));
create policy owner_adds_google_calendar_overrides on public.google_calendar_event_overrides
  for insert to authenticated with check (owner_id = (select auth.uid()) and overridden and exists (
    select 1 from public.calendar_members where user_id = (select auth.uid()) and role = 'owner'
  ));
create policy owner_removes_google_calendar_overrides on public.google_calendar_event_overrides
  for delete to authenticated using (owner_id = (select auth.uid()) and exists (
    select 1 from public.calendar_members where user_id = (select auth.uid()) and role = 'owner'
  ));

commit;
