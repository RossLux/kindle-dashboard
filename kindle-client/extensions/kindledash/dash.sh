#!/bin/sh

# === БАЗОВІ НАЛАШТУВАННЯ (можна перевизначити в extensions/kindledash/config.sh) ===
DASH_BASE_URL="https://your-server.example.com"
DASH_KEY="change-me-long-random-token"
WIDTH="600"
HEIGHT="800"

USB_REFRESH_SEC=60
RTC_REFRESH_SEC=300
# Повна інверсія E-Ink (очищення ghosting) приблизно раз на 15 хв в обох режимах
RTC_FULL_FLASH_EVERY=3
USB_FULL_FLASH_EVERY=15

EXT_DIR="/mnt/us/extensions/kindledash"
PID_FILE="/tmp/kindledash.pid"
LOG_FILE="/tmp/kindledash.log"
TMP_PNG="/tmp/dash.png"
CA_CERT="${EXT_DIR}/cacert.pem"

# Опційний локальний конфіг (зручно, щоб оновлення dash.sh не перезаписували ключ/URL)
[ -f "${EXT_DIR}/config.sh" ] && . "${EXT_DIR}/config.sh"

# Прибираємо хвостовий слеш, щоб не отримувати //dashboard.png (404)
DASH_BASE_URL="${DASH_BASE_URL%/}"

log_msg() {
  # Обмежуємо розмір логу в RAM (/tmp), щоб не переповнити tmpfs
  if [ -f "$LOG_FILE" ] && [ "$(wc -c < "$LOG_FILE" 2>/dev/null || echo 0)" -gt 65536 ]; then
    tail -n 100 "$LOG_FILE" > "${LOG_FILE}.tmp" 2>/dev/null && mv "${LOG_FILE}.tmp" "$LOG_FILE"
  fi
  printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null || echo '-')" "$*" >> "$LOG_FILE" 2>/dev/null
}

FBINK_BIN=""
for p in "$(command -v fbink 2>/dev/null)" /mnt/us/libkh/bin/fbink /var/local/kmc/bin/fbink /var/local/kmc/kindlepw2/bin/fbink /mnt/us/usbnet/bin/fbink /usr/local/bin/fbink /usr/bin/fbink /mnt/us/bin/fbink /mnt/us/linkss/bin/fbink /mnt/us/koreader/fbink; do
  if [ -n "$p" ] && [ -x "$p" ]; then
    FBINK_BIN="$p"
    break
  fi
done

CURL_BIN=""
for p in /mnt/us/usbnet/bin/curl /mnt/us/koreader/curl /usr/local/bin/curl "$(command -v curl 2>/dev/null)" /usr/bin/curl; do
  if [ -n "$p" ] && [ -x "$p" ]; then
    CURL_BIN="$p"
    break
  fi
done

get_battery() {
  if command -v gasgauge-info >/dev/null 2>&1; then
    VAL=$(gasgauge-info -c 2>/dev/null | tr -dc '0-9')
    [ -n "$VAL" ] && echo "$VAL" && return
  fi
  for cap in /sys/class/power_supply/*bat*/capacity /sys/class/power_supply/battery/capacity /sys/class/power_supply/max77696-battery/capacity; do
    if [ -r "$cap" ]; then
      VAL=$(tr -dc '0-9' < "$cap" 2>/dev/null)
      [ -n "$VAL" ] && echo "$VAL" && return
    fi
  done
  if [ "$CURRENT_POWER_MODE" != "rtc" ] && command -v lipc-get-prop >/dev/null 2>&1; then
    lipc-get-prop com.lab126.powerd battLevel 2>/dev/null | tr -dc '0-9'
  fi
}

