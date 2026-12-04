# Kindle Setup Guide: Classic Native Mode (Jailbreak + KUAL + FBInk)

> **⚠️ Disclaimer:** This guide is for educational and hobbyist purposes only. Modifying or jailbreaking your Kindle is done entirely at your own risk and may void your warranty. If you prefer not to jailbreak your device, use the built-in browser mode described in the main [README](../README.md).

Step-by-step checklist for setting up **Native Mode (Jailbreak + KUAL + FBInk)**. Follow the steps in exact order to avoid losing jailbreak eligibility via background Amazon firmware updates.

> **Tip:** For newer jailbreaks using **WinterBreak2 v1.1.0+**, you do not need MRPI, KUAL, or the legacy Universal Hotfix — see the streamlined instructions in the main [README](../README.md).

---

## Step 1. Check Firmware & Block Auto-Updates (BEFORE enabling Wi-Fi!)

> **⚠️ Critical:** As soon as a Kindle connects to Wi-Fi, it downloads the latest firmware update in the background. If it updates to `5.18.6+`, public jailbreaks are blocked.

1. **Enable Airplane Mode** on your Kindle.
2. Open **Settings → Device Options → Device Info** and check your firmware version:
   - **Up to `5.18.0`:** Supported by **WinterBreak** (via Mesquito).
   - **`5.18.1` – `5.18.5.0.1`:** Supported by **AdBreak** (requires Special Offers ads enabled).
   - **`5.18.6+`:** Public jailbreaks are closed — use the browser mode (`~ds`) instead.
3. **Protect storage against OTA downloads ("Storage Padding"):**
   - Connect your Kindle to a computer over USB.
   - If any `update*.bin` file exists in the root directory, **delete it immediately**.
   - Check available space (`df -m /Volumes/Kindle`) and fill it with dummy files so only **~25–35 MB** remains free (enough for the exploit, too small for a ~350 MB Amazon update).
   - **FAT32 4 GB file limit note:** On 8–32 GB Kindles, create multiple `2048` MB chunks (on macOS use `bs=1m`, on Linux use `bs=1M`):

```bash
mkdir -p /Volumes/Kindle/_ota_filler
df -m /Volumes/Kindle
# macOS example (add pad2.bin, pad3.bin... if free space > 2 GB):
dd if=/dev/zero of=/Volumes/Kindle/_ota_filler/pad1.bin bs=1m count=2048
# Fill the remainder down to ~30 MB free with a final pad_last.bin
```

---

## Step 2. Perform the Jailbreak

1. Enable Wi-Fi on the Kindle.
2. Apply the appropriate exploit (**WinterBreak** for `≤ 5.18.0` or **AdBreak** for `5.18.1–5.18.5.0.1`) following the official KindleModding / MobileRead Wiki instructions.
3. Right after initial jailbreak, **install the Hotfix** to persist it across reboots.

---

## Step 3. Permanently Block OTA Updates & Clean Up

1. **Install the OTA blocker (`renameotabin`)** so the Kindle can never silently update itself.
2. Connect the Kindle over USB and **delete the temporary `_ota_filler` folder** to reclaim storage.

---

## Step 4. Install MRPI & Packages (`KUAL`, `USBNetwork`, `FBInk`)

Required packages:
- **MRPI** (MobileRead Package Installer) — `.bin` package installer.
- **KUAL** (Kindle Unified Application Launcher) — menu launcher for extensions.
- **USBNetwork** — optional SSH access over Wi-Fi or USB.
- **FBInk** — direct E-Ink framebuffer image renderer.

**Installation order:**
1. Connect the Kindle via USB.
2. Extract the **MRPI archive** into the Kindle USB root so `/Volumes/Kindle/extensions/MRInstaller/` and `/Volumes/Kindle/mrpackages/` exist.
3. Copy the `.bin` installer files (`KUAL` Booklet / CoPlate, `USBNetwork`, `FBInk`) into `/Volumes/Kindle/mrpackages/` (`/mnt/us/mrpackages/` on the device).
4. Safely eject and unplug the Kindle.
5. In the Kindle home search bar, type:

```text
;log mrpi
```

and press **Enter**. Wait for automatic installation and UI restart.

---

## Step 5. Install & Configure the Dashboard Client (`kindledash`)

1. Connect your Kindle via USB and copy the extension folder from this repository:

```bash
cp -R kindle-client/extensions/kindledash /Volumes/Kindle/extensions/kindledash
```

2. **Download an up-to-date CA certificate bundle** (needed for HTTPS on older Kindle root certs):

```bash
curl -L https://curl.se/ca/cacert.pem -o /Volumes/Kindle/extensions/kindledash/cacert.pem
```

3. Create `/Volumes/Kindle/extensions/kindledash/config.sh` (automatically sourced by `dash.sh`, so updating `dash.sh` preserves your settings):

```sh
DASH_BASE_URL="https://your-server.example.com" # or http://<LAN-IP>:3080
DASH_KEY="your_read_only_DASHBOARD_KEY"
WIDTH="1072"   # Match your Kindle screen width (600, 758, 1072, or 1264)
HEIGHT="1448"  # Match your Kindle screen height (800, 1024, 1448, or 1680)
```

> Note: `menu.json` launches `dash.sh` explicitly via `/bin/sh`, so it works cleanly even when `/mnt/us` (FAT32) is mounted `noexec`.

---

## Step 6. Launch & Control

1. Safely eject and unplug your Kindle.
2. Open **KUAL** from your Kindle Library.
3. Open **Kindle Dashboard** and pick your mode:
   - **Start Battery Mode (RTC Sleep, 5 min)** — runs Smart Auto mode (1 min live updates while plugged into a wall charger; 5 / 15 / 30 min deep RTC sleep with Wi-Fi off on battery).
   - **Start USB Desk Mode (Awake, 1 min)** — always-awake 1-minute refresh mode.
4. **How to stop the dashboard and restore normal Kindle UI:**
   - Because the dashboard stops the stock GUI (`framework` / `lab126_gui`), the KUAL menu is unavailable while running.
   - **Without SSH:** Hold the power button for ~10–15 seconds to reboot — the Kindle boots back into the normal library.
   - **Over SSH:** Run `sh /mnt/us/extensions/kindledash/dash.sh stop`.
   - Persistent diagnostics log (auto-trimmed to 16 KB): `/mnt/us/extensions/kindledash/dash.log`.
