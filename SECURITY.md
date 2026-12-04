# CatyCalendar security

## Data and access

The public `calendar_public_availability` function returns dates, available minutes and availability status in `days`, plus week starts and remaining minutes in `weeks`. The aggregate can change when the owner updates availability or accepted work. Treat all values in this response as public.

Supabase row-level security protects the underlying tables. The owner's checklist, notes and work records require owner membership. Confirmed teammates can submit pending requests through a restricted database function. The owner reviews requests and edits accepted work through a separate function.

The email test endpoint validates the Supabase session and owner membership. Scheduled email requires a dedicated bearer secret and explicit enablement. Server credentials belong in `.env.local` or the Vercel environment. The browser receives only the Supabase project URL and publishable key.

## Response headers

Vercel applies these headers across the application routes.

| Header | Policy |
| --- | --- |
| Content-Security-Policy | Restricts scripts to the application and pinned Supabase SDK, permits connections to the application and Supabase project hosts, and blocks embedding and base URL overrides |
| Strict-Transport-Security | Enforces HTTPS for one year on the serving host |
| X-Content-Type-Options | Disables MIME sniffing |
| X-Frame-Options | Denies framing |
| Referrer-Policy | Suppresses referrers |
| Permissions-Policy | Disables access to the camera, microphone and geolocation |

## Reporting a vulnerability

Contact the repository maintainer privately with the affected route, observed behavior and a minimal reproduction using test data. Keep credentials, session tokens and private calendar data out of public issues. If a credential is exposed, rotate it with its provider and update the relevant environment or Vault secret.
