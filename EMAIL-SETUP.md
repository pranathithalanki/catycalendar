# CatyCalendar automatic email setup

CatyCalendar sends deadline-risk alerts and one Monday summary per week through Resend. All messages go to the configured personal owner address in `CATY_EMAIL_TO`.

## Configure Vercel and Resend

1. Create a Resend key with **Sending access**. Use the From address already verified for this project, or configure a sender on a verified domain. [Resend domain setup](https://resend.com/docs/dashboard/domains/introduction)
2. In the intended Vercel environment, set `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `CATY_SUPABASE_SECRET` for the same Supabase project. Add these server-side variables using Vercel's sensitive setting where available.

   | Variable | Value |
   | --- | --- |
   | `CATY_RESEND_API_KEY` | Resend sending key |
   | `CATY_EMAIL_FROM` | Configured Resend sender |
   | `CATY_EMAIL_TO` | Your personal email address |
   | `CATY_SITE_URL` | Main calendar’s HTTPS origin, or `http://localhost:3000/` for local manual tests |
   | `CATY_WEEKLY_COMMITMENT_MINUTES` | Optional weekly low-availability threshold, default `600` |
   | `CATY_EMAIL_AUTOMATION` | `off` while configuring, then `on` to enable Cron traffic |
   | `CATY_EMAIL_CRON_SECRET` | Dedicated random bearer secret, at least 32 characters |

   Generate the cron secret locally and copy it directly to Vercel and Vault. Keep it out of files, logs, and shell history.

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
   ```

3. Verify the intended deployment is serving the scheduled endpoint. An unauthenticated request to `/api/calendar-email` should receive HTTP 401. Once the configuration is ready, set `CATY_EMAIL_AUTOMATION=on` for that environment and use the new deployment that includes it. Owner manual tests use **Send test email** in the workload dashboard.

## Enable Supabase Cron

1. In the same Supabase project, enable **Cron** and the `pg_net` extension. In **Vault**, create or update the names below. Use one intended endpoint per Supabase project to avoid parallel scheduled sends from the same data.

   | Vault name | Value |
   | --- | --- |
   | `caty_email_endpoint` | Full reachable HTTPS URL ending in `/api/calendar-email` |
   | `caty_email_cron_secret` | Exact value of `CATY_EMAIL_CRON_SECRET` |
   | `caty_email_vercel_bypass` | Optional Vercel protection bypass secret for a protected preview |

   Use Vercel’s Protection Bypass for Automation when preview protection would otherwise block Supabase. [Vercel automation bypass](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/protection-bypass-for-automation)

2. In Supabase SQL Editor, install the named job. The five-minute interval includes Monday 03:30 UTC, which is 09:00 IST.

   ```sql
   select cron.schedule('catycalendar-email', '*/5 * * * *', $job$
     select net.http_get(
       url := (select decrypted_secret from vault.decrypted_secrets where name = 'caty_email_endpoint'),
       headers := jsonb_strip_nulls(jsonb_build_object(
         'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'caty_email_cron_secret'),
         'x-vercel-protection-bypass', (select decrypted_secret from vault.decrypted_secrets where name = 'caty_email_vercel_bypass')
       )),
       timeout_milliseconds := 65000
     );
   $job$);
   ```

   [Supabase Cron](https://supabase.com/docs/guides/cron) · [Supabase pg_net](https://supabase.com/docs/guides/database/extensions/pg_net)

3. In a test project, add an accepted task with more remaining effort than its due date can fit. After one scheduler interval, inspect **Cron → Jobs → Run history**, the HTTP response, and the queue. A successful Cron SQL run confirms the HTTP request was enqueued. A 200 response from the endpoint confirms the queue check ran. Use Resend's email log to confirm the recipient and delivery event.

   ```sql
   select id, status_code, timed_out, error_msg
     from net._http_response order by id desc limit 10;

   select scope, deduplication_key, created_at, retry_at, sent_at
     from public.calendar_email_queue order by created_at desc limit 10;
   ```

4. Leave the risk active for another run and confirm only one email for that risk. Clear it, let one scheduler run observe the change, then recreate it and check for a new alert. At or after 09:00 IST on Monday, confirm one summary with daily availability, total availability, committed effort, remaining capacity, upcoming deadlines for that week, and one calendar link. If the first eligible run is delayed, a later run on Monday can enqueue it.
5. To stop scheduled calls, run `select cron.unschedule('catycalendar-email');`. To disable sending at the endpoint as well, set `CATY_EMAIL_AUTOMATION=off` and update the intended deployment.

Risk alerts include the affected task, due date, remaining effort, available time and shortfall. Approved or newly added tasks and changes to availability, effort or deadline are picked up on the next successful scheduler run. Changes that occur and clear between two runs are outside the sampling interval. Messages exclude checklist items and notes. Failed sends are retried with their stored Resend idempotency key for up to 23 hours. Check Resend before manually re-sending an unresolved message.
