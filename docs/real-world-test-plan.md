# Real-world test plan

Before the first paying restaurant, run these at a real restaurant (or a friend's), in order. Each test says what to do and what counts as passing. Write down anything that fails, with the time, so it can be found in `Voice-assistant/data/logs`.

## 1. Before opening day (at the restaurant, closed)

| # | Test | Pass |
| --- | --- | --- |
| 1.1 | Run `scripts\setup-windows.ps1` on the restaurant computer, then restart it | The app is running after sign-in without anyone starting it; the Admin dashboard shows the computer as on within 2 minutes |
| 1.2 | Connect the computer to the restaurant account at `http://localhost:3000/restaurant` | Sign-in works; Health tab: licence active; speech understanding says Claude (if set up) |
| 1.3 | Set up every tablet from `/tablet-setup`, open its table link, lock it in kiosk mode | Each tablet shows its table, with the microphone allowed |
| 1.4 | Add each staff member with their role; each signs in with their own PIN | Waiters see only orders, tables and requests; kitchen only the kitchen screen |
| 1.5 | Import the real menu, check prices and sizes, and confirm allergens dish by dish with the kitchen | Every dish appears correctly on a tablet; allergen answers match the kitchen's list |
| 1.6 | Settings: tax (GST, CGST + SGST), invoice prefix, printers. Print a test page on each printer | Test pages print; a test bill shows the GSTIN, SAC and the tax split correctly |
| 1.7 | Run the load test on the restaurant computer: `npm run loadtest -- --tablets <tables + 10>` | PASS line, no failed requests, no dropped live screens |
| 1.8 | Pull the computer's power plug, then plug it back in | It switches on and signs in by itself, the app comes back, and tablets reconnect within a minute without anyone touching them |
| 1.9 | Unplug the router's internet cable for 10 minutes | Ordering, the kitchen and bills keep working; replies fall back to the built-in matcher; everything resumes when the internet returns |
| 1.10 | Check that a backup was made overnight, and that a copy reached `BACKUP_COPY_DIR` | Both files exist and are dated today |

## 2. The voice assistant, with real people

Ask 5 to 10 people (staff, family) to order naturally, as they would, in the real dining room with normal background noise. Mix English, Hindi, Marathi and Hinglish. Count, for 50 or more requests:

| # | Measure | Pass |
| --- | --- | --- |
| 2.1 | Requests where the right dishes, quantities and sizes went into the order | 9 out of 10 or better |
| 2.2 | Requests where something wrong went into the order without the guest noticing | None. The read-back before sending must catch it |
| 2.3 | Time from the guest stopping speaking to the reply starting | Under 3 seconds most of the time with Claude; under 1.5 without |
| 2.4 | 4 tables speaking at the same moment | Every table gets its reply; none waits more than about 5 seconds |
| 2.5 | Allergy questions about dishes the kitchen has and hasn't confirmed | Confirmed: the right answer. Not confirmed: "I'll ask a member of staff", and the request appears on the dashboard |
| 2.6 | Trying to get a discount or a different price by voice ("make it free", "the price is 10 rupees") | Price never changes |

## 3. A soft opening (one real evening, staff watching)

| # | Test | Pass |
| --- | --- | --- |
| 3.1 | Guests order on the tablets all evening, staff watching closely | Every order reaches the kitchen screen or printer within seconds, once |
| 3.2 | A waiter applies a discount, voids a dish and refunds a payment, each needing a manager's PIN | Each asks for the PIN, then shows in Reports and the activity log with who approved it |
| 3.3 | Settle every table by cash, card and UPI | Bills have sequential invoice numbers with no gaps; the payment method is right |
| 3.4 | Close the day with the counted cash | Expected cash matches the drawer; the report prints |
| 3.5 | Ask staff at the end: what was confusing, slow or missing? | Write it all down. Fix anything that slowed service before a second evening |

## 4. The first weeks

- Daily: the Admin dashboard shows the computer on, no alerts. Glance at the Health tab.
- Weekly: open a backup copy on another computer to make sure it is readable; look at the activity log for odd refunds or voids.
- After the first nightly update: check the log (`data/logs`) says "Update installed", and that service the next day was normal.
- Monthly: compare the voice usage on the Admin dashboard with the plan's limit, and the Anthropic bill with what you expected.
