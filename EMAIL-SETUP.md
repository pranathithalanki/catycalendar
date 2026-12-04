# CatyCalendar automatic email setup

CatyCalendar checks for deadline risks every five minutes and sends alerts through Resend. Monday summaries are paused by default. The owner's personal address in `CATY_EMAIL_TO` receives all owner alerts and manual test messages.

## Configure Vercel and Resend

1. Create a Resend key with **Sending access**. Use the From address already verified for this project, or configure a sender on a verified domain. [Resend domain setup](https://resend.com/docs/dashboard/domains/introduction)
2. In the intended Vercel environment, set `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, and `CATY_SUPABASE_SECRET` for the same Supabase project. Add these server-side variables using Vercel's sensitive setting where available.

   | Variable | Value |
   | --- | --- |
   | `CATY_RESEND_API_KEY` | Resend sending key |
   | `CATY_EMAIL_FROM` | Configured Resend sender |
   | `CATY_EMAIL_TO` | Your personal email address |
   | `CATY_SITE_URL` | Main calendar’s HTTPS origin, or `http://localhost:3000/` for local manual tests |
   | `CATY_WEEKLY_COMMITMENT_MINUTES` | Optional weekly low-availability threshold when summaries are enabled, default `600` |
   | `CATY_EMAIL_AUTOMATION` | `off` while configuring, then `on` to enable Cron traffic |
   | `CATY_EMAIL_WEEKLY_SUMMARY` | `off` to pause summaries or `on` to restore the Monday summary |
   | `CATY_DEADLINE_ALERT_MODE` | `owner` during testing. Set to `team` in Production only when ready to send copies to approved teammates |
   | `CATY_DEADLINE_ALERT_RECIPIENTS` | Leave unset during testing. Later, use comma-separated teammate email addresses |
   | `CATY_EMAIL_CRON_SECRET` | Dedicated random bearer secret, at least 32 characters |

   Generate the cron secret locally and copy it directly to Vercel and Vault. Keep it out of files, logs, and shell history.

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
   ```

3. Verify the intended deployment is serving the scheduled endpoint. An unauthenticated request to `/api/calendar-email` should receive HTTP 401. Once the configuration is ready, set `CATY_EMAIL_AUTOMATION=on` for that environment and use the new deployment that includes it. Owner manual tests use **Send test email** in the workload dashboard.

To enable teammate alerts later, register each recipient as a confirmed, active Supabase Auth user with the `teammate` calendar role. Set `CATY_DEADLINE_ALERT_MODE=team` and add their exact Auth email addresses to `CATY_DEADLINE_ALERT_RECIPIENTS` in Vercel's Production environment. Each approved recipient receives an individual email for risks on work with an owner-approved public title. The owner still receives risks for all accepted work. Preview, Development and manual test messages remain owner-only.

## Enable Supabase Cron

1. In the same Supabase project, enable **Cron** and the `pg_net` extension. In **Vault**, create or update the names below. Use one intended endpoint per Supabase project to avoid parallel scheduled sends from the same data.

   | Vault name | Value |
   | --- | --- |
   | `caty_email_endpoint` | Full reachable HTTPS URL ending in `/api/calendar-email` |
   | `caty_email_cron_secret` | Exact value of `CATY_EMAIL_CRON_SECRET` |
   | `caty_email_vercel_bypass` | Required for a protected preview. Copy the project's Protection Bypass for Automation secret |

   Use Vercel’s Protection Bypass for Automation when preview protection would otherwise block Supabase. [Vercel automation bypass](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/protection-bypass-for-automation)

2. Keep the existing five-minute `catycalendar-email` job if its Vault values already point to the intended deployment. Otherwise, install or update the named job in the Supabase SQL Editor. Keep this schedule running while Monday summaries are paused.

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

3. In a test project, add an accepted task with more remaining effort than its due date can fit. After one scheduler interval, inspect **Cron → Jobs → Run history**, the HTTP response, and the queue. A successful Cron SQL run confirms the HTTP request was enqueued. Verify HTTP 200, an `application/json` content type, and the `Scheduled email check completed.` message. Use Resend's email log to confirm the recipient and delivery event.

   ```sql
   select id, status_code, content_type, timed_out, error_msg,
     case when content_type like 'application/json%' then left(content, 160)
          when ltrim(content) ilike '<!doctype html%' then 'HTML document'
     end as response_summary
     from net._http_response order by id desc limit 10;

   select scope, deduplication_key, created_at, retry_at, sent_at
     from public.calendar_email_queue order by created_at desc limit 10;
   ```

4. Leave the risk active for another run and confirm only one email per recipient for that risk. Clear it, let one scheduler run observe the change, then recreate it by reducing availability or increasing remaining effort. With `CATY_EMAIL_WEEKLY_SUMMARY=off`, no Monday summary is queued and unsent summaries encountered by the scheduler are discarded. To resume, set it to `on`. The next eligible Monday run at or after 09:00 IST can queue that week's summary, subject to the existing one-per-week deduplication.
5. To stop scheduled calls, run `select cron.unschedule('catycalendar-email');`. To disable sending at the endpoint as well, set `CATY_EMAIL_AUTOMATION=off` and update the intended deployment.

## Diagnose a protected preview

If Cron reports 200 with HTML, probe the same URL without following redirects. A 302 to `vercel.com/sso-api` means Deployment Protection intercepted the request. A client that follows that redirect can report the final Vercel sign-in page as HTTP 200.

```powershell
$Preview = 'https://YOUR-PREVIEW.vercel.app'
curl.exe -sS -i "$Preview/api/calendar-email"
npx.cmd --yes vercel@latest inspect $Preview
npx.cmd --yes vercel@latest curl "$Preview/api/health" -i
npx.cmd --yes vercel@latest curl "$Preview/api/calendar-email" -i
```

Run the Vercel CLI checks while signed into the project. With Deployment Protection satisfied, health should return 200 JSON and email should return 401 JSON with `Authentication required.` because these probes omit the Cron bearer. The CLI bypass applies to its own requests. Cron separately needs the Vercel bypass secret in `caty_email_vercel_bypass`, and still needs `caty_email_cron_secret` to authenticate to the function. Keep both secrets in headers, with the existing Vault-backed job.

If the bypass-authenticated email probe still returns HTML or 404, inspect the deployment's Functions list for `/api/calendar-email`. Deploy from the directory containing `vercel.json` and `api/calendar-email.mjs`, with the Vercel Root Directory set to that app and Framework Preset set to **Other**. From the linked app directory, run `npx.cmd --yes vercel@latest deploy --force --logs` to build a new preview. Verify its routes before updating `caty_email_endpoint` in Vault to the new URL.

Risk alerts include the affected task, due date, remaining effort, available time and shortfall. Approved or newly added tasks and changes to availability, effort or deadline are picked up on the next successful scheduler run. Changes that occur and clear between two runs are outside the sampling interval. Messages exclude checklist items and notes. Failed sends are retried with their stored Resend idempotency key for up to 23 hours. Check Resend before manually re-sending an unresolved message.
