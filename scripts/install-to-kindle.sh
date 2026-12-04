#!/bin/sh
set -eu

KINDLE_MOUNT="${KINDLE_MOUNT:-/Volumes/Kindle}"
DASH_BASE_URL="${DASH_BASE_URL:-}"
DASH_KEY="${DASH_KEY:-}"
WIDTH="${WIDTH:-1072}"
HEIGHT="${HEIGHT:-1448}"
SKIP_WB2=0
WB2_URL="https://github.com/KindleModding/Winterbreak2/releases/download/v1.1.0/wb2.zip"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --mount) KINDLE_MOUNT="$2"; shift 2 ;;
    --server) DASH_BASE_URL="$2"; shift 2 ;;
    --key) DASH_KEY="$2"; shift 2 ;;
    --width) WIDTH="$2"; shift 2 ;;
    --height) HEIGHT="$2"; shift 2 ;;
    --skip-wb2) SKIP_WB2=1; shift ;;
    -h|--help)
      cat <<EOF
Usage: sh scripts/install-to-kindle.sh [options]
  --mount PATH     Kindle USB mount path (default: /Volumes/Kindle)
  --server URL     Dashboard server URL (e.g. http://192.168.1.50:3080)
  --key TOKEN      Read-only DASHBOARD_KEY
  --width PX       Screen width in pixels (default: 1072 for Kindle Voyage/PW3/PW4)
  --height PX      Screen height in pixels (default: 1448 for Kindle Voyage/PW3/PW4)
  --skip-wb2       Skip downloading WinterBreak2 (if Kindle is already jailbroken)
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO_ROOT=$(CDPATH= cd -- "${SCRIPT_DIR}/.." && pwd)

if [ ! -d "$KINDLE_MOUNT" ]; then
  echo "ERROR: Kindle drive not found at '${KINDLE_MOUNT}'." >&2
  echo "Connect your Kindle via USB or pass --mount /path/to/Kindle" >&2
  exit 1
fi

echo "==> Found Kindle: ${KINDLE_MOUNT}"

# 1. Remove any pending OTA firmware updates in the Kindle root
for f in "${KINDLE_MOUNT}"/update*.bin "${KINDLE_MOUNT}"/update.bin.tmp.partial; do
  if [ -e "$f" ]; then
    echo "==> Removing pending OTA file: $f"
    rm -f "$f"
  fi
done

# 2. Install WinterBreak2 v1.1.0 (includes OTA blocking, FBInk, and .sh Scriptlets)
if [ "$SKIP_WB2" -eq 0 ]; then
  TMP_ZIP=$(mktemp /tmp/wb2.XXXXXX.zip)
  echo "==> Downloading WinterBreak2 v1.1.0..."
  curl -fsSL "$WB2_URL" -o "$TMP_ZIP"
  unzip -oq "$TMP_ZIP" -d "$KINDLE_MOUNT"
  rm -f "$TMP_ZIP"
  echo "==> Extracted WinterBreak2 to ${KINDLE_MOUNT}/winterbreak2/"
fi

# 3. Copy the kindledash client files
EXT_DST="${KINDLE_MOUNT}/extensions/kindledash"
mkdir -p "$EXT_DST"
cp "${REPO_ROOT}/kindle-client/extensions/kindledash/config.xml" "$EXT_DST/"
cp "${REPO_ROOT}/kindle-client/extensions/kindledash/menu.json" "$EXT_DST/"
cp "${REPO_ROOT}/kindle-client/extensions/kindledash/dash.sh" "$EXT_DST/"

# 4. Download an up-to-date CA bundle (required for HTTPS on older Kindle root certs)
if [ ! -f "${EXT_DST}/cacert.pem" ]; then
  echo "==> Downloading cacert.pem..."
  curl -fsSL "https://curl.se/ca/cacert.pem" -o "${EXT_DST}/cacert.pem"
fi

# 5. Copy Scriptlets into documents/ (appear directly in the Kindle Library)
DOCS_DST="${KINDLE_MOUNT}/documents"
mkdir -p "$DOCS_DST"
cp "${REPO_ROOT}/kindle-client/documents/Dashboard_Battery_RTC.sh" "$DOCS_DST/"
cp "${REPO_ROOT}/kindle-client/documents/Dashboard_USB_Desk.sh" "$DOCS_DST/"
# Clean hidden macOS AppleDouble files (._*) that can confuse the Kindle library indexer
rm -f "${DOCS_DST}"/._* "${EXT_DST}"/._*

# 6. Create or update local config.sh
CFG_FILE="${EXT_DST}/config.sh"
if [ -n "$DASH_BASE_URL" ] || [ -n "$DASH_KEY" ] || [ ! -f "$CFG_FILE" ]; then
  FINAL_URL="${DASH_BASE_URL:-http://192.168.1.100:3080}"
  FINAL_KEY="${DASH_KEY:-change-me-long-random-read-token}"
  cat > "$CFG_FILE" <<EOF
# Local Kindle Dashboard client configuration
DASH_BASE_URL="${FINAL_URL}"
DASH_KEY="${FINAL_KEY}"
WIDTH="${WIDTH}"
HEIGHT="${HEIGHT}"
EOF
  echo "==> Wrote config: ${CFG_FILE} (${WIDTH}x${HEIGHT}, ${FINAL_URL})"
else
  echo "==> Preserved existing ${CFG_FILE}"
fi

echo ""
echo "DONE! Next steps on your Kindle:"
if [ "$SKIP_WB2" -eq 0 ]; then
  echo "  1. Safely eject your Kindle and unplug the USB cable."
  echo "  2. Disable Airplane Mode and connect your Kindle to Wi-Fi."
  echo "  3. Open Menu (three dots) -> Experimental Browser -> https://penguins184.xyz/wb2"
  echo "  4. Tap Jailbreak and wait for completion and automatic reboot."
  echo "     (Do NOT install legacy Universal Hotfix — WinterBreak2 v1.1.0 includes everything!)"
  echo "  5. Update server URL/key if needed:"
  echo "     sh scripts/install-to-kindle.sh --skip-wb2 --server http://<SERVER-IP>:3080 --key <DASHBOARD_KEY>"
  echo "  6. In your Kindle Library, tap 'Kindle Dashboard (Auto)'!"
else
  echo "  1. Safely eject your Kindle and unplug the USB cable."
  echo "  2. In your Kindle Library, tap 'Kindle Dashboard (Auto)' (or 'Kindle Dashboard (USB 1 min)')."
fi
