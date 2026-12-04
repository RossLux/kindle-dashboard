# Kindle E-Ink Dashboard

An autonomous, zero-API-key E-Ink home and desk dashboard for jailbroken Kindle devices, powered by a lightweight **Bun + TypeScript** server (Raspberry Pi, Linux VPS, or macOS).

Designed specifically for daily life in Ukraine: live clock, weather & 3-day forecast, air quality, real-time air-raid alerts (with an optional secondary region), and today/tomorrow power outage timelines — with **smart adaptive power management** (1-minute live clock on wall power, deep RTC sleep on battery).

<p align="center">
  <img src="assets/dashboard-preview.png" alt="Kindle E-Ink Dashboard Preview (1072×1448 grayscale)" width="420" />
</p>

## Features

1. **Dark Header:** Large `Europe/Kyiv` clock, date, Kindle battery level & charging indicator, current temperature + feels-like (Open-Meteo), and a subtle battery refresh-mode pill under the clock (automatically hidden when plugged in).
2. **Air-Raid Alerts:**
   - Primary banner for your current region (defaults to Kyiv; supports all Ukrainian regions via the public `ubilling.net.ua` feed, with optional `alerts.in.ua` token + automatic fallback).
   - Optional **compact secondary alert pill** on the right to keep an eye on a second city/region (`ALERT_SECONDARY_REGION_NAME`).
3. **Power Outage Schedule (Today + Tomorrow):**
   - Built-in support for **YASNO** (Kyiv / Dnipro), **Prykarpattiaoblenergo** (`svitlo.oe.if.ua`), and manual push via `POST /api/push-outages`.
   - 24-hour today timeline with a live current-time marker, next power-on / power-off time, and total hours-with-power summary.
   - Aligned 24-hour **tomorrow timeline** that appears automatically as soon as the grid operator publishes it.
4. **3-Day Weather Forecast:** Minimalist monochrome vector weather icons, precipitation probability, high/low temperatures, **sunrise & sunset times**, and **wind speed** (`m/s`) — all from Open-Meteo with no API keys required.
5. **Air Quality & Atmosphere:** European Air Quality Index (**EAQI**) with a segmented E-Ink gauge, **PM2.5**, **PM10**, **humidity (%)**, and **barometric pressure (mmHg)** via Open-Meteo Air Quality.
6. **Optional AI Quota Cards (`DASHBOARD_BOTTOM_MODE=quotas`):** Switch the two bottom cards to display Claude / Gemini / Codex usage quotas if desired.

## Engineering Highlights

- **Crisp E-Ink Rendering:** SVG → `@resvg/resvg-js` → strict 8-bit 1-channel Grayscale (`colorType=0`) non-interlaced PNG via `sharp`, scaled cleanly for any Kindle resolution (`600×800`, `758×1024`, `1072×1448`, `1264×1680`).
- **Anti-Silent-Failure:** Upstream failures are never masked as "no alert" or "no outages". Stale cached data displays its timestamp badge; cold failures show an explicit error state. Built-in SWR cache with exponential backoff on `HTTP 429`.
- **Smart Auto-Adaptive Power Management (`dash.sh`):**
  - **On wall power (`chg=1`):** Refreshes **every 1 minute (`60s`)**, aligned to the top of each minute (`:01–:02`), with no refresh pill shown.
  - **On battery (`chg=0`):** Automatically switches to deep **RTC suspend** with Wi-Fi disabled between wakes — **5 min** daytime, **15 min** when battery `≤ 15%`, and **30 min** overnight (`00:00–07:00` Kyiv time), showing `updates every X min` under the clock.
  - Automatic Wi-Fi toggle recovery after stale DHCP/router drops, hardware RTC `since_epoch` alarm verification, time-based 15-minute full E-Ink flash against ghosting, and a compact bounded persistent log (`extensions/kindledash/dash.log`).
- **Key Isolation:** Separate read-only `DASHBOARD_KEY` (for Kindle) and write-only `PUSH_API_KEY` (`Authorization: Bearer` header only), fail-closed write endpoints, and constant-time key comparison (`timingSafeEqual`).
- **Multilingual UI (`DASHBOARD_LANGUAGE`):** Supports **English** (default) and **Ukrainian** (`english` / `ukrainian` or `en` / `uk`), plus optional per-request `?lang=uk` / `?lang=en` preview override.

---

## Project Structure

