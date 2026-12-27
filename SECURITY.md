# Security threats and test results

Last tested 9 November 2026 against commit `f7b9ad3` plus the fixes described here. Tests ran on throwaway copies of the apps and databases. The live Supabase project and real restaurant data were not used, and no attack was tried from a real second device.

148 attacks were run. After the fixes, 146 fail as they should. The 2 that still succeed are both in Voicebox and are listed under [Risks that remain](#risks-that-remain). `npm test` in `Voice-assistant` keeps the main fixes covered (`test/security.test.js`).

## Fixed

Severity is judged for an attacker on the restaurant's network or the internet.

| Threat | Severity | Result before | Fix |
| --- | --- | --- | --- |
| Default staff PIN `1801`, printed at start | High | PIN accepted | A random PIN is made on first start and shown once. `STAFF_PIN` still sets your own |
| One table floods the kitchen with orders | High | 40 of 40 accepted | 6 orders a minute per table |
| One table floods staff with calls | Medium | 100 of 100 accepted | 10 calls a minute per table |
| One table hammers write routes | Medium | 400 of 400 accepted | 180 writes a minute per table |
| Unlimited live connections from one device | High | 40 of 40 opened | 8 per device, 400 in total |
| Connections held open by sending very slowly | High | Open after 32 s | Dropped after 10 to 15 s, on the app and the launcher |
| PIN guessing while changing address | Medium | 80 guesses, none blocked | 30 wrong guesses a minute overall, on top of 5 per address |
| A website pointing its own name at this computer (DNS rebinding), and a forged HTTPS redirect | Medium | Accepted | Only this computer's own addresses are served. `ALLOWED_HOSTS` adds more |
| Speech service callable from websites or foreign hosts | Medium | Accepted | Refuses foreign hosts and any browser origin |
| PIN sent over plain HTTP while the secure port is down | Medium | Found in the code | Writes from the network are refused unless they arrive over HTTPS |
| Any staff member with the PIN can take the restaurant off the computer | Medium | Found in the code | Always needs the restaurant's username and password |
| Public lookup turns a username into the owner's email | Medium | Email returned | Lookup moved into Admin. Needs the migration below |
| Underpaid, wrong-currency or plan-less payment extends a plan | Medium, needs a compromised Razorpay account | Found in the code | Held for review with an alert in Admin |
| Admin password guessing, as Supabase only sees the server's address | Medium | Found in the code | 5 tries a minute per address, 20 per 15 minutes per email; 5 code tries a minute. Failed sign-ins appear on the Activity page |
| Winding the clock back to revive an expired plan | Medium | Plan became active | The latest time seen is remembered on disk |
| Other accounts on the computer can read orders, keys and the licence token | Medium | Open to every account | The data folder is limited to this account and administrators. `Admin/.env.local` was limited by hand |
| Broken voice program crashes the whole server | Medium | Server exited | The failure is logged and the app carries on |
| Malformed cookie or `null` JSON causes a server error | Low | Error 500 | Refused cleanly |
| `__proto__` accepted as a currency | Low | Accepted | Only real currencies are accepted |
| Admin session cookie readable by page scripts | Medium | Found in the code | HttpOnly |
| Admin has no content policy; password link could be cached | Low | Found in the code | Content policy, HSTS, no-store and no-referrer added |
| Missing browser restrictions on redirects and for forms, plugins and base URLs | Low | Missing | Added |
| Windows file-stream paths such as `admin.js::$DATA` | Low | Served the public file | Refused |
| Photo download read in full before its size check | Low | Found in the code | Stops as soon as it passes the limit |
| Unpinned speech packages; build tool warning in esbuild; old setuptools | Low | Reported by audits | Pinned or updated. See [Risks that remain](#risks-that-remain) for what audits still report |

## Tested and already safe

| Area | What was attempted |
| --- | --- |
| Access control | Guests calling all 13 staff routes; forged staff and table cookies; reading or changing another table, its cart lines and orders; one device taking several tables; 20 devices racing for one table; a session used after sign-out |
| Transport | PIN over plain HTTP from the network; forged proxy headers; TLS 1.0 and 1.1; cookie flags |
| Bad input | Broken and oversized JSON; bad quantities and prices; prices sent by the tablet; 14 path traversal spellings; Windows device names; huge request lines; request smuggling; TRACE; crafted sentences that could stall the assistant |
| Talking the assistant round | Asking for free food, discounts, changed prices and paid bills |
| Web attacks | Cross-site writes; `Origin: null`; CORS; script injection through notes, calls, dishes, bill text and restaurant names, run in real Chrome; inline scripts blocked by the content policy |
| Network exposure | Admin dev server, private app port, speech service and Voicebox from the network; 17 spellings of the Admin path; absolute URLs; forged localhost headers; Admin's live-reload socket |
| Database rules | As an anonymous visitor, a random sign-up and a dishonest owner: reading or changing data, marking itself paid, extending a plan, raising limits, becoming an admin, using another restaurant's allowance or PIN, and SQL injection. Row-level security, function search paths and the permanent activity log were also checked |
| Payments and cron | Missing or forged webhook signatures, replayed events, wrong cron secrets |
| Secrets | Git history and browser bundles contain no keys. The Voice-assistant settings hold only the public key |
| Logs | Guest speech, notes and PINs are not written to the server log |

## Risks that remain

| Risk | Why it remains | What limits it |
| --- | --- | --- |
| Any website open on the restaurant computer can shut Voicebox down, and it accepts foreign hosts | Voicebox has no check for this and is a compiled third-party program | It holds no guest data. The app restarted it within 14 s in testing, and replies fall back to Piper or the browser meanwhile. Don't browse the web on this computer |
| What guests say goes to Anthropic when Claude is on | Claude can't understand speech without seeing the words | Only the words, dish names and order contents are sent: no audio, prices, table or staff names. The Admin app holds the only key, answers only restaurants in service, limits each to 120 requests a minute, and stores nothing. Claude's answers are checked against the menu by the restaurant computer like any other input. `ASSISTANT_AI=off` keeps it all on the computer. Tell guests (the planned tablet notice) |
| 2-step sign-in for Admin is off on this computer | Your decision, for now | The hosted Admin app (Vercel) has `ADMIN_2FA=on`. Locally, Admin only opens on this computer |
| The staff dashboard can be reached from the internet when remote access is on | The owner wants it away from the restaurant | Off unless `REMOTE_ACCESS=on`. A separate entrance serves only the staff dashboard (no tables, tablet setup or connecting the restaurant), applies every per-device limit, limits wrong PINs per visitor and overall, and answers only its tunnel's address with https-only cookies. A 6-digit PIN is the only lock, so switch off staff PINs when people leave (`test/remote.test.js`) |
| Someone with administrator access to the restaurant computer | They can edit the database, the licence record or the code. Preventing this needs server-signed licences | Plans are re-checked online whenever the computer is connected |
| Data on disk isn't encrypted, including backups and the licence token | Needs disk encryption on the computer | Turn on BitLocker. Keep any `BACKUP_COPY_DIR` on a private drive |
| A device on the network changing address can hold more tables | Each new address counts as a new device | Staff can release a table. Keep tablets on their own Wi-Fi |
| A staff session left open on a guest tablet | The session lasts 12 hours | Sign out after using a tablet. Use kiosk mode on tablets |
| Certificate download for tablets is over plain HTTP | A tablet can't trust the computer before it has the certificate | The certificate only works for private addresses. A real domain would remove this step |
| Staff PINs are readable by admins and stored unhashed | A 6-digit PIN is guessed instantly from a hash, so hashing adds little | A PIN only works on that restaurant's own computer |
| `C:\AI-assistant\Crisp-Logins.xlsx` and the daily copies in `C:\AI-assistant\supabase-backups` hold every restaurant's username, email and staff PIN | You asked for one sheet of all logins, and the free Supabase plan keeps no backups. It's refreshed every 5 minutes while `npm run dev` runs | It has no passwords or keys, and sits outside the repository. Keep it off shared drives and cloud sync, and turn on BitLocker |
| A staff PIN keeps working offline for up to 14 days after it was last accepted online | So staff can sign in when the internet is down. Only a salted scrypt hash is kept on the computer | It only works while the plan is active and is forgotten when the computer signs out of its restaurant. A PIN changed in the admin app replaces it at the next online sign-in. Wrong offline guesses count toward the sign-in limits like online ones |
| One staff PIN is shared by everyone | Needs personal logins, planned in the deployment report | None yet |
| Rate limits in Admin are per running copy | Kept in memory | Fine on one server. Move to the database if Admin runs on many |
| `torch` 2.11 audit warning (PYSEC-2025-194); 2 setuptools warnings | The torch fix needs a 5 GB upgrade and retest. torch requires setuptools below 82 | Both concern loading untrusted files or building packages. This app does neither at runtime |

## Not testable here

Real tablets and a second device on the network, the live Supabase project (including real sign-ups and row-level security), real Razorpay payments, real email, physical access to tablets, and social engineering. A professional penetration test is worth doing before a wide rollout.

## Before launch

1. Apply `supabase/migrations/20261106000000_admin_security.sql`, if not yet applied.
2. Set `ADMIN_URL` on each restaurant computer. `npm run dev` from the workspace folder already sets it.
3. Then apply `supabase/migrations/20261109000000_close_login_email.sql`.
4. In Supabase, turn off **Allow new users to sign up**.
5. Set `ADMIN_2FA=on` before hosting Admin, and set the `RAZORPAY_PRICE_*` values, because payments are now checked against them.
6. Turn on BitLocker on each restaurant computer, and don't use that computer for browsing.