get_charging() {
  # Спершу sysfs (працює навіть коли powerd зупинений у RTC-режимі)
  for st in /sys/class/power_supply/*bat*/status /sys/class/power_supply/battery/status /sys/class/power_supply/max77696-battery/status; do
    if [ -r "$st" ]; then
      case "$(cat "$st" 2>/dev/null)" in
        Charging|Full)
          echo "1"
          return
          ;;
        Discharging|"Not charging")
          echo "0"
          return
          ;;
      esac
    fi
  done
  for onl in /sys/class/power_supply/*usb*/online /sys/class/power_supply/*charger*/online /sys/class/power_supply/*ac*/online; do
    if [ -r "$onl" ] && [ "$(cat "$onl" 2>/dev/null | tr -dc '0-9')" = "1" ]; then
      echo "1"
      return
    fi
  done
  if [ "$CURRENT_POWER_MODE" != "rtc" ] && command -v lipc-get-prop >/dev/null 2>&1; then
    CHG=$(lipc-get-prop com.lab126.powerd isCharging 2>/dev/null | tr -dc '0-9')
    [ "$CHG" = "1" ] && echo "1" && return
  fi
  echo "0"
}

stop_service() {
  SVC="$1"
  if command -v stop >/dev/null 2>&1; then
    stop "$SVC" >/dev/null 2>&1
  elif command -v systemctl >/dev/null 2>&1; then
    systemctl stop "$SVC" >/dev/null 2>&1
  elif [ -x "/etc/init.d/${SVC}" ]; then
    "/etc/init.d/${SVC}" stop >/dev/null 2>&1
  fi
}

start_service() {
  SVC="$1"
  if command -v start >/dev/null 2>&1; then
    start "$SVC" >/dev/null 2>&1
  elif command -v systemctl >/dev/null 2>&1; then
    systemctl start "$SVC" >/dev/null 2>&1
  elif [ -x "/etc/init.d/${SVC}" ]; then
    "/etc/init.d/${SVC}" start >/dev/null 2>&1
  fi
}

prepare_screen() {
  POWER_MODE="$1"
  command -v lipc-set-prop >/dev/null 2>&1 && lipc-set-prop com.lab126.powerd flIntensity 0 >/dev/null 2>&1

  if [ "$POWER_MODE" = "usb" ]; then
    command -v lipc-set-prop >/dev/null 2>&1 && lipc-set-prop com.lab126.powerd preventScreenSaver 1 >/dev/null 2>&1
  else
    command -v lipc-set-prop >/dev/null 2>&1 && lipc-set-prop com.lab126.powerd preventScreenSaver 0 >/dev/null 2>&1
  fi

  stop_service framework
  stop_service lab126_gui
  if [ "$POWER_MODE" = "rtc" ]; then
    stop_service powerd
  fi
}

restore_kindle_ui() {
  # Спершу піднімаємо powerd, і лише потім керуємо його LIPC-властивостями
  start_service powerd
  sleep 1
  if command -v lipc-set-prop >/dev/null 2>&1; then
    lipc-set-prop com.lab126.powerd preventScreenSaver 0 >/dev/null 2>&1
    lipc-set-prop com.lab126.cmd wirelessEnable 1 >/dev/null 2>&1
  fi
  start_service lab126_gui
  start_service framework
}

has_default_route() {
  if command -v ip >/dev/null 2>&1; then
    ip route 2>/dev/null | grep -q "default" && return 0
  fi
  if command -v route >/dev/null 2>&1; then
    route -n 2>/dev/null | grep -q '^0\.0\.0\.0' && return 0
  fi
  return 1
}

wait_for_wifi() {
  command -v lipc-set-prop >/dev/null 2>&1 && lipc-set-prop com.lab126.cmd wirelessEnable 1 >/dev/null 2>&1
  TRIES=0
  while [ "$TRIES" -lt 25 ]; do
    if has_default_route; then
      return 0
    fi
    sleep 1
    TRIES=$((TRIES + 1))
  done
  return 1
}

disable_wifi() {
  command -v lipc-set-prop >/dev/null 2>&1 && lipc-set-prop com.lab126.cmd wirelessEnable 0 >/dev/null 2>&1
}

draw_png() {
  MODE="$1"
  if [ -n "$FBINK_BIN" ]; then
    if [ "$MODE" = "full" ]; then
      "$FBINK_BIN" -q -c -f -g "file=${TMP_PNG},halign=center,valign=center"
    else
      "$FBINK_BIN" -q -g "file=${TMP_PNG},halign=center,valign=center"
    fi
  elif command -v eips >/dev/null 2>&1; then
    if [ "$MODE" = "full" ]; then
      eips -c
      eips -f -g "$TMP_PNG"
    else
      eips -g "$TMP_PNG"
    fi
  else
    log_msg "ERROR: neither fbink nor eips found"
  fi
}