```text
src/
  types.ts            # Dashboard data types with explicit error/unknown states
  i18n.ts             # English (default) & Ukrainian UI strings + region name mapping
  collectors.ts       # Open-Meteo (weather + AQI), ubilling/alerts.in.ua, YASNO/OE IF, SWR cache
  renderer.ts         # SVG -> 8-bit 1-channel Grayscale PNG (resvg + sharp)
  server.ts           # Bun HTTP server, X-Refresh-Sec header, auth, ES3 browser view
  dashboard.test.ts   # Automated test suite
kindle-client/
  documents/          # WinterBreak2 / SH_Integration scriptlets for the Kindle Library
  extensions/kindledash/
    dash.sh           # Autonomous Kindle client (smart auto / RTC / USB)
    config.sh.example # Client config template
    config.xml, menu.json # KUAL launcher compatibility
scripts/
  install-to-kindle.sh    # One-command installer for USB-mounted Kindle
  push-outages-example.sh # Example manual outage push script
  push-from-mac.ts        # Optional macOS AI quota pusher (for quotas mode)
  sync-gemini-usage.ts    # Optional manual snapshot helper for agy -p /usage
deploy/
  kindle-dash.service       # systemd unit template for Raspberry Pi / Linux VPS
  caddy.conf                # Caddy reverse proxy template
  com.kindledash.push.plist # Optional macOS LaunchAgent
docs/
  kindle-jailbreak-setup.md # Detailed guide for classic Jailbreak + MRPI + KUAL + FBInk
```

---

## Quick Start: 1. Server Setup (Raspberry Pi / Linux VPS / macOS)

