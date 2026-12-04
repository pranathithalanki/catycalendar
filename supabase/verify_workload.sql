-- Use a disposable test project with owner and viewer memberships, fresh request
-- quotas, and migrations 001–006. Test requests and queue state roll back.
begin;

do $$
declare
  owner_id uuid;
  viewer_id uuid;
begin
  select user_id into strict owner_id from public.calendar_members where role = 'owner';
  select user_id into viewer_id from public.calendar_members where role = 'viewer' limit 1;
  if viewer_id is null then raise exception 'Register a viewer first.'; end if;
  perform set_config('caty_test.owner', owner_id::text, true);
  perform set_config('caty_test.viewer', viewer_id::text, true);
  perform set_config('caty_test.request', gen_random_uuid()::text, true);
  perform set_config('caty_test.scope', 'fixture-' || gen_random_uuid(), true);
end;
$$;

set local role anon;
do $$
begin
  if has_table_privilege('public.tasks', 'select, insert, update, delete')
    or has_table_privilege('public.monthly_notes', 'select, update')
    or has_table_privilege('public.calendar_public_submissions', 'select, insert')
    or has_function_privilege('public.calendar_workload_snapshot()', 'execute')
    or has_function_privilege('public.submit_public_calendar_task(uuid,text,integer,date,text,text)', 'execute')
    or has_function_privilege('public.delete_calendar_work_task(uuid,integer)', 'execute')
    then raise exception 'Anonymous role can access protected data or functions.';
  end if;
  perform public.calendar_public_availability();
end;
$$;

set local role authenticated;
do $$
begin
  perform set_config('request.jwt.claim.sub', current_setting('caty_test.viewer'), true);
  if has_function_privilege('public.submit_public_calendar_task(uuid,text,integer,date,text,text)', 'execute')
    or has_function_privilege('public.manage_calendar_assignment_link(text,text,uuid)', 'execute')
    or has_function_privilege('public.submit_calendar_owner_task_impl(uuid,text,integer,date)', 'execute')
    then raise exception 'Authenticated clients can bypass the public request API.';
  end if;
  begin
    perform public.submit_calendar_task(gen_random_uuid(), 'Viewer must be denied', 60,
      (now() at time zone 'Asia/Kolkata')::date + 1);
    raise exception 'Viewer could add work directly.';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.delete_calendar_work_task(gen_random_uuid(), 0);
    raise exception 'Viewer could delete work.';
  exception when insufficient_privilege then null;
  end;
end;
$$;

set local role service_role;
do $$
declare
  source text := repeat('a', 64);
  request_id uuid := current_setting('caty_test.request')::uuid;
  due date := (now() at time zone 'Asia/Kolkata')::date + 1;
  before_tasks jsonb := public.calendar_workload_snapshot()->'tasks';
begin
  if has_function_privilege('public.submit_calendar_link_task(text,uuid,text,integer,date,text,text)', 'execute')
    then raise exception 'The retired link submission function is still reachable.';
  end if;
  if public.submit_public_calendar_task(request_id, 'Private request', -1, due, 'Test sender', source)
    <> 'invalid_request' then raise exception 'Invalid effort was accepted.'; end if;
  for attempt in 1..2 loop
    if public.submit_public_calendar_task(request_id, 'Private request', 60, due, 'Test sender', source)
      <> 'received' then raise exception 'Valid request or retry failed.'; end if;
  end loop;
  if public.submit_public_calendar_task(request_id, 'Changed request', 60, due, 'Test sender', source)
    <> 'conflict' then raise exception 'A submission ID could be reused with a different body.'; end if;
  if public.submit_public_calendar_task(gen_random_uuid(), 'PRIVATE   request', 60, due, 'test sender', source)
    <> 'duplicate' then raise exception 'Normalized duplicate was accepted.'; end if;
  if public.calendar_workload_snapshot()->'tasks' is distinct from before_tasks
    then raise exception 'Pending work affected the workload snapshot.'; end if;

  for attempt in 2..5 loop
    if public.submit_public_calendar_task(gen_random_uuid(), 'Quota fixture ' || attempt, 60, due, 'Test sender', source)
      <> 'received' then raise exception 'Per-source quota counted retries or duplicates.'; end if;
  end loop;
  if public.submit_public_calendar_task(gen_random_uuid(), 'Over quota', 60, due, 'Test sender', source)
    <> 'rate_limited' then raise exception 'Per-source quota was bypassed.'; end if;

  for attempt in 6..40 loop
    if public.submit_public_calendar_task(gen_random_uuid(), 'Global fixture ' || attempt, 60, due, 'Test sender',
         lpad(to_hex(attempt), 64, '0'))
      <> 'received' then raise exception 'Unexpected global quota result.'; end if;
  end loop;
  if public.submit_public_calendar_task(gen_random_uuid(), 'Over global quota', 60, due, 'Test sender', repeat('f', 64))
    <> 'rate_limited' then raise exception 'Global quota was bypassed.'; end if;
