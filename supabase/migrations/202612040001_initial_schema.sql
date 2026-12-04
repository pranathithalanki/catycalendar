begin;

create table public.calendar_members (
  user_id uuid primary key references auth.users (id) on delete cascade,
  role text not null check (role in ('owner', 'viewer'))
);

create unique index calendar_single_owner
  on public.calendar_members (role) where role = 'owner';

create table public.availability_days (
  date date primary key,
  available_minutes smallint not null check (available_minutes in (0, 60, 120, 180)),
  status text not null check (status in ('tentative', 'confirmed'))
);

create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id),
  month_start date not null check (extract(day from month_start) = 1),
  task_text text not null check (char_length(btrim(task_text)) between 1 and 160),
  completed boolean not null default false,
  priority boolean not null default false,
  created_at timestamptz not null default now()
);

create index tasks_owner_month on public.tasks (owner_id, month_start);

create table public.monthly_notes (
  owner_id uuid not null references auth.users (id),
  month_start date not null check (extract(day from month_start) = 1),
  note_text text not null,
  primary key (owner_id, month_start)
);

alter table public.calendar_members enable row level security;
alter table public.availability_days enable row level security;
alter table public.tasks enable row level security;
alter table public.monthly_notes enable row level security;

-- Supabase projects can have different default table grants.
revoke all on public.calendar_members, public.availability_days,
  public.tasks, public.monthly_notes from public, anon, authenticated;
grant select on public.calendar_members to authenticated;
grant select on public.availability_days to authenticated;
grant update (available_minutes, status) on public.availability_days to authenticated;
grant select, insert, update, delete on public.tasks, public.monthly_notes to authenticated;

create policy members_read_own_role on public.calendar_members
  for select to authenticated using (user_id = (select auth.uid()));

create policy members_read_availability on public.availability_days
  for select to authenticated using (
    exists (select 1 from public.calendar_members where user_id = (select auth.uid()))
  );

create policy owner_updates_availability on public.availability_days
  for update to authenticated
  using (exists (
    select 1 from public.calendar_members where user_id = (select auth.uid()) and role = 'owner'
  ))
  with check (exists (
    select 1 from public.calendar_members where user_id = (select auth.uid()) and role = 'owner'
  ));

create policy owner_manages_tasks on public.tasks
  for all to authenticated
  using (
    owner_id = (select auth.uid()) and exists (
      select 1 from public.calendar_members where user_id = (select auth.uid()) and role = 'owner'
    )
  )
  with check (
    owner_id = (select auth.uid()) and exists (
      select 1 from public.calendar_members where user_id = (select auth.uid()) and role = 'owner'
    )
  );

create policy owner_manages_notes on public.monthly_notes
  for all to authenticated
  using (
    owner_id = (select auth.uid()) and exists (
      select 1 from public.calendar_members where user_id = (select auth.uid()) and role = 'owner'
    )
  )
  with check (
    owner_id = (select auth.uid()) and exists (
      select 1 from public.calendar_members where user_id = (select auth.uid()) and role = 'owner'
    )
  );

commit;
