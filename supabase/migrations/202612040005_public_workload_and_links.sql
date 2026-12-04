begin;

alter table public.tasks
  add column public_title text check (char_length(btrim(public_title)) between 1 and 160),
  add column assigner_name text check (char_length(btrim(assigner_name)) between 1 and 100),
  add check (public_title is null or (
    assignment_status is not null and assignment_status in ('accepted', 'completed')
  ));

create table public.calendar_assignment_links (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  label text not null check (char_length(btrim(label)) between 1 and 80),
  token_hash bytea not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);
alter table public.calendar_assignment_links enable row level security;
revoke all on public.calendar_assignment_links from public, anon, authenticated, service_role;
alter table public.tasks add column assignment_link_id uuid
  references public.calendar_assignment_links(id) on delete set null;
create index calendar_link_submissions on public.tasks (assignment_link_id, created_at)
  where assignment_link_id is not null;

create function public.manage_calendar_assignment_link(link_action text, link_label text default null, link_id uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  token text;
  link public.calendar_assignment_links%rowtype;
begin
  if not exists (select 1 from public.calendar_members where user_id = actor and role = 'owner') then
    raise exception 'Only the calendar owner can manage assignment links.' using errcode = '42501';
  end if;
  case link_action
    when 'create' then
      if link_label is null or char_length(btrim(link_label)) not between 1 and 80 then
        raise exception 'Enter a link label.' using errcode = '22023';
      end if;
      token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
      insert into public.calendar_assignment_links(owner_id, label, token_hash, expires_at)
        values (actor, btrim(link_label), sha256(convert_to(token, 'UTF8')), now() + interval '7 days')
        returning * into link;
      return jsonb_build_object('id', link.id, 'token', token, 'expires_at', link.expires_at);
    when 'list' then
      return coalesce((select jsonb_agg(jsonb_build_object(
        'id', l.id, 'label', l.label, 'expires_at', l.expires_at
      ) order by l.created_at desc)
        from public.calendar_assignment_links l
        where l.owner_id = actor and l.revoked_at is null and l.expires_at > now()), '[]'::jsonb);
    when 'revoke' then
      update public.calendar_assignment_links set revoked_at = now()
        where id = link_id and owner_id = actor and revoked_at is null;
      return null;
    else raise exception 'Invalid link action.' using errcode = '22023';
  end case;
end;
$$;

create function public.submit_calendar_link_task(
  link_token text, submission_id uuid, description text, effort_minutes integer,
  due_date date, sender_name text, sender_email text
) returns text language plpgsql security definer set search_path = '' as $$
declare link public.calendar_assignment_links%rowtype;
begin
  if link_token is null or link_token !~ '^[0-9a-f]{64}$' then return 'invalid_link'; end if;
  if submission_id is null or description is null or description !~ '[^[:space:]]'
    or char_length(btrim(description)) not between 1 and 160
    or effort_minutes is null or effort_minutes not between 1 and 60000
    or due_date is null or not isfinite(due_date)
    or due_date < (now() at time zone 'Asia/Kolkata')::date
    or sender_name is null or sender_name !~ '[^[:space:]]'
    or char_length(btrim(sender_name)) not between 1 and 100
    or sender_email is null or char_length(sender_email) > 254
    or sender_email !~ '^[^[:space:]@,<>]+@[^[:space:]@,<>]+\.[^[:space:]@,<>]+$'
    then return 'invalid_request';
  end if;

  select * into link from public.calendar_assignment_links l
    where l.token_hash = sha256(convert_to(link_token, 'UTF8')) for update;
  if not found or link.revoked_at is not null or link.expires_at <= clock_timestamp()
    or not exists (select 1 from public.calendar_members where user_id = link.owner_id and role = 'owner')
    then return 'invalid_link';
  end if;
  if exists (select 1 from public.tasks where request_id = submission_id and assignment_link_id = link.id
    and task_text = btrim(description) and requested_minutes = effort_minutes and deadline = due_date
    and assigner_name = btrim(sender_name) and assigner_email = lower(sender_email))
    then return 'received';
  end if;
  if (select count(*) from public.tasks
      where assignment_link_id = link.id and created_at > clock_timestamp() - interval '1 hour') >= 5
    then return 'rate_limited';
  end if;
  insert into public.tasks (owner_id, month_start, task_text, request_id, assignment_status,
    assignment_link_id, assigner_name, assigner_email, requested_minutes, deadline)
  values (link.owner_id, date_trunc('month', due_date::timestamp)::date, btrim(description),
    submission_id, 'pending', link.id, btrim(sender_name), lower(sender_email), effort_minutes, due_date)
  on conflict (request_id) do nothing;
  if not found then return 'conflict'; end if;
  return 'received';
end;
$$;

create function public.edit_calendar_work_details(task_id uuid, expected_revision integer, due_date date, share_title text)
returns void language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid();
begin
  if not exists (select 1 from public.calendar_members where user_id = actor and role = 'owner') then
    raise exception 'Only the calendar owner can edit work details.' using errcode = '42501';
  end if;
  if due_date is null or not isfinite(due_date)
    or (share_title is not null and (share_title !~ '[^[:space:]]' or char_length(btrim(share_title)) > 160))
    then raise exception 'Enter a valid deadline and public title.' using errcode = '22023';
  end if;
  update public.tasks set deadline = due_date, month_start = date_trunc('month', due_date::timestamp)::date,
    public_title = case when assignment_status in ('accepted', 'completed') then btrim(share_title) end,
    revision = revision + 1
    where id = task_id and owner_id = actor and revision = expected_revision
      and assignment_status in ('pending', 'accepted', 'completed');
  if not found then raise exception 'Task changed. Refresh and try again.' using errcode = '40001'; end if;
end;
$$;

create function public.calendar_workload_snapshot()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'observed_at', statement_timestamp(),
    'availability', coalesce((select jsonb_agg(jsonb_build_object(
      'day', date, 'minutes', available_minutes, 'status', status
    ) order by date) from public.availability_days), '[]'::jsonb),
    'tasks', coalesce((select jsonb_agg(jsonb_build_object(
      'id', t.id, 'deadline', t.deadline, 'created_at', t.created_at,
      'status', t.assignment_status, 'title', t.public_title,
      'estimated_minutes', t.estimated_minutes, 'remaining_minutes', t.remaining_minutes
    ) order by t.deadline, t.created_at, t.id)
    from public.tasks t join public.calendar_members m on t.owner_id = m.user_id and m.role = 'owner'
    where t.assignment_status = 'accepted' or (t.assignment_status = 'completed' and t.public_title is not null)), '[]'::jsonb)
  );
