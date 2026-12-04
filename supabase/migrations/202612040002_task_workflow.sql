begin;

alter table public.calendar_members drop constraint calendar_members_role_check;
alter table public.calendar_members add check (role in ('owner', 'viewer', 'teammate'));

alter table public.tasks
  add column legacy_id text check (char_length(legacy_id) between 1 and 200),
  add column request_id uuid unique,
  add column assignment_status text check (assignment_status in ('pending', 'accepted', 'declined', 'completed')),
  add column assigner_id uuid references auth.users(id) on delete set null,
  add column assigner_email text,
  add column requested_minutes integer check (requested_minutes between 1 and 60000),
  add column estimated_minutes integer check (estimated_minutes between 1 and 60000),
  add column remaining_minutes integer check (remaining_minutes between 0 and 60000),
  add column deadline date check (isfinite(deadline)),
  add column revision integer not null default 0,
  add unique (owner_id, month_start, legacy_id),
  add check (
    (assignment_status is null and request_id is null and assigner_id is null and assigner_email is null
      and deadline is null and requested_minutes is null and estimated_minutes is null and remaining_minutes is null)
    or
    (assignment_status is not null and request_id is not null and assigner_email is not null
      and deadline is not null and requested_minutes is not null and legacy_id is null and (
        (assignment_status in ('pending', 'declined') and not completed
          and estimated_minutes is null and remaining_minutes is null)
        or (assignment_status = 'accepted' and not completed and estimated_minutes is not null
          and remaining_minutes is not null and remaining_minutes > 0)
        or (assignment_status = 'completed' and completed and estimated_minutes is not null
          and remaining_minutes is not null and remaining_minutes = 0)
      ))
  );

revoke insert, update on public.tasks from authenticated;
grant insert (owner_id, month_start, task_text, completed, priority) on public.tasks to authenticated;
grant update (completed, priority) on public.tasks to authenticated;

drop policy owner_manages_tasks on public.tasks;
create policy owner_reads_tasks on public.tasks for select to authenticated
  using (owner_id = (select auth.uid()) and exists (
    select 1 from public.calendar_members where role = 'owner'
  ));
create policy owner_adds_checklist_tasks on public.tasks for insert to authenticated
  with check (assignment_status is null and owner_id = (select auth.uid()) and exists (
    select 1 from public.calendar_members where role = 'owner'
  ));
create policy owner_updates_checklist_tasks on public.tasks for update to authenticated
  using (assignment_status is null and owner_id = (select auth.uid()) and exists (
    select 1 from public.calendar_members where role = 'owner'
  ))
  with check (assignment_status is null and owner_id = (select auth.uid()));
create policy owner_deletes_checklist_tasks on public.tasks for delete to authenticated
  using (assignment_status is null and owner_id = (select auth.uid()) and exists (
    select 1 from public.calendar_members where role = 'owner'
  ));

alter table public.monthly_notes add check (
  isfinite(month_start) and extract(day from month_start) = 1
) not valid;
alter table public.tasks add check (isfinite(month_start) and task_text ~ '[^[:space:]]') not valid;

create function public.submit_calendar_task(
  submission_id uuid, description text, effort_minutes integer, due_date date
) returns void language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  actor_role text;
  actor_email text;
  calendar_owner uuid;
begin
  select m.role, u.email into actor_role, actor_email
  from public.calendar_members m join auth.users u on u.id = m.user_id
  where m.user_id = actor and u.email_confirmed_at is not null
    and (u.banned_until is null or u.banned_until <= now());

  if actor_role is null or actor_role not in ('owner', 'teammate') or actor_email is null then
    raise exception 'This account cannot submit tasks.' using errcode = '42501';
  end if;
  if submission_id is null or due_date is null or not isfinite(due_date)
    or due_date < (now() at time zone 'Asia/Kolkata')::date then
    raise exception 'Choose a deadline of today or later.' using errcode = '22023';
  end if;
  if description is null or description !~ '[^[:space:]]'
    or char_length(btrim(description)) not between 1 and 160
    or effort_minutes is null or effort_minutes not between 1 and 60000 then
    raise exception 'Enter a task description and valid estimated minutes.' using errcode = '22023';
  end if;
  select user_id into calendar_owner from public.calendar_members where role = 'owner';
  if calendar_owner is null then
    raise exception 'Calendar owner is missing.';
  end if;

  insert into public.tasks (
    owner_id, month_start, task_text, request_id, assignment_status, assigner_id, assigner_email,
    requested_minutes, estimated_minutes, remaining_minutes, deadline
  ) values (
    calendar_owner, date_trunc('month', due_date::timestamp)::date, btrim(description),
    submission_id, case when actor_role = 'owner' then 'accepted' else 'pending' end, actor, actor_email,
    effort_minutes, case when actor_role = 'owner' then effort_minutes end,
    case when actor_role = 'owner' then effort_minutes end, due_date
  ) on conflict (request_id) do nothing;
  if not found and not exists (
    select 1 from public.tasks
    where request_id = submission_id and assigner_id = actor and owner_id = calendar_owner
      and task_text = btrim(description) and requested_minutes = effort_minutes and deadline = due_date
  ) then
    raise exception 'Submission ID is already in use.' using errcode = '23505';
  end if;