1. Install [Bun](https://bun.sh/) and Cyrillic-capable fonts (on Linux):
   ```bash
   sudo apt-get install -y fonts-dejavu-core
   ```
   *(Optionally drop `Inter` TTF font files into `./fonts`.)*

2. Copy `.env.example` to `.env`, set long random values for `DASHBOARD_KEY` and `PUSH_API_KEY`, and customize your city/queue (defaults to **Kyiv, YASNO queue `1.1`**):
   ```bash
   cp .env.example .env
   nano .env
   ```

3. Install dependencies, verify types & tests, and start the server:
   ```bash
   bun install
   bun run typecheck
   bun test
   bun run start
   ```

4. Verify in your browser (set `HOST=0.0.0.0` in `.env` for LAN access from Kindle):
   - `http://<SERVER-IP>:3080/health`
   - `http://<SERVER-IP>:3080/preview.svg?key=<DASHBOARD_KEY>`
   - `http://<SERVER-IP>:3080/dashboard.png?key=<DASHBOARD_KEY>&w=1072&h=1448&bat=80`

5. For 24/7 autostart on Raspberry Pi / Linux, adapt [`deploy/kindle-dash.service`](deploy/kindle-dash.service) and enable it with `sudo systemctl enable --now kindle-dash`.

---

## Quick Start: 2. Kindle Client Setup

> **⚠️ Disclaimer:** This project is provided purely for educational and hobbyist purposes and is not affiliated with Amazon. The author **does not encourage** jailbreaking or modifying your device — any firmware modification or jailbreak is performed voluntarily and **strictly at your own risk** (it may void your warranty or cause software issues). All software is provided `"AS IS"` without warranty of any kind. If you prefer not to jailbreak your Kindle, use **Option B** via the built-in web browser.

### Option A — Native Mode (Jailbreak + FBInk, Recommended)

#### Step 2.1. If your Kindle is NOT jailbroken yet (WinterBreak2 v1.1.0+)
Always check up-to-date firmware compatibility at [kindlemodding.org](https://kindlemodding.org/) before starting.

1. **Enable Airplane Mode** on your Kindle — keep Wi-Fi off until OTA updates are blocked.
2. Check your firmware version (**Settings → Device Options → Device Info**).
3. Connect your Kindle via USB (mounts as `/Volumes/Kindle` on macOS) and run the installer **without `--skip-wb2`** — it removes any pending `update*.bin` files, extracts WinterBreak2 v1.1.0, and installs the dashboard client:
   ```bash
   sh scripts/install-to-kindle.sh \
     --server "http://<SERVER-IP>:3080" \
     --key "<DASHBOARD_KEY>" \
     --width 1072 \
     --height 1448
   ```
   *(Common resolutions — Paperwhite 3/4/Voyage: `1072×1448`, Paperwhite 1/2: `758×1024`, Basic: `600×800`, Oasis 2/3: `1264×1680`.)*
4. Safely **Eject** the Kindle and unplug the USB cable.
5. Disable Airplane Mode, connect the Kindle to your home Wi-Fi, and open **Menu (three dots) → Experimental Browser**.
6. Navigate to `https://penguins184.xyz/wb2`, tap **Jailbreak**, and wait for the installation and automatic reboot to finish.
   - *Important:* **Do not install** the legacy `Update_hotfix_universal.bin` on top of WinterBreak2 v1.1.0 — it already bundles OTA blocking, `FBInk`, and `.sh` Scriptlets.
7. After reboot, open your Kindle Library and tap **`Kindle Dashboard (Auto)`**.

*(For the classic workflow using OTA Storage Padding / MRPI / KUAL / AdBreak, see [`docs/kindle-jailbreak-setup.md`](docs/kindle-jailbreak-setup.md).)*

#### Step 2.2. If your Kindle is ALREADY jailbroken
Connect your Kindle over USB and run the installer with `--skip-wb2`:

```bash
sh scripts/install-to-kindle.sh \
  --skip-wb2 \
  --server "http://<SERVER-IP>:3080" \
  --key "<DASHBOARD_KEY>" \
  --width 1072 \
  --height 1448
```

Then:
1. Safely **Eject** your Kindle and unplug the USB cable.
2. Ensure Wi-Fi is connected on the Kindle.
3. In the Kindle Library, tap **`Kindle Dashboard (Auto)`** — it will refresh every 1 minute while plugged into wall power and automatically switch to 5 / 15 / 30 min RTC deep sleep on battery.

> **How to exit back to the normal Kindle UI:** Hold the power button for ~10–15 seconds to reboot. The dashboard does not autostart on boot, so your Kindle will return to its normal library.
> **Power note:** For continuous desk operation, plug into a regular **wall USB charger**, not a computer (connecting to a computer switches the Kindle into USB Drive Mode and stops the dashboard).

### Option B — No Jailbreak (Built-in Kindle Browser)
Open `http://<SERVER-IP>:3080/?key=<DASHBOARD_KEY>&w=1072&h=1448` in the Kindle's browser and type `~ds` in the Kindle search bar to temporarily disable the screensaver.

---

## Configuration (`.env`)

| Variable | Default | Description |
|---|---|---|
| `HOST` / `PORT` | `127.0.0.1` / `3080` | Server bind host and port (use `HOST=0.0.0.0` for LAN access from Kindle) |
| `DASHBOARD_LANGUAGE` | `english` | Dashboard UI language: `english` or `ukrainian` (also accepts `en` / `uk`; override per request with `?lang=`) |
| `DASHBOARD_KEY` | — | Read-only key for `/dashboard.png`, `/preview.svg`, `/` |
| `PUSH_API_KEY` | — | Separate write-only key for `POST /api/push-outages` and `/api/push-quotas` |
| `WEATHER_LAT` / `WEATHER_LON` | `50.4501` / `30.5234` | City coordinates for Open-Meteo weather & air quality |
| `ALERT_REGION_NAME` / `ALERT_REGION_UID` | `Kyiv` / `31` | Primary air-raid alert region (accepts English or Ukrainian name for `ubilling`, UID for `alerts.in.ua`) |
| `ALERT_SECONDARY_REGION_NAME` | *(disabled)* | Optional compact secondary alert pill on the right (e.g. `Lviv Oblast`) |
| `OUTAGE_PROVIDER` / `OUTAGE_QUEUE` | `yasno` / `1.1` | `yasno` (Kyiv/Dnipro), `prykarpattia` (`svitlo.oe.if.ua`), or `manual` |
| `DASHBOARD_BOTTOM_MODE` | `environment` | `environment` (3-day forecast + Air Quality) or `quotas` (AI quotas) |
| `USB_REFRESH_SEC` / `BAT_DAY_REFRESH_SEC` | `60` / `300` | Refresh intervals on charger (1 min) and on battery daytime (5 min) |
| `BAT_LOW_REFRESH_SEC` / `BAT_NIGHT_REFRESH_SEC` | `900` / `1800` | Battery intervals at `≤ 15%` charge (15 min) and overnight `00:00–07:00` (30 min) |

## Troubleshooting

- **Server:** `sudo systemctl status kindle-dash` / `journalctl -u kindle-dash -n 50`
- **Kindle:** Plug your Kindle into a computer via USB and inspect `/Volumes/Kindle/extensions/kindledash/dash.log` (bounded persistent log of startups, errors, Wi-Fi recoveries, power mode changes, and hourly battery heartbeats).

## License

[MIT](LICENSE)
