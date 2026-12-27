# Crisp: AI Voice-Assistant for Restaurants

Two apps that share one live database:

| App | Address | Who uses it | Access |
| --- | --- | --- | --- |
| Customer tablet | `https://<computer's address>:3443/table/1` … | Guests, one tablet per table | The first device to open a table holds it until staff release it |
| Restaurant dashboard | `/restaurant` | Staff | Staff PIN, HttpOnly session cookie (12 h) |
| Kitchen screen | `/kitchen` | Kitchen | Same staff sign-in |
| Floor view | `/floor` | Waiters, on their phones | Same staff sign-in |

`/admin` redirects to `/restaurant` when this server runs on its own. When you run `npm run dev` from the workspace root, `/admin` on the same address is the super-admin app instead (see `../Admin`).

Both are served by one small Node.js server backed by SQLite. A change made in either app goes to the database and is pushed to every open screen over Server-Sent Events, usually in well under a second. That covers orders, order status, 86 toggles, prices, new dishes, server calls and bill requests.

## Run it

Requires Node.js 22.5 or newer. It uses the built-in `node:sqlite`, so there are no native modules to compile and no runtime dependencies.

```sh
npm install        # build tools only
npm run build      # writes public/assets (already included in this folder)
npm start
```

Then open `http://localhost:3000`. If you don't set `STAFF_PIN`, the server makes a random 6-digit PIN and prints it once, the first time it starts. (That applies to standalone mode; see [Restaurant licence](#restaurant-licence-admin-app) for running it under the admin app.)

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `STAFF_PIN` | generated | PIN for the dashboard. Without it, a random PIN is printed once at first start |
| `ALLOWED_HOSTS` | unset | Extra host names this server answers to, comma-separated. `localhost`, private addresses, `.local` names, this computer's name and `PUBLIC_URL` always work |
| `TABLE_COUNT` | `8` | Number of table tablets |
| `DB_FILE` | `data/crisp.db` | SQLite file. Put it on a persistent disk when hosting. Computers set up before the app was named Crisp keep using `data/flavoria.db` |
| `WHISPER_URL` | `http://127.0.0.1:8765` | Whisper service address |
| `WHISPER_MODEL` | `small` | Whisper model the service loads. Multilingual models also understand Hindi and Marathi; `small.en` is English-only |
| `WHISPER_AUTOSTART` | on | Set to `0` to stop `npm start` launching the Whisper service |
| `PIPER_VOICE` | `en_US-amy-medium` | Backup assistant voice ([Piper voices](https://huggingface.co/rhasspy/piper-voices)), used when Voicebox isn't running; downloaded on first start |
| `VOICEBOX_PRESET` | `kokoro:af_heart` | Assistant voice in Voicebox, as `engine:voice`, for example `kokoro:af_bella` or `qwen_custom_voice:Serena` |
| `VOICEBOX_SPEED` | `0.93` | Speaking pace, applied on the tablet with pitch kept. 0.93 is about 160 words a minute |
| `VOICEBOX_VOICE` | `Restaurant host` | Name of the Voicebox voice profile, created on first start if missing |
| `VOICEBOX_INSTRUCTIONS`, `VOICEBOX_MODEL_SIZE` | none, `0.6B` | Delivery instructions and model size, for Qwen voices only |
| `VOICEBOX_URL`, `VOICEBOX_SERVER`, `VOICEBOX_AUTOSTART` | `http://127.0.0.1:17493`, see below, on | Where Voicebox answers, its program file, and `0` to stop `npm start` launching it. `VOICEBOX=off` turns Voicebox off |
| `HTTPS_PORT`, `HTTPS` | `3443`, on | The secure port for tablets. `HTTPS=off` turns it off, but then tablets on the network have no microphone |
| `TLS_CERT_FILE`, `TLS_KEY_FILE` | unset | Use your own certificate (a real domain name) instead of the one created here |
| `HOST` | all interfaces | Network interface to listen on. The root `npm run dev` sets `127.0.0.1`, because its proxy on port 3000 is the way in |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | unset | Turns on the restaurant licence (below). Anon key only |
| `ADMIN_URL` | unset | The Admin app's address ending in `/admin`. Computers then sign in through it, so the public email lookup can be closed |
| `UPDATE_HOUR`, `LOG_DIR` | `4`, `data/logs` | For `npm run supervise`: the hour (local time) the nightly update starts trying, or `off`; and where the daily server logs go |
| `REMOTE_ACCESS` | off | `on` opens the staff dashboard away from the restaurant through a Cloudflare tunnel (see [Opening the dashboard away from the restaurant](#opening-the-dashboard-away-from-the-restaurant)) |
| `REMOTE_PORT`, `REMOTE_URL`, `REMOTE_TUNNEL_TOKEN`, `CLOUDFLARED` | `3002`, none, none, found | The remote entrance's local port; for a fixed address, the named tunnel's https address and its token from Cloudflare; where `cloudflared` is, if not in the usual place |
| `ASSISTANT_AI` | on | `off` keeps speech understanding on this computer (built-in matcher only), even when the Admin app has Claude set up |
| `BACKUP_DIR` | `data/backups` | Where nightly database copies go |
| `BACKUP_COPY_DIR` | unset | A second place for each copy, such as a USB drive or a synced cloud folder |
| `BACKUP_KEEP`, `BACKUP_HOUR` | `14`, `3` | How many copies to keep, and the hour (local time) of the nightly backup |
| `RESTAURANT_NAME` | `Restaurant` | Name shown in standalone mode |

Settings can also go in a `.env` file next to `package.json` (see `.env.example`); it is read on start and is git-ignored.

## Restaurant licence (admin app)

With `SUPABASE_URL` and `SUPABASE_ANON_KEY` set, this server is licensed by the admin app in `../Admin`, and `STAFF_PIN` is ignored:

1. **Connect once.** The first visit to `/restaurant` asks for the restaurant username and password from the welcome email. The server signs in to Supabase as that restaurant and keeps only the refresh token (in the `settings` table), so it stays connected across restarts.
2. **Restaurant PIN.** The owner signs in with the 6-digit PIN set in the admin app (everyone else gets their own PIN, see **Staff and roles** below), checked by Supabase (`verify_staff_pin`). A PIN only works on its own restaurant's server. Each PIN Supabase accepts is remembered on this computer as a salted scrypt hash, so while the internet is down staff can still sign in with a PIN that worked online in the last 14 days, as long as the plan is active; a wrong PIN still counts as a wrong guess. Changing the PIN in the admin app replaces it at the next online sign-in, and signing the computer out of its restaurant forgets it.
3. **Access checks.** The status is re-checked every 10 seconds and on every voice request (`increment_usage`, which also counts it against the restaurant's rate limit). When the admin marks the restaurant unpaid or suspends it, or it is flagged for abuse or its plan expires, the server closes every staff session and live screen, refuses table and staff requests with `403 service_suspended`, and both apps show a paused screen.
   **Voice limit.** Reaching the plan's voice limit does not close the restaurant. Each table then gets one voice turn every 20 seconds until the hour or day resets, and the tablet uses its own voice instead of Piper; ordering by touch and the staff dashboard are never limited. Staff see a notice from 80%. Because tablets are open to anyone on the network, this server stops counting at twice the limit (voice then pauses until the window resets) and allows each device 40 counted voice requests a minute, so guests can never push their own restaurant into the abuse flag. Only three times the limit in one window counts as abuse and revokes access (this needs the `20261102000000_soft_limits_and_billing.sql` migration).
4. **Logging out of a restaurant.** The **Log out** button at the top right of the dashboard and the floor view offers two choices: **Lock dashboard** ends the staff session (the next person signs in with the PIN, and the restaurant stays connected), and **Log out of <name>** signs this computer out of the restaurant so another restaurant can connect. The same option is under the sign-in form as **Not <name>? Log out of this restaurant** (it is also on the paused screen). Logging out of the restaurant asks for that restaurant's username and password, so a staff PIN alone can't sign the computer out. The server ends its Supabase session and shows **Connect** again. Each restaurant keeps its menu, orders, tables and settings in its own file, `data/restaurants/<restaurant id>.db`, with backups in `data/backups/<restaurant id>/`, so connecting it again brings everything back. The first restaurant connected before this change takes over the data that was in `data/crisp.db` (`data/flavoria.db` on older installs), which now holds only this computer's link.
5. **Branding.** Both apps show the restaurant's name from the admin app in place of any product logo.
6. **Privacy.** Only request counts are sent to Supabase. Orders, bills and totals never leave this server.

If Supabase can't be reached, the server keeps serving on the last known status until the plan's end date, so an internet outage never stops dinner service; staff see an "offline" notice. A suspension made in the admin app while the restaurant is offline takes effect when it reconnects. `server/license.js` holds this logic and `server/supabase.js` the minimal REST client.

Staff can change the active table count from the dashboard's **Settings** tab (1–99). The value is stored in SQLite and takes precedence over `TABLE_COUNT` on later starts; `TABLE_COUNT` is used as the initial value for a fresh database. Reducing the count disables those table URLs but retains their saved data.

## Setting up a restaurant computer

On a Windows computer, run once from this folder:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup-windows.ps1
```

It installs Node.js, Git and Python with winget if they're missing, installs and builds the app, sets up Whisper (on the NVIDIA GPU if there is one; otherwise on the CPU with the `base` model), writes `.env` (asking for the Supabase URL, anon key and `ADMIN_URL` your provider gives you), switches off sleep on mains power, and makes Windows start the app at sign-in. Run it as administrator to also open ports 3000 and 3443 for tablets on private networks. `-DryRun` shows what it would do without doing it; running it again skips finished steps.

At sign-in, Windows runs `npm run supervise` (Task Scheduler, **Crisp restaurant server**). It starts the server and starts it again if it stops (waiting longer after repeated quick crashes, up to a minute), and writes what the server prints to `data/logs/server-<date>.log`, keeping 14 days. Every night from 04:00 (`UPDATE_HOUR`), at the first moment no table has an open order, it fetches the latest version with git, installs and builds it, runs the tests, and restarts. If any step fails it puts back the version that was running. A copy with hand-edited files isn't updated. `npm run update` does the same update on demand while the server is stopped.

While the computer is connected to a restaurant, it reports to the Admin app every two minutes (needs the `20261227000000_device_heartbeat.sql` migration), so the Admin dashboard shows whether each restaurant's computer is on and which version it runs.

### Opening the dashboard away from the restaurant

With `REMOTE_ACCESS=on` (or `setup-windows.ps1 -RemoteAccess`), the owner can open the staff dashboard from home or a phone on mobile data. The computer runs Cloudflare's free tunnel program, `cloudflared` (`winget install Cloudflare.cloudflared`), which connects out to Cloudflare and gets a public https address. Nothing changes on the router and no port is opened. The address is printed at startup (`Remote dashboard: https://….trycloudflare.com/restaurant`), and with the `20261227100000_remote_dashboard.sql` migration the Admin portal shows it as **Open dashboard** next to that restaurant's computer.

Without a Cloudflare account the address is random and changes whenever the tunnel restarts; the portal always shows the current one. For a fixed address, put a domain on Cloudflare, create a tunnel there that points at `http://127.0.0.1:3002`, and set `REMOTE_TUNNEL_TOKEN` and `REMOTE_URL`.

The remote address is a separate, locked-down entrance (`server/remote.js`), not the tablets' one:
- It serves only the staff dashboard, kitchen and floor views and their API. Guests' tables, tablet setup, and connecting or disconnecting the restaurant answer only on the restaurant's own network. Signed-in staff can still open a table's screen.
- Nobody coming through it counts as "this computer", so every per-device limit applies. Wrong PINs are limited per visitor's address (as Cloudflare reports it) and across all visitors, as on the network.
- It answers only requests for the tunnel's own address, and its sign-in cookie is https-only.
- Anyone who has the address and a staff PIN can sign in, as at the restaurant. Give PINs only to staff, and switch off a PIN when someone leaves.

What to buy is in [`../docs/hardware.md`](../docs/hardware.md), and what to test before opening in [`../docs/real-world-test-plan.md`](../docs/real-world-test-plan.md).

**Load test.** `npm run loadtest` starts a throwaway server with a temporary database and runs 20 simulated tablets and 3 staff screens against it for 2 minutes, ordering, calling staff and asking for bills, then prints how fast each kind of request was answered (`--tablets`, `--staff`, `--minutes`, `--assistant`). Each tablet gets its own network address, so the per-device limits apply as on the floor. It doesn't touch the restaurant's data unless pointed at a running server with `--url ... --pin ... --yes`. On this development laptop, 60 tablets and 5 staff screens were answered within 36 ms for 95% of requests. Speech recognition isn't included.

Checklist for the computer:

- **After a power cut**: set Windows to sign in by itself (`netplwiz`, or Microsoft's Autologon tool), and in the computer's BIOS set "Restore on AC power loss" to On. A small UPS covers short cuts and protects the database.
- **Network**: give the computer a fixed address on the router (a DHCP reservation), because tablets are pointed at it. Keep the tablets and the computer on the same private Wi-Fi; Windows should call that network Private.
- **Backups**: the nightly copies go to `data/backups`. Set `BACKUP_COPY_DIR` to a OneDrive or Google Drive folder (or a USB drive) so a copy also leaves the building.
- **Tablets**: open `http://<computer address>:3000/tablet-setup` on each and install the certificate, then open its table's link. Lock the tablet to the app: on Android, screen pinning or a kiosk browser; on iPad, Guided Access. Keep tablets on chargers and switch off their auto-lock while charging.
- **Printers**: see Receipt printers below. Give printers fixed addresses too.

## Tablets, ordering and service

**Secure connection.** Browsers only allow the microphone on secure pages, and `localhost` is the only plain-HTTP exception, so tablets must use HTTPS. On first start the server creates a small certificate authority and a server certificate for this computer's private network addresses (`data/tls/`, renewed by itself if the address changes). The authority is limited by name constraints to private addresses and `.local` names, so even a stolen key can't impersonate a public website. Set up each tablet once: open `http://<address>:3000/tablet-setup` on it and install the certificate. The tablet and setup addresses are printed in the server window at startup. Plain HTTP from another device redirects to HTTPS (except the setup page) and refuses anything but page loads, so a staff PIN is never sent unencrypted. This computer can still use plain HTTP. Give the computer a fixed address on the router, because tablets are pointed at it.

**One device per table.** The first device to open a table holds it; other devices can't see its orders or order for it, and the home page shows it as in use. A tablet holds one table, and a device on the network can take one new table every ten minutes, so nobody can quietly hold them all. This computer is exempt, for trying things out. Signed-in staff can open any table without taking it. If a tablet is replaced, press **Release** on that table in the **Tables** tab; the old tablet stops and says so, and the next device to open the table takes it over.

**Sizes.** A dish can come in 2 to 6 sizes (Menu Control, **Details**). The tablet shows "from" the lowest price and asks which size; by voice, "two full biryani" uses it, and otherwise the assistant asks. A menu import recognises "Half 120 / Full 220" and size columns under a heading. A range such as "AED 31–38" doesn't say what its prices are for, so staff must choose sizes or one price before publishing.

**Staff and roles.** The restaurant PIN (from the admin app, or `STAFF_PIN` standalone) always signs in as the owner. In the **Staff** tab the owner gives everyone else their own 6-digit PIN and a role: **Manager** (everything except managing staff), **Waiter** (tables, orders, bills and payments, taking dishes off) or **Kitchen** (the kitchen screen only, with its own Log out). A PIN is shown once when it is made; only a keyed hash is kept, in the restaurant's own database. A new PIN, a new role or **Switch off** signs that person out at once, and switching someone off frees their PIN. The dashboard shows who is signed in, and its tabs follow the role. A waiter can still give a discount, void a dish or refund a payment when a manager or the owner types their PIN in the box that opens; the record says who approved it and who asked. **Who did what** (Staff tab) lists sign-ins, payments, discounts, voids, refunds, menu and settings changes for the last 7 days (kept for a year).

**Tax and the bill.** In the **Settings** tab, **Tax and bill** sets the tax name and rate, whether menu prices already include it, the service charge, and the address, tax number and closing line on the bill. For GST, tick **Show as CGST + SGST** (the tax then prints as two equal halves) and add the SAC code (996331 for restaurant service) and an optional invoice prefix. The service charge is worked out first and is itself taxed. Until this is saved, no tax is charged and the dashboard says so. Each order keeps the rates it was sent with. **Bill**, on a table or a bill request, opens the bill: a **Tax invoice** when a tax number is set. Invoice numbers run in order through each financial year, April to March for a restaurant billing in rupees (as GST requires) and the calendar year otherwise, like `SR2026-27/0001`. Printing again keeps the number. If orders, a void or a discount change the bill after it was printed, it gets a new number and the old one is kept as replaced, listed in the day report. Every payment has an invoice: the bill printed for it, or one made when it is settled. A paid table's last bill prints as a copy with how it was paid; the Reports tab reprints any receipt.

**Discounts, voids and refunds.** **%** on a table (Tables tab or the floor view) adds a discount as a percentage or an amount, with a reason. It comes off the food, and service charge and tax shrink with it, so tax is only charged on what the guest pays. **Void** on an order (Live Orders) takes one or more of a dish off an unpaid order, with a reason; the order's amounts are worked out again with the rates it was sent with, an order with nothing left moves to the cancelled list, and the kitchen printer gets a void slip. **Refund** on a payment (Reports tab) gives money back by any method, up to what was paid. All three need the manager or owner role, or their PIN.

**Receipt printers.** In **Settings**, **Receipt printers** takes the network address of a kitchen printer and, optionally, a bill printer (most restaurant thermal printers take ESC/POS on port 9100; the address is on the printer's self-test slip). Kitchen tickets then print by themselves the moment an order arrives, by touch or by voice, with the table in large type; void slips go there too. Bills print with **Receipt printer** in the bill window, and a receipt can print each time a table pays. If a print fails (twice, a few seconds apart), the dashboard shows which ticket or bill didn't print, with **Print here** to print it from the browser and **Try again**. With no printer set, everything prints from the browser as before, and the kitchen screen's **Print new tickets** still works as a backup. `server/printer.js` lays out the tickets.

**End of day.** The **Reports** tab shows everything since the day was last closed: takings, food sales, discounts, service charge, tax, tips and refunds, each payment method, who took the payments, best sellers, voids, unpaid tables and the invoice range. **Close the day** takes the opening cash and the cash counted in the drawer, shows whether it matches (opening cash plus cash payments and cash tips, minus cash refunds), and starts a new report. Past closes are listed, and every report prints here or on the receipt printer.

**Sending an order.** Nothing reaches the kitchen until the guest confirms a read-back: tapping **Send to kitchen** shows the order and total first, and saying "send my order" makes the assistant read it back and wait for a yes. If the owner has chosen a dish to suggest with something in the order (Menu Control, **Details**, "Suggest with this dish"), it is offered once per order. For one minute after sending, and only until the kitchen starts it, the guest can take the order back (**Undo** on the tablet, or "cancel my order"); the dishes return to the cart.

**Importing a menu.** In the dashboard's **Import Menu** tab, drop the restaurant's PDF menu, photos of its pages, or a .txt/.csv price list. It is read on the staff computer, with PDF.js and, for photos and scanned PDFs, Tesseract (`shared/menuparse.js`), and nothing is uploaded: each section heading becomes one of the tablet's categories, in the menu's order, and each dish keeps its price and the menu's currency (AED, ₹, $, € and others; the currency then applies to every price in the app). Price ranges such as "AED 31–38" are flagged to check, and diet, spice and allergen tags are only suggestions. Before publishing, staff choose whether the import replaces the current menu (the default while it is still the sample menu) or adds to it, and whether to add dish photos. With photos on, `server/photos.js` finds a free-licensed photo for each dish on Wikipedia, saves it in `data/media/` and serves it from `/media/`, so tablets never load images from the internet; Menu Control, **Details**, can find another photo or remove one, and links each photo's author and licence. Photos and scans are read in English. Hold the camera straight above the page, in good light. A misread price would be charged to guests, so publishing from a picture requires ticking that every name and price was checked; lines the reader was unsure of are highlighted, a price that lost its decimal point is recovered and flagged, and a picture that mostly read badly says so and suggests retaking it. iPhone HEIC photos need saving as JPG first.

**Health.** The dashboard's **Health** tab shows whether the licence is working, and what to do when it isn't, with a count on the tab when it needs a look. The dashboard also shows a reminder until tax is set up.

**Allergies.** Each dish has an allergen list and a "the kitchen has checked this list" tick (Menu Control, **Details**). The assistant answers allergy questions ("does the korma have nuts?") only for ticked dishes; otherwise it calls a server and says so. "Nut-free" style filters show only ticked dishes. Every allergy question and its answer is listed under Service Requests. Dishes can also be tagged Jain and Halal.

**Guests.** The tablet has a language dropdown for English, Hindi, Marathi, Spanish, French, Arabic, German, Portuguese, Mandarin Chinese, Japanese, Bengali, Tamil and Telugu, plus a display menu for larger text, a slower voice and more time to speak. Every spoken reply is also shown as a large caption. Non-English speech is translated to English by Whisper, so it needs a multilingual model (the default). Tablet labels and assistant replies are translated for English, Hindi and Marathi; the other selected languages currently use English text. Staff can add Hindi and Marathi dish names. Typed requests are understood in English. Holding the mic button records until it's released, for a loud room; staff can switch tablets to **Noisy room** (Settings tab), which ignores more background noise. A note under the assistant tells guests where their voice goes, and **Voice privacy: This computer only** turns off Google's online voices and the browser's speech recognition.

**Kitchen and floor.** `/kitchen` shows tickets oldest first with a timer against the dish's prep time, a bump button, a sound for new orders and optional printing (80 mm receipt layout; with **Print new tickets**, each ticket prints once the guest's undo minute has passed). `/floor` is for waiters' phones: open requests by waiting time with sound and vibration, seated tables with how long they've been seated, **Settle** and **%** (discount) for tables that owe money, and a "my tables" choice kept on the phone.

**Backups.** The database is copied every night, and soon after start if the last copy is over a day old, to `BACKUP_DIR`, plus `BACKUP_COPY_DIR` if set. This runs by itself, with nothing to press in the dashboard. To check on it, look at the dated files in the backup folder. Backup files are named `crisp-<date>-<time>.db`; older `flavoria-…` copies are kept and pruned with them. To restore, stop the server and replace the restaurant's database file (`data/restaurants/<restaurant id>.db`, or `data/crisp.db` in standalone mode) with a backup file.

Tables start **Available** and become **Occupied** when the first order is sent to the kitchen. On upgrade, old session-only occupancy is reconciled against unpaid orders. The staff dashboard's **Tables** tab has a status switch for manually marking a table occupied or available. Guests can only select available tables from the landing page; opening an occupied table URL redirects them back to the table chooser.

**Paying.** A table is settled with **Mark paid** on its bill request, or with **Settle** on its card in the Tables tab or the floor view when the guests paid without asking from the tablet. Staff pick how it was paid (cash, card, UPI or other) and can add a tip. Settling marks the table's unpaid orders paid, closes its bill requests, records the payment and returns the table to **Available**. The Tables tab shows the last 24 hours' takings by method, tips, and any orders guests took back. A split bill is shared to the cent, with the leftover cents on the first shares, so the shares always add up to the total ("$5.34 + 2 × $5.33").

**Orders.** Order numbers only ever go up: one a guest takes back within its undo minute is kept on record (`cancelled_orders`) and its number is never reused. The kitchen list shows every order still being made, however many, plus up to 100 served in the last three hours. The dashboard and kitchen send the status they showed when bumping an order, so two taps from two screens move it on only once.

**Extras and requests.** The Settings tab lists every modifier the assistant and the dish customizer offer, from paid extras (extra cheese, add chicken) to free requests (no onion, make it mild). The owner ticks which are offered and sets each extra's price in the restaurant's own currency. Until the owner saves them, free requests are on, and paid extras are on only for a US-dollar menu, because their default prices mean nothing in another currency. Dishes from an imported menu's sections take the requests that suit any dish (no garlic, no onion, dairy-free, no nuts, spicier, milder, sauce on the side).

**Number of tables.** A table can only be removed once it is settled, its cart is empty and its tablet is released; otherwise the dashboard says which tables to clear first.

It deploys to any host that runs Node, such as a VPS, Render, Railway or Fly.io. Put it behind HTTPS; the session cookie is marked `Secure` automatically when the proxy sends `X-Forwarded-Proto: https`.

## Understanding what guests say (Claude)

With `ADMIN_URL` set and `ANTHROPIC_API_KEY` set in the Admin app, Claude works out what a guest meant: loose phrasing, mishearings, Hindi, Marathi and Hinglish ("do paneer tikka extra teekha aur ek mango mocktail"). Claude only picks the actions, from the same list the built-in matcher uses (add a dish, remove one, describe it, check an allergen, filter the menu, send the order, call a server, ask for the bill, leave a note for the kitchen). Every action still goes through this computer's validator, so a dish that isn't on the menu, a size or extra the dish doesn't have, or a price is dropped. Prices, the read-back before an order is sent, allergy answers (only from allergen lists the kitchen has confirmed) and the spoken replies all stay here.

Each request goes to the Admin app's `/admin/api/assistant`, signed with this restaurant's own session, and the Admin app calls Claude. The Anthropic key never leaves the Admin app, and only a restaurant that is in service gets an answer. What is sent: the words heard, the dish names and ids, sizes and extras, and what's in the order so far. No prices, no table or staff names, and no audio. Answers to the assistant's own yes/no questions ("Shall I send it?") are handled here without asking Claude.

Guests are told on the tablet, under the microphone, that their words go to Anthropic's Claude whenever it is in use (in English, Hindi and Marathi). Tablets set to keep voice on this computer (the offline voice privacy setting) never send words to Claude either.

If Claude doesn't answer within 9 seconds, or the Admin app isn't set up, the built-in matcher handles the request and Claude is left alone for a minute (10 minutes when the Admin app has no key), so guests never wait on a slow connection. The **Health** tab shows which one is in use. `server/brain.js` does this side; the prompt and tool list are in `Admin/src/lib/assistantBrain.ts`.

## Limits and protections

Each table may place 6 orders, make 10 staff calls and send 180 changes a minute. A device may hold 8 live connections, and connections that send data very slowly are dropped. The data folder is limited to the account running the server and to administrators. See [`../SECURITY.md`](../SECURITY.md) for what was tested.

## Voice input with Whisper

Table tablets transcribe speech with [OpenAI Whisper](https://github.com/openai/whisper), running locally on the restaurant's machine, so guests' audio never leaves it. The tablet uses [Silero VAD](https://github.com/ricky0123/vad) (the neural voice-activity detector from the [Alice](https://github.com/pmbstyle/Alice) assistant, running in the browser via WebAssembly) to tell when the guest starts and stops talking, so each turn ends at the natural pause rather than on a timer, and background chatter doesn't open one. It then sends that utterance as 16 kHz audio to `POST /api/tables/:t/transcribe`, and the server forwards it to `whisper-service/server.py`. The live menu's dish names are passed to Whisper as a hint so they're spelled correctly. Transcription is limited to 12 turns per minute per table.

One-time setup (needs Python 3.10+; no ffmpeg required):

```sh
python -m venv whisper-service/.venv
# NVIDIA GPU:
whisper-service/.venv/Scripts/python -m pip install torch --index-url https://download.pytorch.org/whl/cu128
# or CPU only:  ... --index-url https://download.pytorch.org/whl/cpu   (use WHISPER_MODEL=base.en)
whisper-service/.venv/Scripts/python -m pip install -r whisper-service/requirements.txt
```

(On macOS/Linux the interpreter is `whisper-service/.venv/bin/python`.) After that, `npm start` launches the Whisper service automatically; the first start downloads the model (~460 MB for `small`). `npm run whisper` runs it on its own. In English, the assistant's spoken replies use the Voicebox voice described below. Without Voicebox, and in other languages, they use Chrome's **Google UK English Female** voice at 1.12× speed, or 0.9× when the guest picks a slower voice (`VOICE_NAME` and `VOICE_RATE` in `customer-app/client/customer.jsx`), spoken a sentence at a time; Hindi and Marathi use the browser's hi-IN or mr-IN voice. Google's voices are synthesized online, so reply text (not guest audio) goes to Google. On browsers without it, another British female voice is used, then **Amy**, the local [Piper](https://github.com/OHF-Voice/piper1-gpl) voice from the Alice assistant, synthesized by the same service (`POST /api/tables/:t/speak`, cached, 30 replies per minute per table; the voice file, ~60 MB, downloads on first start). If Whisper isn't installed or stops responding, tablets fall back to the browser's built-in speech recognition and voice; if the VAD can't load, a simple loudness detector ends turns instead. The VAD's runtime files (`public/assets/vendor/ort`, `vad`, about 17 MB) are copied by `npm run build` and cached by tablets for a day.

## The assistant's voice with Voicebox

The assistant answers in English with a female voice from [Voicebox](https://github.com/jamiepine/voicebox) (MIT), made on the restaurant's computer, so reply text never leaves it. The default is Kokoro's **Heart** voice (`hexgrad/Kokoro-82M`, Apache 2.0), played at 0.93× (about 160 words a minute). In English it takes priority over the browser's voices. Hindi, Marathi and other languages keep using the browser's voices. `server/voicebox.js` creates the voice profile on first start. It makes each reply through `POST /generate/stream`, which keeps no copy, and caches repeated lines. If Voicebox stops, the server starts it again within seconds, and replies fall back to Piper's Amy, then to the browser's voice, until it is back.

Measured on an RTX 4050 laptop GPU, a Kokoro reply takes about 0.3 to 0.4 seconds through the app. Qwen CustomVoice voices are more expressive, but took 33 to 39 seconds per reply on that GPU, so they are too slow for guests on similar hardware.

One-time setup on Windows with an NVIDIA GPU: download `voicebox-server-cuda.tar.gz` and `cuda-libs-cu128-v1.tar.gz` from the [v0.5.0 release](https://github.com/jamiepine/voicebox/releases/tag/v0.5.0), check their `.sha256` files, and unpack both into `%LOCALAPPDATA%\voicebox-server\data\backends\cuda`, about 5 GB in total. Copy `cuda-libs.json` there too. `npm start` then launches `voicebox-server-cuda.exe` with that `data` folder and stops it on exit. Set `VOICEBOX_SERVER` if it lives elsewhere. The first start downloads the Kokoro model, about 330 MB, into the Hugging Face cache. Two endpoints the app could have used, the OpenAI-compatible `/v1/audio/speech` and Qwen VoiceDesign, exist only in Voicebox's unreleased code, not in 0.5.0.

## How it fits together

```
customer tablet (/table/4) ──┐                ┌── restaurant dashboard (/restaurant)
   speech capture, UI        │  JSON + SSE    │    login, orders, menu, requests
                             ▼                ▼
                     server/index.js     routes, staff auth, live updates
                     server/assistant.js voice command pipeline
                     server/store.js     SQLite: menu, carts, orders, requests, security log
                     shared/engine.js    menu rules, pricing, guardrails, parser, schemas
```

The assistant pipeline runs on the server, so a guest can't bypass it from the browser:

1. **Rate limit**: 6 commands per minute per table (HTTP 429 with `Retry-After`).
2. **Speech safety parse**: control characters stripped and a 240-character cap. The tablet stops listening after 12 seconds (18 when the guest chooses more time).
3. **Input guardrail**: prompt injection, price manipulation and off-topic requests get a polite refusal and are logged.
4. **Schema validation**: every tool call is checked against a strict schema. Any price field is stripped and logged.
5. **Pricing engine**: totals come from the menu table only. The tablet never sends a price.

Staff-only routes (`/api/admin/*`) require the session cookie, and writes are refused when the `Origin` header is another site. Closing a bill request in the dashboard settles that table's orders, so the tablet starts fresh for the next guests.

What the assistant is waiting for at each table (a "yes" to send the order, a size, a suggested pairing) is kept in the database (`assistant_state`), so a server restart mid-order doesn't lose it.

**Live updates.** Every change sends each open screen a fresh snapshot over Server-Sent Events. The menu, the largest part, goes to a screen when it connects and again only when the menu or its settings change, so a busy room doesn't resend it to every tablet on every tap. When this computer switches restaurant, the previous restaurant's database closes 30 seconds later, after any request still using it has finished.

## Look and feel

Both apps follow a short set of rules so they look deliberate rather than templated:
- **Colours** come only from the palette in `tailwind.config.cjs`: cream, paper, ink, muted, gold, line, and veg, danger and amber for states, each with `wash`/`line`/`dark` shades. Don't add one-off hex values. The only grey is `muted`.
- **Readable text**: at least 4.5:1 contrast. Gold buttons use ink text, because white on gold is 2.7:1.
- **Shadows** are tinted with the palette's warm ink, never plain black (also set in `tailwind.config.cjs`).
- **Focus outlines** are never removed: a gold-dark ring shows where keyboard focus is (`client/tailwind.css`).
- **Buttons** keep their label on one line. **No page scrolls sideways** at phone, tablet or desktop width. Wide tables scroll inside their own box, which must be `relative` so hidden labels stay inside it.
- **No jumping**: web fonts load with `display=optional`, so the page never re-flows when they arrive late.
- **Small details**: mono text uses a slashed zero, quoted phrases hang their opening quote outside the text edge, animations are short and switched off for people who ask for reduced motion, and errors say what's wrong in words.

## Project layout

Two separate front-end apps share one backend:

- `customer-app/`: the guest tablet app, with its own `public/index.html` + `public/table.html`. In `client/`: `customer.jsx` (entry: claiming the table and the tablet screen), `menu.jsx` (browsing and the dish customizer), `order.jsx` (cart, sending, undo, bill), `voice.jsx` (the assistant: microphone, speech detection, transcription, spoken replies), `session.jsx` (welcome screen and idle reset), `prefs.jsx` (language and display) and `landing.js` (the table chooser)
- `staff-app/`: the restaurant dashboard, with its own `public/admin.html`. In `client/`: `admin.jsx` (entry: sign-in, connecting, the dashboard shell and its actions), `tables.jsx` (Tables tab: settling, bills, and the tax, extras and tablet cards), `settings.jsx` (Settings tab, receipt printers), `staff.jsx` (Staff tab and who did what), `reports.jsx` (Reports tab and closing the day), `money.jsx` (discount, void, refund and manager-approval boxes, printing fallbacks), `menu.jsx` (Menu Control), `ingest.jsx` (Import Menu), `service.jsx` (orders, requests, health, security log, kitchen screen, floor view) and `common.jsx` (shared pieces)
- `client/ui.jsx`, `client/tailwind.css`: components and styles shared by both front ends
- `shared/engine.js`: menu/pricing/guardrail logic used by both the server and the browser
- `shared/menuparse.js`: reads an uploaded menu's text into sections and dishes (staff browser, tested in Node)
- `server/health.js`: the Health tab's cards (licence, and whether Claude or the built-in matcher understands speech)
- `scripts/loadtest.mjs`: the load test
- `scripts/supervise.mjs`, `scripts/setup-windows.ps1`: keeping the server running and updated on a restaurant computer, and setting one up
- `server/remote.js`: the remote entrance to the staff dashboard and the Cloudflare tunnel behind it
- `server/brain.js`: asks the Admin app (and through it, Claude) what a guest meant, with the built-in matcher as the fallback
- `server/printer.js`: kitchen tickets, bills and reports for network receipt printers (ESC/POS)
- `server/tls.js`: the local certificates behind HTTPS for tablets
- `server/voicebox.js`: the assistant's voice from Voicebox, which is started, checked and stopped with the server
- `server/`: the one HTTP server, SQLite store and assistant pipeline both apps talk to
- `public/assets/`: the built JS/CSS output for both apps (generated by `npm run build`, not hand-edited)

## Moving to a hosted database later

All database access lives in `server/store.js`. To move to Postgres or Supabase, reimplement that one file with the same functions; the routes and both apps stay the same.