pick_rtc_devices() {
  # На багатьох i.MX6/i.MX7 Kindle PMIC-таймер пробудження — це rtc1, а не rtc0.
  # Спершу повертаємо пристрої з wakeup=enabled, потім решту.
  ENABLED=""
  OTHER=""
  for dev in rtc1 rtc0; do
    [ -d "/sys/class/rtc/${dev}" ] || continue
    if [ "$(cat "/sys/class/rtc/${dev}/device/power/wakeup" 2>/dev/null)" = "enabled" ]; then
      ENABLED="${ENABLED} ${dev}"
    else
      OTHER="${OTHER} ${dev}"
    fi
  done
  echo "${ENABLED} ${OTHER}"
}

arm_wakealarm() {
  WAKE_FILE="$1"
  SLEEP_S="$2"
  [ -w "$WAKE_FILE" ] || return 1

  echo 0 > "$WAKE_FILE" 2>/dev/null
  NOW_EPOCH=$(date +%s 2>/dev/null)
  if [ -n "$NOW_EPOCH" ] && [ "$NOW_EPOCH" -gt 1000000000 ] 2>/dev/null; then
    TARGET=$((NOW_EPOCH + SLEEP_S))
    echo "$TARGET" > "$WAKE_FILE" 2>/dev/null
  else
    echo "+${SLEEP_S}" > "$WAKE_FILE" 2>/dev/null
  fi

  # КРИТИЧНО: перевіряємо, що будильник реально записався, перед переходом у suspend
  ARMED=$(cat "$WAKE_FILE" 2>/dev/null | tr -dc '0-9')
  [ -n "$ARMED" ] && [ "$ARMED" -gt 0 ] 2>/dev/null
}

calc_aligned_sleep() {
  PERIOD="$1"
  OFFSET="${2:-1}"
  if ! [ "$PERIOD" -gt 0 ] 2>/dev/null; then
    echo 60
    return
  fi
  NOW_EPOCH=$(date +%s 2>/dev/null)
  if [ -n "$NOW_EPOCH" ] && [ "$NOW_EPOCH" -gt 1000000000 ] 2>/dev/null; then
    REM=$((PERIOD - (NOW_EPOCH % PERIOD)))
    WAIT=$((REM + OFFSET))
    [ "$WAIT" -lt 2 ] && WAIT=$((WAIT + PERIOD))
    echo "$WAIT"
  else
    echo "$PERIOD"
  fi
}

suspend_rtc() {
  PERIOD_S="$1"
  PRE_WAIT=$(calc_aligned_sleep "$PERIOD_S" 0)

  # Якщо до межі хвилини/інтервалу залишилось < 18 сек, не вимикаємо Wi-Fi і не ставимо занадто короткий RTC-будильник
  if [ "$PRE_WAIT" -lt 18 ] 2>/dev/null; then
    sleep $((PRE_WAIT + 1))
    return
  fi

  # 3 секунди на фізичне завершення руху E-Ink капсул
  sleep 3
  # Вимикаємо Wi-Fi перед сном (прибирає фоновий жор і застарілий ip route після пробудження)
  disable_wifi
  sleep 1

  SLEEP_S=$(calc_aligned_sleep "$PERIOD_S" 0)
  [ "$SLEEP_S" -lt 10 ] 2>/dev/null && SLEEP_S="$PERIOD_S"

  BEFORE=$(date +%s 2>/dev/null || echo 0)
  SUSPENDED=0

  if command -v rtcwake >/dev/null 2>&1; then
    for dev in $(pick_rtc_devices); do
      if rtcwake -d "$dev" -m mem -s "$SLEEP_S" >/dev/null 2>&1; then
        SUSPENDED=1
        break
      fi
    done
  fi

  if [ "$SUSPENDED" -eq 0 ]; then
    for dev in $(pick_rtc_devices); do
      WAKE="/sys/class/rtc/${dev}/wakealarm"
      if arm_wakealarm "$WAKE" "$SLEEP_S"; then
        if echo mem > /sys/power/state 2>/dev/null; then
          SUSPENDED=1
          break
        fi
      fi
    done
  fi

  AFTER=$(date +%s 2>/dev/null || echo 0)
  ELAPSED=$((AFTER - BEFORE))

  # Захист від hot-loop при EBUSY (напр. підключений USB або відхилений suspend)
  if [ "$SUSPENDED" -eq 0 ] || [ "$ELAPSED" -lt 2 ]; then
    log_msg "WARN: RTC suspend did not sleep (suspended=${SUSPENDED}, elapsed=${ELAPSED}s), falling back to sleep ${SLEEP_S}s"
    sleep "$SLEEP_S"
  fi
}

