# Hardware for one restaurant

What to buy for a restaurant running Crisp, and why. Prices change quickly, so check current prices with your local suppliers; the notes say where spending more matters and where it doesn't.

## The restaurant computer (one)

It runs the server, the database, speech recognition (Whisper) and the assistant's voice (Voicebox). Guests' audio never leaves it, so it needs some power.

| Part | Recommended | Minimum | Why |
| --- | --- | --- | --- |
| Graphics | NVIDIA GPU with 6 GB or more (RTX 3050 / 4050 or better) | none (CPU only) | Whisper `small` and the Kokoro voice run on the GPU. Measured on an RTX 4050 laptop: a spoken reply in 0.3 to 0.4 s. Without a GPU, setup picks Whisper `base`, which is slower and less accurate, especially in Hindi and Marathi |
| Processor | 6 cores or more (Core i5 / Ryzen 5, recent) | 4 cores | Whisper on the CPU, and the server |
| Memory | 16 GB | 8 GB | Whisper, Voicebox and the browser for the staff dashboard together |
| Storage | 256 GB SSD or more | 128 GB SSD | The app, speech models (a few GB) and backups. An SSD, not a hard disk |
| System | Windows 11 | Windows 10 | `scripts/setup-windows.ps1` is for Windows |
| Network | Wired Ethernet to the router | Wi-Fi | Tablets and printers talk to it all evening |

A small desktop or mini PC with a GPU suits a counter better than a laptop: no battery to wear out, and it can be set to switch on by itself after a power cut (BIOS: "Restore on AC power loss"). A gaming laptop works if it stays plugged in with its lid open, or set to do nothing when closed.

## Table tablets (one per table)

| | Recommended | Why |
| --- | --- | --- |
| Type | 10 to 11 inch Android tablet with Chrome | Guests read the menu on it. Chrome is what the tablet app was built and checked with. iPads should work in Safari but haven't been tested: try one, including the microphone, before buying several |
| Memory | 4 GB or more | The menu with photos and the speech detector run in the browser |
| Microphone | A tablet known for decent call quality | Guests speak from across the table in a noisy room. Test one before buying many |
| Mounting | A stand that keeps it charging, with a lock or cable if needed | Tablets must stay on charge all service |
| Kiosk mode | Android screen pinning or a kiosk browser (iPad: Guided Access) | Keeps guests in the app |

The load test (`npm run loadtest`) ran 60 tablets and 5 staff screens against one server with 95% of requests answered within 36 ms, so ordering itself is limited by the room, not the server. It doesn't include speech recognition, which depends on the GPU: check that with real tablets talking at once (see the [real-world test plan](./real-world-test-plan.md)).

## Staff

- The staff dashboard runs in a browser on the restaurant computer, or on any phone or tablet on the same Wi-Fi. A cheap Android phone per waiter works for the floor view (`/floor`).
- A screen in the kitchen for `/kitchen` if you don't print tickets: an old tablet or a small monitor with a mini PC.

## Printers (optional)

| | Recommended | Why |
| --- | --- | --- |
| Kitchen | 80 mm thermal receipt printer with **Ethernet (LAN)** and ESC/POS, e.g. Epson TM-T82 / TM-T20 series, TVS RP3200, or similar | Tickets print by themselves as orders arrive (port 9100). USB-only printers can only print from the browser |
| Bill | The same model at the counter | Bills and end-of-day reports |
| Paper | 80 mm thermal rolls | |

Give each printer a fixed address on the router. A cash drawer plugged into the bill printer is not opened by Crisp yet.

## Network and power

| | Recommended | Why |
| --- | --- | --- |
| Router | A dual-band (2.4 + 5 GHz) router or mesh that covers the whole dining room, with DHCP reservations | Tablets keep a live connection all evening. Reservations give the computer and printers fixed addresses |
| Internet | Any broadband, plus a mobile hotspot as backup | Needed for the licence check, Claude (if used) and updates. Ordering keeps working offline |
| UPS | A small UPS (600 VA or more) for the computer and router | Rides through short cuts and protects the database during a sudden power loss |

## Optional

- A USB drive or a cloud-synced folder (OneDrive, Google Drive) for off-site backups (`BACKUP_COPY_DIR`).
- Spare tablet and charger, so a broken one doesn't close a table.
