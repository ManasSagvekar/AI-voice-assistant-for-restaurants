# Restaurant Admin

Super-admin portal for the Voice-assistant app (`../Voice-assistant`). It onboards restaurants, controls their subscription and access, and watches voice usage for abuse. Next.js 16 + Supabase.

```
Admin (this app) ──service role──▶ Supabase ◀──anon key + restaurant login── Voice-assistant (one per restaurant)
                                    restaurants, admins, usage_hourly, admin_alerts
```

The schema, trigger, RLS policies and RPCs live in [`../supabase/migrations`](../supabase/migrations).

## Set up

1. **Apply the migrations** to your Supabase project, in order: `20261031000000_restaurant_licensing.sql`, `20261102000000_soft_limits_and_billing.sql`, then `20261106000000_admin_security.sql`. Either paste each file from `supabase/migrations/` into the SQL editor, or from `Project/`:
   ```sh
   npx supabase link --project-ref <ref>
   npx supabase db push
   ```
   If pg_cron isn't enabled, the migration prints a notice and skips the scheduled jobs. Enable pg_cron (Database → Extensions) and re-run the last `do $$ … $$` block. Expired plans are blocked at request time either way.
2. **Configure**: copy `.env.example` to `.env.local` and fill in the project URL, anon key and service role key (Project Settings → API). Use the project root URL (for example, `https://<project-ref>.supabase.co`, without `/rest/v1/`) and keys from that same project. The anon key is for sign-in; the service role key is server-only and must never use a `NEXT_PUBLIC_` prefix. Add `RESEND_API_KEY` and `EMAIL_FROM` (a domain verified in Resend) for welcome emails.
3. **Create your admin account**:
   ```sh
   npm install
   npm run create-admin -- you@example.com "a long password"
   ```
4. From the workspace root (`C:\AI-assistant`), run `npm run dev`. It starts this app and the Voice-assistant behind one address:
   - http://localhost:3000/admin: this super-admin app (it is built with `basePath: '/admin'`). It answers only on this computer; other devices on the network get a 403. Set `ADMIN_REMOTE=1` before `npm run dev` to open it to the network.
   - http://localhost:3000/restaurant: the restaurant staff dashboard
   - http://localhost:3000/table/1: a guest tablet

   The Voice-assistant is licensed by the same Supabase project automatically: the script passes it this app's URL and anon key (never the service role key) unless `Voice-assistant/.env` sets its own. Running `npm run dev` inside `Admin/` alone also works, at http://localhost:3100/admin.

Then for each restaurant's Voice-assistant, set `SUPABASE_URL` and `SUPABASE_ANON_KEY` (same project, anon key only) in its `.env`. The restaurant connects it once with the username and password from the welcome email.

## What it does