end;
$$;

create function public.update_calendar_task(
  task_id uuid, expected_revision integer, action text, effort_minutes integer default null
) returns void language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  next_status text;
  required_status text;
begin
  if not exists (select 1 from public.calendar_members where user_id = actor and role = 'owner') then
    raise exception 'Only the calendar owner can update tasks.' using errcode = '42501';
  end if;
  case action
    when 'accept' then
      required_status := 'pending';
      next_status := 'accepted';
      if effort_minutes is null or effort_minutes not between 1 and 60000 then
        raise exception 'Enter valid estimated minutes.' using errcode = '22023';
      end if;
    when 'decline' then
      required_status := 'pending';
      next_status := 'declined';
    when 'progress' then
      required_status := 'accepted';
      if effort_minutes is null or effort_minutes not between 0 and 60000 then
        raise exception 'Enter valid remaining minutes.' using errcode = '22023';
      end if;
      next_status := case when effort_minutes = 0 then 'completed' else 'accepted' end;
    else raise exception 'Invalid task action.' using errcode = '22023';
  end case;

  update public.tasks
  set assignment_status = next_status,
      estimated_minutes = case when action = 'accept' then effort_minutes else estimated_minutes end,
      remaining_minutes = case when action in ('accept', 'progress') then effort_minutes else null end,
      completed = next_status = 'completed',
      revision = revision + 1
  where id = task_id and owner_id = actor
    and assignment_status = required_status and revision = expected_revision;
  if not found then
    raise exception 'Task changed or is unavailable. Refresh and try again.' using errcode = '40001';
  end if;
end;
$$;

create function public.import_calendar_journal(checklist jsonb, notes jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
begin
  if not exists (select 1 from public.calendar_members where user_id = actor and role = 'owner') then
    raise exception 'Only the calendar owner can import the journal.' using errcode = '42501';
  end if;
  if jsonb_typeof(checklist) is distinct from 'array' or jsonb_typeof(notes) is distinct from 'array'
    or jsonb_array_length(checklist) > 5000 or jsonb_array_length(notes) > 6 then
    raise exception 'Invalid journal import.' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_to_recordset(checklist) as incoming(month_start date, legacy_id text)
    where month_start is null or month_start not between date '2026-12-01' and date '2027-05-01'
      or legacy_id is null
  ) or exists (
    select 1 from jsonb_to_recordset(notes) as incoming(month_start date)
    where month_start is null or month_start not between date '2026-12-01' and date '2027-05-01'
  ) then
    raise exception 'Invalid journal month or task ID.' using errcode = '22023';
  end if;

  insert into public.tasks (owner_id, month_start, legacy_id, task_text, completed, priority)
  select actor, month_start, legacy_id, task_text, completed, priority
  from jsonb_to_recordset(checklist)
    as incoming(month_start date, legacy_id text, task_text text, completed boolean, priority boolean)
  on conflict (owner_id, month_start, legacy_id) do nothing;

  insert into public.monthly_notes (owner_id, month_start, note_text)
  select actor, month_start, note_text
  from jsonb_to_recordset(notes) as incoming(month_start date, note_text text)
  on conflict (owner_id, month_start) do nothing;
end;
$$;

revoke all on function public.submit_calendar_task(uuid,text,integer,date),
  public.update_calendar_task(uuid,integer,text,integer),
  public.import_calendar_journal(jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.submit_calendar_task(uuid,text,integer,date),
  public.update_calendar_task(uuid,integer,text,integer),
  public.import_calendar_journal(jsonb,jsonb) to authenticated;

commit;
