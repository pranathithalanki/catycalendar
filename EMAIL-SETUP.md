# CatyCalendar email setup

CatyCalendar sends deadline alerts after accepted work or availability changes. A Monday availability summary is sent after 9 AM Asia/Kolkata. Both use the existing Google OAuth connection and Gmail API. The owner's personal address in `CATY_EMAIL_TO` receives owner alerts and manual test messages.

## Google authorization

Use the existing Google Cloud project and Web OAuth client. Enable **Gmail API** alongside **Google Calendar API**. Request these scopes in the OAuth consent configuration:

- `https://www.googleapis.com/auth/calendar.events.readonly`
- `https://www.googleapis.com/auth/gmail.send`

Keep `CATY_GOOGLE_CLIENT_ID`, `CATY_GOOGLE_CLIENT_SECRET`, `CATY_GOOGLE_REDIRECT_URI`, and `CATY_GOOGLE_TOKEN_ENCRYPTION_KEY` server-side. The existing encryption key protects Gmail and Calendar tokens in `google_calendar_connections`. After deploying the updated OAuth request, the owner must use **Connect Google** again and approve the new sending permission. The callback stores the renewed tokens encrypted; frontend code never receives them.

## Server configuration

Set the existing Supabase server variables and these Vercel values:

| Variable | Purpose |
| --- | --- |
| `CATY_EMAIL_TO` | Owner's recipient address |
| `CATY_SITE_URL` | HTTPS origin of CatyCalendar |
| `CATY_EMAIL_AUTOMATION` | `on` enables scheduled delivery |
| `CATY_EMAIL_CRON_SECRET` | Random bearer secret, at least 32 characters |
| `CATY_WEEKLY_COMMITMENT_MINUTES` | Optional low-availability threshold, default `600` |
| `CATY_DEADLINE_ALERT_MODE` | `owner`, or `team` in Production |
| `CATY_DEADLINE_ALERT_RECIPIENTS` | Optional comma-separated approved teammate addresses |

There is no mail-provider key or sender address. Gmail sends as the Google account authorized by the owner. Team alerts still go individually only to configured, confirmed active teammates.

## Supabase Cron

Database triggers write an evaluation event and its snapshot in the same transaction as every relevant task or availability mutation. The secured Vercel endpoint processes those events immediately when the UI calls it; the five-minute job recovers any unprocessed events and retries queued mail. It does not poll the task or availability tables for changes. Add a separate weekly Monday job for the summary. In the existing Supabase Vault, keep `caty_email_endpoint`, `caty_email_cron_secret`, and, for protected Preview deployments, `caty_email_vercel_bypass`.

The retry job calls `GET /api/calendar-email` with the bearer and optional Vercel bypass headers. The weekly job calls the same endpoint with `?weekly=1`. Schedule it at 09:00 Asia/Kolkata using the scheduler's timezone support:

```sql
select cron.schedule('catycalendar-weekly-summary', '0 9 * * 1', $job$
  select net.http_get(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'caty_email_endpoint') || '?weekly=1',
    headers := jsonb_build_object('Authorization', 'Bearer ' ||
      (select decrypted_secret from vault.decrypted_secrets where name = 'caty_email_cron_secret')),
    timeout_milliseconds := 65000
  );
$job$, 'Asia/Kolkata');
```

Keep the existing five-minute job if its endpoint and secrets are correct. It processes durable pending evaluation events before retrying queued mail. Owner manual tests remain available through **Send test email**.

## Delivery and duplicate handling

The database queue, unique weekly key, active-risk state and locked queue claims prevent repeat scheduling and concurrent delivery. Gmail has no idempotency-key feature. A retry after Gmail accepted a message but the response or queue update was lost can therefore send a duplicate; check the Gmail Sent folder before manually retrying an ambiguous failure. Queue failures remain retryable for up to 23 hours.

Deadline messages show the task, time needed, available time, shortfall and a suggested next step. Monday summaries show daily availability, total time, time already planned, remaining time and work due that week. Use the Vercel function logs and Supabase Cron run history to diagnose failures; messages and tokens are not logged.