end;
$$;

set local role authenticated;
do $$
declare task public.tasks%rowtype;
begin
  perform set_config('request.jwt.claim.sub', current_setting('caty_test.owner'), true);
  select * into strict task from public.tasks where request_id = current_setting('caty_test.request')::uuid;
  if task.assignment_status <> 'pending' or task.public_title is not null or task.assigner_name <> 'Test sender' then
    raise exception 'Public request was approved, shared or attributed incorrectly.';
  end if;
  perform public.update_calendar_task(task.id, task.revision, 'accept', 60);
  perform public.edit_calendar_work_details(task.id, task.revision + 1, task.deadline + 1,
    'Shared fixture', 'Edited private description');
  perform public.update_calendar_task(task.id, task.revision + 2, 'progress', 0);
  if not exists (select 1 from public.tasks where id = task.id and assignment_status = 'completed'
      and public_title = 'Shared fixture' and task_text = 'Edited private description' and deadline = task.deadline + 1)
    then raise exception 'Owner review, editing, sharing or completion failed.'; end if;
  begin
    perform public.delete_calendar_work_task(task.id, task.revision);
    raise exception 'Owner could delete a newer revision.';
  exception when serialization_failure then null;
  end;
  perform public.delete_calendar_work_task(task.id, task.revision + 3);
  if exists (select 1 from public.tasks where id = task.id) then raise exception 'Owner delete failed.'; end if;

  perform public.submit_calendar_task(gen_random_uuid(), 'Owner direct fixture', 60,
    (now() at time zone 'Asia/Kolkata')::date + 1);
  if not exists (select 1 from public.tasks where task_text = 'Owner direct fixture' and assignment_status = 'accepted')
    then raise exception 'Owner could not add accepted work.'; end if;
  select * into strict task from public.tasks where task_text = 'Quota fixture 2';
  perform public.update_calendar_task(task.id, task.revision, 'decline');
  if not exists (select 1 from public.tasks where id = task.id and assignment_status = 'declined')
    then raise exception 'Owner decline failed.'; end if;
end;
$$;

set local role service_role;
do $$
declare
  scope text := current_setting('caty_test.scope');
  observed timestamptz := clock_timestamp();
  weekly jsonb := '{"text":"Weekly fixture"}';
  risk jsonb := '{"task-fixture":"Risk fixture"}';
begin
  perform public.queue_calendar_email(scope, 'week-fixture', weekly, observed, risk, '{}', 'Fixture link');
  perform public.queue_calendar_email(scope, 'week-fixture', weekly, observed + interval '1 second', risk, '{}', 'Fixture link');
  if (select count(*) from public.calendar_email_queue where calendar_email_queue.scope = current_setting('caty_test.scope')) <> 2
    then raise exception 'Weekly summary or active risk was duplicated.'; end if;
  if (select count(*) from public.claim_calendar_email(scope)) <> 1
    or (select count(*) from public.claim_calendar_email(scope)) <> 1
    or exists (select 1 from public.claim_calendar_email(scope))
    then raise exception 'Queue claim did not lease each message once.'; end if;
  perform public.queue_calendar_email(scope, 'week-fixture', null, observed + interval '2 seconds', '{}', '{}', 'Fixture link');
  perform public.queue_calendar_email(scope, 'week-fixture', null, observed + interval '3 seconds', risk, '{}', 'Fixture link');
  if (select count(*) from public.calendar_email_queue where calendar_email_queue.scope = current_setting('caty_test.scope')) <> 3
    then raise exception 'A cleared risk could not alert again.'; end if;
end;
$$;

reset role;
select 'Public submission, limits, owner permissions, task lifecycle, and notification queue passed' as result;
rollback;
