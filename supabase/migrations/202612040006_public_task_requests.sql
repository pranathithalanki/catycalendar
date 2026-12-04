begin;

-- Keep old requests and link records. Stop accepting new requests through old links.
revoke all on function public.manage_calendar_assignment_link(text,text,uuid),
  public.submit_calendar_link_task(text,uuid,text,integer,date,text,text)
  from public, anon, authenticated, service_role;

create table public.calendar_public_submissions (
  submission_id uuid primary key,
  fingerprint bytea not null,
  source_hash text not null,
  submitted_at timestamptz not null
);
alter table public.calendar_public_submissions enable row level security;
revoke all on public.calendar_public_submissions from public, anon, authenticated, service_role;
create index calendar_public_submissions_time on public.calendar_public_submissions(submitted_at);

create function public.submit_public_calendar_task(
  submission_id uuid, description text, effort_minutes integer, due_date date, sender_name text, source_hash text
) returns text language plpgsql security definer set search_path = '' as $$
declare
  calendar_owner uuid;
  received_at timestamptz;
  body_hash bytea;
  previous bytea;
  recent_count integer;
  source_count integer;
begin
  if submission_id is null or sender_name is null or description is null
    or char_length(btrim(sender_name)) not between 1 and 100
    or char_length(btrim(description)) not between 1 and 160
    or sender_name !~ '[^[:space:]]' or description !~ '[^[:space:]]'
    or effort_minutes is null or effort_minutes not between 1 and 60000
    or due_date is null or not isfinite(due_date) or due_date > date '9999-12-31'
    or source_hash is null or source_hash !~ '^[a-f0-9]{64}$'
    then return 'invalid_request';
  end if;
  body_hash := sha256(convert_to(jsonb_build_array(
    lower(regexp_replace(btrim(sender_name), '[[:space:]]+', ' ', 'g')),
    lower(regexp_replace(btrim(description), '[[:space:]]+', ' ', 'g')),
    effort_minutes, due_date
  )::text, 'UTF8'));

  -- Serialize receipt and quota checks across Function instances.
  perform pg_advisory_xact_lock(hashtextextended('caty-public-submission', 0));
  received_at := clock_timestamp();
  select s.fingerprint into previous from public.calendar_public_submissions s
    where s.submission_id = submit_public_calendar_task.submission_id
      and s.submitted_at > received_at - interval '24 hours';
  if found then
    if previous = body_hash then return 'received'; end if;
    return 'conflict';
  end if;
  if due_date < (received_at at time zone 'Asia/Kolkata')::date then return 'invalid_request'; end if;
  select count(*), count(*) filter (where s.source_hash = submit_public_calendar_task.source_hash)
    into recent_count, source_count from public.calendar_public_submissions s
    where s.submitted_at > received_at - interval '1 hour';
  if source_count >= 5 or recent_count >= 40 then return 'rate_limited'; end if;
  if exists (select 1 from public.calendar_public_submissions s where s.fingerprint = body_hash
       and s.submitted_at > received_at - interval '15 minutes')
    then return 'duplicate'; end if;

  select user_id into calendar_owner from public.calendar_members where role = 'owner';
  if calendar_owner is null then return 'unavailable'; end if;
  insert into public.tasks (owner_id, month_start, task_text, request_id,
    assignment_status, assigner_name, assigner_email, requested_minutes, deadline)
  values (calendar_owner, date_trunc('month', due_date::timestamp)::date, btrim(description),
    submission_id, 'pending', btrim(sender_name), '', effort_minutes, due_date)
  on conflict (request_id) do nothing;
  if not found then return 'conflict'; end if;
  delete from public.calendar_public_submissions where submitted_at <= received_at - interval '24 hours';
  insert into public.calendar_public_submissions values (submission_id, body_hash, source_hash, received_at);
  return 'received';
end;
$$;

-- Keep the existing owner form's RPC and validation. All other submitters use the public quota.
alter function public.submit_calendar_task(uuid,text,integer,date) rename to submit_calendar_owner_task_impl;
revoke all on function public.submit_calendar_owner_task_impl(uuid,text,integer,date)
  from public, anon, authenticated, service_role;

create function public.submit_calendar_task(submission_id uuid, description text, effort_minutes integer, due_date date)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.calendar_members where user_id = auth.uid() and role = 'owner') then
    raise exception 'Only the owner can add work directly.' using errcode = '42501';
  end if;
  perform public.submit_calendar_owner_task_impl(submission_id, description, effort_minutes, due_date);
end;
$$;

create function public.edit_calendar_work_details(
  task_id uuid, expected_revision integer, due_date date, share_title text, description text
) returns void language plpgsql security definer set search_path = '' as $$
begin
  if description is null or description !~ '[^[:space:]]' or char_length(btrim(description)) > 160 then
    raise exception 'Enter a valid task description.' using errcode = '22023';
  end if;
  perform public.edit_calendar_work_details(task_id, expected_revision, due_date, share_title);
  update public.tasks set task_text = btrim(description) where id = task_id and owner_id = auth.uid();
end;
$$;

create function public.delete_calendar_work_task(task_id uuid, expected_revision integer)
returns void language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid();
begin
  if not exists (select 1 from public.calendar_members where user_id = actor and role = 'owner') then
    raise exception 'Only the owner can delete work.' using errcode = '42501';
  end if;
  delete from public.tasks where id = task_id and owner_id = actor
    and revision = expected_revision and assignment_status is not null;
  if not found then raise exception 'Task changed. Refresh and try again.' using errcode = '40001'; end if;
end;
$$;

revoke all on function public.submit_public_calendar_task(uuid,text,integer,date,text,text),
  public.submit_calendar_task(uuid,text,integer,date),
  public.edit_calendar_work_details(uuid,integer,date,text,text),
  public.delete_calendar_work_task(uuid,integer)
  from public, anon, authenticated, service_role;
grant execute on function public.submit_public_calendar_task(uuid,text,integer,date,text,text) to service_role;
grant execute on function public.submit_calendar_task(uuid,text,integer,date),
  public.edit_calendar_work_details(uuid,integer,date,text,text),
  public.delete_calendar_work_task(uuid,integer) to authenticated;

commit;