$$;

-- Keep the original public RPC consistent for clients using the previous calendar.
-- Work is packed from the first available day. The greatest cumulative deficit at
-- any deadline is the amount that cannot be allocated before its deadline.
create or replace function public.calendar_public_availability()
returns jsonb language sql stable security definer set search_path = '' as $$
  with available as (
    select a.*, case when a.date >= (now() at time zone 'Asia/Kolkata')::date
      then a.available_minutes else 0 end as working_minutes
    from public.availability_days a
  ), deadlines as (
    select t.deadline, sum(sum(t.remaining_minutes)) over (order by t.deadline) as required
    from public.tasks t join public.calendar_members m on t.owner_id = m.user_id and m.role = 'owner'
    where t.assignment_status = 'accepted' group by t.deadline
  ), committed as (
    select coalesce(max(d.required) - greatest(max(d.required - (
      select coalesce(sum(a.working_minutes), 0) from available a where a.date <= d.deadline
    )), 0), 0) as minutes from deadlines d
  ), weeks as (
    select date_trunc('week', date::timestamp)::date as week_start, sum(working_minutes) as minutes
    from available group by 1
  ), cumulative as (
    select w.*, sum(w.minutes) over (order by w.week_start) as total from weeks w
  )
  select jsonb_build_object(
    'days', coalesce((select jsonb_agg(jsonb_build_object(
      'date', date, 'available_minutes', available_minutes, 'status', status
    ) order by date) from available), '[]'::jsonb),
    'weeks', coalesce((select jsonb_agg(jsonb_build_object('week_start', w.week_start,
      'remaining_minutes', greatest(w.total - c.minutes, 0) - greatest(w.total - w.minutes - c.minutes, 0)
    ) order by w.week_start) from cumulative w cross join committed c), '[]'::jsonb)
  );
$$;

revoke all on function public.manage_calendar_assignment_link(text,text,uuid),
  public.edit_calendar_work_details(uuid,integer,date,text),
  public.submit_calendar_link_task(text,uuid,text,integer,date,text,text),
  public.calendar_workload_snapshot() from public, anon, authenticated, service_role;
grant execute on function public.manage_calendar_assignment_link(text,text,uuid),
  public.edit_calendar_work_details(uuid,integer,date,text) to authenticated;
grant execute on function public.submit_calendar_link_task(text,uuid,text,integer,date,text,text),
  public.calendar_workload_snapshot() to service_role;

commit;
