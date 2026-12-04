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
  --mount PATH     Шлях до USB-диска Kindle (за замовчуванням /Volumes/Kindle)
  --server URL     URL сервера (напр. http://192.168.1.50:3080)
  --key TOKEN      Read-only ключ DASHBOARD_KEY
  --width PX       Ширина екрана (за замовчуванням 1072 для Kindle Voyage)
  --height PX      Висота екрана (за замовчуванням 1448 для Kindle Voyage)
  --skip-wb2       Не завантажувати WinterBreak2 (якщо Kindle вже з джейлбрейком)
EOF
      exit 0
      ;;
    *)
      echo "Невідомий параметр: $1" >&2
      exit 1
      ;;
  esac
done

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO_ROOT=$(CDPATH= cd -- "${SCRIPT_DIR}/.." && pwd)

if [ ! -d "$KINDLE_MOUNT" ]; then
  echo "ПОМИЛКА: диск Kindle не знайдено за шляхом '${KINDLE_MOUNT}'." >&2
  echo "Підключіть Kindle по USB або передайте --mount /шлях/до/Kindle" >&2
  exit 1
fi

echo "==> Знайдено Kindle: ${KINDLE_MOUNT}"

# 1. Видаляємо будь-які незавершені OTA-оновлення в корені
for f in "${KINDLE_MOUNT}"/update*.bin "${KINDLE_MOUNT}"/update.bin.tmp.partial; do
  if [ -e "$f" ]; then
    echo "==> Видаляю OTA-файл: $f"
    rm -f "$f"
  fi
done

# 2. Встановлюємо WinterBreak2 v1.1.0 (HDNEXT — без Amazon-акаунту, із вбудованим FBInk + Scriptlets)
if [ "$SKIP_WB2" -eq 0 ]; then
  TMP_ZIP=$(mktemp /tmp/wb2.XXXXXX.zip)
  echo "==> Завантажую WinterBreak2 v1.1.0..."
  curl -fsSL "$WB2_URL" -o "$TMP_ZIP"
  unzip -oq "$TMP_ZIP" -d "$KINDLE_MOUNT"
  rm -f "$TMP_ZIP"
  echo "==> WinterBreak2 розпаковано в ${KINDLE_MOUNT}/winterbreak2/"
fi

# 3. Копіюємо клієнт kindledash
EXT_DST="${KINDLE_MOUNT}/extensions/kindledash"
mkdir -p "$EXT_DST"
cp "${REPO_ROOT}/kindle-client/extensions/kindledash/config.xml" "$EXT_DST/"
cp "${REPO_ROOT}/kindle-client/extensions/kindledash/menu.json" "$EXT_DST/"
cp "${REPO_ROOT}/kindle-client/extensions/kindledash/dash.sh" "$EXT_DST/"

# 4. Завантажуємо актуальний cacert.pem (на випадок HTTPS)
if [ ! -f "${EXT_DST}/cacert.pem" ]; then
  echo "==> Завантажую cacert.pem..."
  curl -fsSL "https://curl.se/ca/cacert.pem" -o "${EXT_DST}/cacert.pem"
fi

# 5. Копіюємо HDNEXT Scriptlets у documents/ (з'являться прямо в бібліотеці Kindle!)
DOCS_DST="${KINDLE_MOUNT}/documents"
mkdir -p "$DOCS_DST"
cp "${REPO_ROOT}/kindle-client/documents/Dashboard_Battery_RTC.sh" "$DOCS_DST/"
cp "${REPO_ROOT}/kindle-client/documents/Dashboard_USB_Desk.sh" "$DOCS_DST/"
# Прибираємо приховані macOS AppleDouble файли (._*), які інколи збивають індексатор Kindle
rm -f "${DOCS_DST}"/._* "${EXT_DST}"/._*

# 6. Створюємо або оновлюємо config.sh
CFG_FILE="${EXT_DST}/config.sh"
if [ -n "$DASH_BASE_URL" ] || [ -n "$DASH_KEY" ] || [ ! -f "$CFG_FILE" ]; then
  FINAL_URL="${DASH_BASE_URL:-http://192.168.1.100:3080}"
  FINAL_KEY="${DASH_KEY:-change-me-long-random-read-token}"
  cat > "$CFG_FILE" <<EOF
# Локальний конфіг клієнта Kindle Dashboard
DASH_BASE_URL="${FINAL_URL}"
DASH_KEY="${FINAL_KEY}"
WIDTH="${WIDTH}"
HEIGHT="${HEIGHT}"
EOF
  echo "==> Записано конфіг: ${CFG_FILE} (${WIDTH}x${HEIGHT}, ${FINAL_URL})"
else
  echo "==> Існуючий ${CFG_FILE} збережено без змін"
fi

echo ""
echo "ГОТОВО! Що робити далі на Kindle:"
if [ "$SKIP_WB2" -eq 0 ]; then
  echo "  1. Безпечно витягніть (Eject) Kindle з Mac."
  echo "  2. Вимкніть Airplane Mode і підключіть Kindle до домашнього Wi-Fi."
  echo "  3. Відкрийте Menu (три крапки) -> Experimental Browser -> https://penguins184.xyz/wb2"
  echo "  4. Натисніть Jailbreak і дочекайтеся завершення + перезавантаження."
  echo "     (НЕ встановлюйте старий Universal Hotfix — WinterBreak2 v1.1.0 вже все має!)"
  echo "  5. Після запуску сервера на Raspberry Pi оновіть URL/ключ через:"
  echo "     sh scripts/install-to-kindle.sh --skip-wb2 --server http://<IP-PI>:3080 --key <DASHBOARD_KEY>"
  echo "  6. У бібліотеці Kindle натисніть 'Kindle Dashboard (Auto)'!"
else
  echo "  1. Безпечно витягніть (Eject) Kindle з комп'ютера."
  echo "  2. У бібліотеці Kindle натисніть 'Kindle Dashboard (Auto)' (або 'Kindle Dashboard (USB 1 min)')."
fi
