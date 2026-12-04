-- Run in the hosted project's SQL Editor after registering a viewer.
-- The transaction impersonates roles for policy checks and rolls back any writes.
begin;

do $$
declare viewer_id uuid;
begin
  select user_id into viewer_id from public.calendar_members where role = 'viewer' limit 1;
  if viewer_id is null then raise exception 'Register a viewer in calendar_members first.'; end if;
  perform set_config('request.jwt.claim.sub', viewer_id::text, true);
end;
$$;

set local role authenticated;

do $$
begin
  if not exists (select 1 from public.availability_days) then
    raise exception 'Viewer could not read availability.';
  end if;
  update public.availability_days set available_minutes = 60 where date = '2026-12-05';
  if found then raise exception 'Viewer could edit availability.'; end if;
  if exists (select 1 from public.tasks) or exists (select 1 from public.monthly_notes) then
    raise exception 'Viewer could read private data.';
  end if;
  begin
    perform public.submit_calendar_task(gen_random_uuid(), 'Viewer authorization test', 30,
      (now() at time zone 'Asia/Kolkata')::date + 1);
    raise exception 'Viewer could submit a task.';
  exception when insufficient_privilege then null;
  end;
end;
$$;

select set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);

do $$
begin
  if exists (select 1 from public.availability_days) or exists (select 1 from public.tasks)
    or exists (select 1 from public.monthly_notes) then
    raise exception 'Unregistered account could read private data.';
  end if;
  update public.availability_days set available_minutes = 60 where date = '2026-12-05';
  if found then raise exception 'Unregistered account could edit availability.'; end if;
  begin
    perform public.submit_calendar_task(gen_random_uuid(), 'Nonmember authorization test', 30,
      (now() at time zone 'Asia/Kolkata')::date + 1);
    raise exception 'Unregistered account could submit a task.';
  exception when insufficient_privilege then null;
  end;
end;
$$;

set local role anon;
do $$
begin
  begin
    perform 1 from public.availability_days;
    raise exception 'Anonymous role could read availability.';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.submit_calendar_task(gen_random_uuid(), 'Anonymous authorization test', 30,
      (now() at time zone 'Asia/Kolkata')::date + 1);
    raise exception 'Anonymous role could submit a task.';
  exception when insufficient_privilege then null;
  end;
end;
$$;

reset role;
select 'Viewer, nonmember and anonymous permissions passed' as result;
rollback;