- **Onboarding** (`/restaurants/new`): name, unique username, email, unique 6-digit staff PIN (generated or typed), plan, payment received, and rate limit. On approval it creates the Supabase Auth user and the restaurant, starts the plan if paid, and emails the username, PIN and a link for the restaurant to choose its own password. Passwords are never emailed or shown. The link needs `ADMIN_PUBLIC_URL` set to an address restaurants can reach; otherwise, or without email configured, it is shown on screen to pass on.
- **Dashboard** (`/`): every restaurant with name, username, staff PIN (click to reveal), plan and end date, payment toggle, service status, rate-limit status with a usage meter, and actions: Activate, Suspend, Extend plan, and under More: change the rate limit, issue a new staff PIN, send a set-password link (the old password stops working at once; connected computers stay connected). Filters for All, Active, Suspended and Flagged. Refreshes every 15 seconds.
- **Payment and access**: marking a restaurant unpaid suspends it at once (database trigger); the Voice-assistant notices within 10 seconds or on the next voice request, whichever is first, and closes all staff sessions and tablets. Marking it paid restores service, and starts a new period if the plan had lapsed. Manual suspensions and abuse flags stay until you press Activate. Activate is refused while unpaid or expired.
- **Voice limits and abuse**: every voice request calls `increment_usage`. At 80% of a restaurant's limit for the hour (or day) you get a warning alert; at 100% its voice is slowed down until the window resets (one voice turn per table every 20 seconds), while ordering by touch and its staff dashboard keep working, and the alert clears by itself. Only three times the limit in one window counts as abuse: the restaurant is flagged, access is revoked, and it stays off until you press Activate, which resets its counter.
- **Payments (Razorpay)**: under More, **Send payment link** creates a Razorpay payment link for one period of the chosen plan, and Razorpay emails it to the restaurant. When it's paid, the webhook (`/admin/api/razorpay/webhook`) marks the restaurant paid and extends the plan by one period, if the amount and currency match the plan's price. Anything else is held, with an alert to review it in Razorpay. Razorpay subscriptions work the same way if their notes carry `restaurant_id` and `plan`; a halted subscription marks the restaurant unpaid, and failed payments raise a Payment alert. Each webhook event is applied once, and only its id and type are stored, never the amount. Set the `RAZORPAY_*` values in `.env.local` and add the webhook in the Razorpay dashboard with the events listed in `.env.example`.
- **Plan-end reminders**: restaurants are emailed 7 days and 1 day before their plan ends, with a payment link when Razorpay is set up. In production, `vercel.json` calls `/admin/api/cron/reminders` daily (set `CRON_SECRET`); elsewhere, call that URL daily with `Authorization: Bearer <CRON_SECRET>`, or press **Send due reminders** on the dashboard. Extending a plan re-arms both reminders.
- **Admin sign-in**: admins sign in with a password. 2-step sign-in is switched off for now and planned to return before this app is hosted publicly: set `ADMIN_2FA=on` to require a code from an authenticator app, set up at each admin's first sign-in. Either way, the security migration's database rules refuse an admin session that has no second step, because the anon key is public and a stolen password could otherwise go straight to Supabase; this app is unaffected because it reads data with the service role after its own check. For a lost phone, run `npm run reset-admin-2fa -- <email>` on a computer with the service role key.
- **Activity** (`/activity`): a permanent record of who did what, when and from where, plus payments confirmed by Razorpay. A database trigger stops anyone editing or removing it, even with the service role key. It never holds passwords, PINs or links.
- **Logins sheet**: `npm run export-logins` writes every restaurant's name, username, email, staff PIN, status and plan, plus the admin accounts, to `C:\AI-assistant\Crisp-Logins.xlsx` (set `LOGINS_FILE` for another place). The workspace `npm run dev` runs it at start and every 5 minutes, so a new restaurant appears within 5 minutes; the file is only rewritten when an account, PIN or status changes, and a `[logins]` line names any new restaurant. Passwords can't be included: Supabase keeps only a hash, and owners choose their own from the link. The file holds live PINs, so it sits outside `Project` (out of git); keep it off shared drives. If it's open in Excel, that update is skipped until the file is closed.
- **Supabase backups**: `npm run backup-supabase` saves every table (restaurants, admins, usage, alerts, payment events, activity) and the sign-in account list to `C:\AI-assistant\supabase-backups\supabase-<date>-<time>.json` (UTC time; set `SUPABASE_BACKUP_DIR` for another place, such as a USB or synced drive). The workspace `npm run dev` makes one a day and keeps the newest 30. Supabase's free plan keeps no backups, so until you move to Pro this is the only copy; after that it is a second one. Passwords are never included (Supabase doesn't hand them out), but PINs and emails are, so keep the folder private. To restore a table, insert its rows back with the service role key, for example `POST /rest/v1/<table>` with the rows as JSON and `Prefer: resolution=merge-duplicates`.
- **Legal pages** (`/admin/legal/terms`, `privacy`, `refunds`, `contact`): public, for Razorpay's website review and for customers. Fill in `LEGAL_BUSINESS_NAME`, `LEGAL_ADDRESS`, `LEGAL_EMAIL`, `LEGAL_PHONE`, `LEGAL_CITY` (for courts), `LEGAL_GRIEVANCE_OFFICER` and optionally `LEGAL_GSTIN`; anything unset shows in [brackets]. Plan prices come from `RAZORPAY_PRICE_*`. They are drafts: have a lawyer read them, then set `LEGAL_REVIEWED=yes` to remove the draft notice (and `LEGAL_UPDATED` to the date). The pages are built at deploy time, so redeploy after changing these settings.
- **Restaurant computers**: the Service column shows whether each restaurant's computer is on (it reports every two minutes; 5 minutes of silence counts as off) and the version it runs. Apply `20261227000000_device_heartbeat.sql` first; until then the dashboard says so. Only the time, the version and when the server last started are stored. When a computer has remote access on (`REMOTE_ACCESS=on` in the Voice-assistant) and `20261227100000_remote_dashboard.sql` is applied, an **Open dashboard** link next to it opens that restaurant's staff dashboard from anywhere (it still asks for a staff PIN). The address is shown only while the computer is on, because a free tunnel's address changes when it restarts.
- **Voice assistant brain** (`/admin/api/assistant`): restaurant computers send what a guest said, and Claude (`claude-opus-5-5` at low effort, or `ASSISTANT_MODEL`) answers with the actions to take. Set `ANTHROPIC_API_KEY` in `.env.local` (from the Claude Console, console.anthropic.com → API keys) to turn it on; without it every restaurant uses its built-in matcher. A computer proves which restaurant it is with its own Supabase session, only restaurants in service get an answer, and each is limited to 120 requests a minute per running copy of this app. No prices are sent or returned, and nothing is stored here. Refused requests fall back to a second model automatically (`fallbacks: "default"`). You pay Anthropic per request; a typical request is a short menu plus one sentence, and the menu part is cached between requests.
- **Look and feel**: every page has a clear title (`… · Crisp Admin`, or `… · Crisp` on the legal pages) and a share preview image (`src/app/share-image/route.tsx`, public so chat apps can fetch it). Greys are one warm neutral, shadows are tinted rather than black, the focus outline is never removed, buttons stay on one line, codes and PINs use a slashed zero, and form errors are written out under the field.
- **Security notices**: the dashboard warns if anyone can still sign up to the Supabase project, or if the security migration hasn't been applied.
- **Privacy**: no revenue, order or sales data exists in this schema. Usage is stored as hourly request counts per type.

