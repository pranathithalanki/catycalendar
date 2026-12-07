# CatyCalendar security

## Access controls and personal data

`GET /api/calendar-workload` exposes published availability, aggregate daily and weekly capacity, and work with owner-approved public titles. Shared work exposes a public title, stable ID, due date, effort, allocation and feasibility. Private work affects combined capacity. The API never returns a private work description, assigner name, checklist item or note.

The browser receives only the Supabase project URL and publishable key. PostgreSQL row-level security protects membership, availability writes, tasks and notes. Only the owner can manage existing work or private café data. Supabase grants the public submission and workload snapshot functions only to its service role. The browser calls Vercel with normal same-origin requests and cannot use these privileged functions directly.

The public form accepts an assigner name, task description, effort and deadline. Names are self-reported and visible only to the owner. New requests count toward persistent rolling quotas of five per source and forty across all sources per hour. Vercel's platform-supplied client IP is keyed-hashed before storage. Requests without a trustworthy single IP share one source bucket. The database serializes acceptance and quotas, protects repeat request IDs for 24 hours and rejects matching normalized requests for 15 minutes. Expired receipt records are purged on the next successful submission. A shared network can reach the same quota. [Vercel request headers](https://vercel.com/docs/headers/request-headers)

The public write endpoint requires JSON, caps the body at 4 KiB, validates its fields and rejects cross-origin browser submissions. It provides no CORS grant. The database validates again and uses typed parameters with static SQL. User-entered names, task text and notes render as text or form values. The assignment receipt does not grant access to existing requests.

## Headers and secrets

| Header | Policy |
| --- | --- |
| Strict-Transport-Security | `max-age=31536000` |
| Content-Security-Policy | Local scripts, fonts and styles, pinned Supabase SDK script, HTTPS Supabase connections, and same-origin framing. Inline script and eval permissions are absent. |
| X-Frame-Options | `SAMEORIGIN` |
| X-Content-Type-Options | `nosniff` |
| Referrer-Policy | `origin` |
| Permissions-Policy | `camera=(), microphone=(), geolocation=()` |

Store server credentials in ignored `.env.local`, Vercel Environment Variables, or Supabase Vault for Cron. The Vercel server helper lives under `api/` with an underscore prefix. SQL, local environment files and test fixtures are excluded from Vercel uploads. Verify these routes before release. [Vercel Function utility files](https://vercel.com/docs/functions/configuring-functions/advanced-configuration)

Owner test email requires a valid owner session. Scheduled email requires the configured bearer secret and explicit enablement. Test messages, non-production runs and Monday summaries go only to `CATY_EMAIL_TO`. Production teammate delivery requires explicit enablement and configured addresses that match confirmed, active teammate memberships. Those recipients receive individual messages about shared work only. Alert state suppresses repeats while the same risk stays active. Queue claims serialize retries. Gmail has no provider idempotency key, so an ambiguous timeout after acceptance can lead to a duplicate retry. Google OAuth tokens remain encrypted server-side and are never returned to the browser. Keep Vault readable only by trusted database administrators.

## Preview checks

- Run `curl.exe -sSI https://<preview-host>/` and compare the six response headers above. Inspect the browser console for CSP errors after signing in, reading the calendar and submitting a request.
- Request `/.env.local`, `/.env.example`, `/database.sql`, `/api/_supabase-server.mjs`, and `/supabase/migrations/202612040006_public_task_requests.sql`. These paths should return 404. The public config response should contain only the project URL and publishable key.
- Verify that logged-out and non-owner accounts cannot edit availability or work, open private journal data, or send test email. A public request should remain pending and stay outside the public workload until approved and given a public title.

Report vulnerabilities privately to the repository maintainer. Include the affected route and steps using test data. Keep credentials, session tokens and private task data out of public issues.
