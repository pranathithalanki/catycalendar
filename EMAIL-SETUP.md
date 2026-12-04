# CatyCalendar email setup

## Owner-only preview test

1. In Resend, open **API Keys** and create a key with **Sending access**. For an owner-only test, use `onboarding@resend.dev` as the sender and the email address associated with your Resend account as the recipient. For eventual teammate delivery, add a domain you control under **Domains**, publish the DNS records Resend displays, wait for **Verified**, and use a From address on that domain. [Resend domain setup](https://resend.com/docs/dashboard/domains/introduction)
2. In Supabase, open **Project Settings → API Keys** and copy a server secret key. The legacy `service_role` JWT also works. Confirm that migration `202612040003` is recorded for the preview database. If it is pending, apply and record it through your existing migration workflow. It adds a service-only snapshot, queue, and alert state.
3. In Vercel, open **Project → Settings → Environment Variables** and set the following for **Preview** or **Development**. Use the same Supabase project for all three Supabase values. Use sensitive variables for keys and secrets where the Vercel environment supports them; for local development put them in the ignored `.env.local`.

   | Variable | Value |
   | --- | --- |
   | `SUPABASE_URL` | Your Supabase project URL, such as `https://PROJECT.supabase.co` |
   | `SUPABASE_PUBLISHABLE_KEY` | Your existing Supabase publishable key |
   | `CATY_SUPABASE_SECRET` | Your Supabase server secret key |
   | `CATY_RESEND_API_KEY` | Your Resend sending key |
   | `CATY_EMAIL_FROM` | `onboarding@resend.dev` for a personal test or a verified sender |
   | `CATY_EMAIL_TO` | Your own email address |
   | `CATY_SITE_URL` | The preview app's full URL or `http://localhost:3000/` locally |
   | `CATY_WEEKLY_COMMITMENT_MINUTES` | `600` by default. Change this if your agreed weekly commitment differs |
   | `CATY_EMAIL_MODE` | `owner` |
   | `CATY_EMAIL_AUTOMATION` | `off` |

4. Start the existing Vercel development server or create a Preview deployment. Sign in as owner, open **Work Dashboard**, and click **Send test email**. Check your inbox and Resend's email log. The test sends a sample of the current week only to `CATY_EMAIL_TO` and allows one new test per 15 minutes. Verify that a teammate or viewer does not see the dashboard and cannot send a test with their own session.

## Enable the schedule after approval

Vercel Hobby Cron is limited to one invocation per day with hourly precision. The app uses a Vercel Function and Supabase Cron, so it does not require a Vercel Cron plan upgrade. Check the actual team plan under Vercel's team billing settings if needed. [Vercel Cron limits](https://vercel.com/docs/schedules/cron-jobs/usage-and-pricing)

1. Confirm migration `202612040003` is applied to the intended Supabase project and configure the same variables in the intended Vercel environment. Set `CATY_SITE_URL` to the stable app origin. Generate a dedicated random secret of at least 32 characters, for example with `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`. Set it as `CATY_EMAIL_CRON_SECRET` in Vercel. Keep `CATY_EMAIL_MODE=owner` until teammate delivery is approved. Set `CATY_EMAIL_AUTOMATION=on` when the scheduler should send.
2. In Supabase, enable **Cron** under **Integrations** and `pg_net` under **Database → Extensions**. Open **Vault** and create these two secrets:

   | Vault name | Value |
   | --- | --- |
   | `caty_email_endpoint` | Full reachable Vercel URL ending in `/api/calendar-email` |
   | `caty_email_cron_secret` | The exact value of `CATY_EMAIL_CRON_SECRET` |

   Use an endpoint reachable by Supabase. If your Preview has Vercel Deployment Protection, create a **Protection Bypass for Automation** secret under Vercel deployment protection settings and add it to Vault as `caty_email_vercel_bypass`. The cron request will use it as a header. [Vercel automation bypass](https://vercel.com/docs/deployment-protection/methods-to-bypass-deployment-protection/protection-bypass-for-automation)
3. After the intended deployment is available, run this in Supabase SQL Editor. The five-minute schedule reaches the endpoint at 03:30 UTC Monday, which is 09:00 IST. The endpoint enqueues one Monday summary and checks alerts every run.

   ```sql
   select cron.schedule('catycalendar-email', '*/5 * * * *', $job$
     select net.http_get(
       url := (select decrypted_secret from vault.decrypted_secrets where name = 'caty_email_endpoint'),
       headers := jsonb_strip_nulls(jsonb_build_object(
         'Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'caty_email_cron_secret'),
         'x-vercel-protection-bypass', (select decrypted_secret from vault.decrypted_secrets where name = 'caty_email_vercel_bypass')
       )),
       timeout_milliseconds := 55000
     );
   $job$);
   ```

   The app evaluates Monday and 09:00 using Asia/Kolkata. A missed Monday morning run can still enqueue that week's summary on a later Monday run. [Supabase Cron quickstart](https://supabase.com/docs/guides/cron/quickstart) · [Supabase pg_net](https://supabase.com/docs/guides/database/extensions/pg_net)
4. In Supabase **Cron → Jobs**, check run history. A successful SQL job means the request was queued. Verify HTTP delivery with `select id, status_code, timed_out, error_msg from net._http_response order by id desc limit 10;`, then check Vercel and Resend logs. To stop scheduled calls, run `select cron.unschedule('catycalendar-email');`.
5. When teammate delivery is approved, set Production `CATY_EMAIL_MODE=team` and `CATY_EMAIL_TEAM_TO` to a comma-separated list of approved email addresses. Use the verified Resend sender. Confirm that approved recipients have verified Supabase email addresses and the `teammate` membership role. A weekly message BCCs only addresses that appear in both lists. Capacity alerts and test emails go only to `CATY_EMAIL_TO`. Preview and Development scheduled messages also go only to that address.

Weekly summaries show daily availability, hours committed within the week, and remaining capacity, with a single link to view detailed availability. Owner alerts identify the task and fire when a risk first appears. A risk can alert again after it clears and returns. Low-availability alerts apply to weeks with configured availability. Checklist items and monthly notes are excluded from all emails.

Resend retries use a saved payload and idempotency key. The queue stops retries after 23 hours, within Resend's 24-hour deduplication window. If a delivery remains unresolved, check the Resend logs before attempting any manual resend. [Resend idempotency keys](https://resend.com/docs/dashboard/emails/idempotency-keys)