## Hosting on Vercel

1. In Vercel, **Add New → Project** and import the GitHub repository. Set **Root Directory** to `Admin`; the framework is detected as Next.js. Vercel's free Hobby plan is for non-commercial use, so use Pro for paying restaurants.
2. Under **Settings → Environment Variables**, paste the contents of `.env.local` (the Supabase keys and `CRON_SECRET`), then add:
   - `ADMIN_2FA=on`: admins need an authenticator app once the portal is on the internet.
   - `ADMIN_PUBLIC_URL=https://<your domain>/admin`, so set-password links are emailed instead of shown.
   - `ANTHROPIC_API_KEY`, so the voice assistant understands loose speech, Hindi and Hinglish.
   - `RESEND_API_KEY`, `EMAIL_FROM`, the `RAZORPAY_*` values and `BILLING_CURRENCY` when those accounts are ready.
3. Deploy, then add your domain under **Settings → Domains**. The portal is at `https://<your domain>/admin`.
4. In Razorpay, point the webhook at `https://<your domain>/admin/api/razorpay/webhook`.
5. On each restaurant computer that isn't started from the workspace `npm run dev`, set `ADMIN_URL=https://<your domain>/admin` in `Voice-assistant/.env`. Connecting a computer needs it once the `20261109` migration is applied.

`vercel.json` already runs the plan-end reminders every day at 09:00 India time (03:30 UTC), and names the framework (Next.js) so a project created from the command line builds correctly.

**From the command line instead** (what the current test deployment uses): from this `Admin` folder, `npx vercel link --project <name>`, add each setting with `npx vercel env add <NAME> production`, then `npx vercel deploy --prod`. `.vercelignore` keeps `.env.local` and build output from being uploaded. `vercel link` adds a `VERCEL_OIDC_TOKEN` line to `.env.local`; it is harmless. The bare address (`/`) redirects to `/admin`. Deploying this way doesn't redeploy on every push; run `npx vercel deploy --prod` again after changes, or connect the repository in Vercel as above.

## Security notes

- The service role key is read only in server code (`src/lib/supabaseAdmin.ts`, marked `server-only`). Every page and server action calls `requireAdmin()`, which checks `public.is_admin()` for the signed-in user.
- Restaurants and admins share Supabase Auth; admin rights come only from the `admins` table, so a restaurant login can't open this app.
- `/admin/api/razorpay/webhook`, `/admin/api/cron/reminders`, `/admin/api/restaurant-session`, `/admin/api/assistant`, `/admin/set-password` and the `/admin/legal` pages are the only routes outside the admin sign-in. `assistant` needs a session of a restaurant that is in service. `set-password` needs a single-use token from Supabase, and opening the page spends nothing, so email scanners that open links can't use it up. The webhook accepts only requests signed with `RAZORPAY_WEBHOOK_SECRET` (HMAC-SHA256); the cron route only `Bearer <CRON_SECRET>`. Both refuse everything while their secret is unset.
- The Voice-assistant never holds the service role key. It acts as the restaurant's own user through security-definer RPCs that only see that restaurant's row, so it can't change its own payment status or limits.
- Restaurant computers sign in through `/admin/api/restaurant-session`, which does the username lookup on the server and limits attempts. Once every computer has `ADMIN_URL` set, apply `20261109000000_close_login_email.sql` to close the old public lookup, `login_email(username)`.
- Sign-in attempts are limited in memory by address and by email. Failed sign-ins appear on the Activity page. See `../SECURITY.md` for what was tested.
- Staff PINs are stored in plain text (the dashboard displays them), readable only by admins and by the restaurant's own signed-in device.