fetch_dashboard_png() {
  URL="$1"
  OUT="$2"
  if [ -z "$CURL_BIN" ]; then
    log_msg "ERROR: curl binary not found"
    return 1
  fi

  if [ -f "$CA_CERT" ]; then
    "$CURL_BIN" -sS --fail --max-time 20 \
      --cacert "$CA_CERT" \
      -H "Authorization: Bearer ${DASH_KEY}" \
      "$URL" -o "$OUT"
  else
    "$CURL_BIN" -sS --fail --max-time 20 \
      -H "Authorization: Bearer ${DASH_KEY}" \
      "$URL" -o "$OUT"
  fi
}

run_loop() {
  CURRENT_POWER_MODE="$1"
  trap '' HUP
  echo $$ > "$PID_FILE"
  log_msg "Starting kindledash daemon (mode=${CURRENT_POWER_MODE}, pid=$$, fbink=${FBINK_BIN:-none}, curl=${CURL_BIN:-none})"

  prepare_screen "$CURRENT_POWER_MODE"
  sleep 2
  STEP=0

  if [ "$CURRENT_POWER_MODE" = "rtc" ]; then
    FLASH_EVERY="$RTC_FULL_FLASH_EVERY"
  else
    FLASH_EVERY="$USB_FULL_FLASH_EVERY"
  fi

  while true; do
    if wait_for_wifi; then
      BAT=$(get_battery)
      CHG=$(get_charging)
      URL="${DASH_BASE_URL}/dashboard.png?w=${WIDTH}&h=${HEIGHT}&bat=${BAT}&chg=${CHG}"

      if fetch_dashboard_png "$URL" "${TMP_PNG}.new"; then
        mv "${TMP_PNG}.new" "$TMP_PNG"
        if [ $((STEP % FLASH_EVERY)) -eq 0 ]; then
          draw_png "full"
        else
          draw_png "partial"
        fi
        STEP=$((STEP + 1))
      else
        rm -f "${TMP_PNG}.new"
        log_msg "WARN: failed to fetch dashboard PNG"
      fi
    else
      log_msg "WARN: Wi-Fi did not connect within timeout"
    fi

    if [ "$CURRENT_POWER_MODE" = "rtc" ]; then
      suspend_rtc "$RTC_REFRESH_SEC"
    else
      NEXT_SLEEP=$(calc_aligned_sleep "$USB_REFRESH_SEC" 1)
      sleep "$NEXT_SLEEP"
    fi
  done
}

stop_existing() {
  if [ -f "$PID_FILE" ]; then
    OLD_PID=$(cat "$PID_FILE" 2>/dev/null | tr -dc '0-9')
    if [ -n "$OLD_PID" ]; then
      kill "$OLD_PID" 2>/dev/null
      sleep 1
      kill -9 "$OLD_PID" 2>/dev/null
    fi
    rm -f "$PID_FILE"
  fi
}

case "$1" in
  start-rtc)
    stop_existing
    (/bin/sh "$0" daemon-rtc </dev/null >>"$LOG_FILE" 2>&1 &)
    ;;
  start-usb|start)
    stop_existing
    (/bin/sh "$0" daemon-usb </dev/null >>"$LOG_FILE" 2>&1 &)
    ;;
  daemon-rtc)
    run_loop "rtc"
    ;;
  daemon-usb)
    run_loop "usb"
    ;;
  stop)
    stop_existing
    restore_kindle_ui
    log_msg "Stopped kindledash and restored Kindle UI"
    ;;
  *)
    echo "Usage: sh $0 {start-rtc|start-usb|stop}"
    exit 1
    ;;
esac
