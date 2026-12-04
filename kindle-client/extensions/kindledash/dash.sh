#!/bin/sh

# === БАЗОВІ НАЛАШТУВАННЯ (можна перевизначити в extensions/kindledash/config.sh) ===
DASH_BASE_URL="https://your-server.example.com"
DASH_KEY="change-me-long-random-token"
WIDTH="600"
HEIGHT="800"

USB_REFRESH_SEC=60
RTC_REFRESH_SEC=300
BAT_FALLBACK_REFRESH_SEC=300
# Повна інверсія E-Ink (очищення ghosting) не частіше ніж раз на 15 хв (900 сек)
FULL_FLASH_INTERVAL_SEC=900
RTC_FULL_FLASH_EVERY=3
USB_FULL_FLASH_EVERY=15

EXT_DIR="/mnt/us/extensions/kindledash"
PID_FILE="/tmp/kindledash.pid"
LOG_FILE="/tmp/kindledash.log"
PERSIST_LOG="${EXT_DIR}/dash.log"
TMP_PNG="/tmp/dash.png"
CA_CERT="${EXT_DIR}/cacert.pem"

# Опційний локальний конфіг (зручно, щоб оновлення dash.sh не перезаписували ключ/URL)
[ -f "${EXT_DIR}/config.sh" ] && . "${EXT_DIR}/config.sh"

# Прибираємо хвостовий слеш, щоб не отримувати //dashboard.png (404)
DASH_BASE_URL="${DASH_BASE_URL%/}"

append_bounded_log() {
  TARGET_LOG="$1"
  MAX_BYTES="$2"
  KEEP_LINES="$3"
  shift 3
  if [ -f "$TARGET_LOG" ] && [ "$(wc -c < "$TARGET_LOG" 2>/dev/null || echo 0)" -gt "$MAX_BYTES" ]; then
    tail -n "$KEEP_LINES" "$TARGET_LOG" > "${TARGET_LOG}.tmp" 2>/dev/null && mv "${TARGET_LOG}.tmp" "$TARGET_LOG"
  fi
  printf '%s %s\n' "$(date '+%Y-%m-%d %H:%M:%S' 2>/dev/null || echo '-')" "$*" >> "$TARGET_LOG" 2>/dev/null
}

log_msg() {
  # Детальний лог у RAM (/tmp) + важливі події у флеш-лог (макс 16 КБ, без зносу флешу)
  append_bounded_log "$LOG_FILE" 65536 100 "$*"
  case "$*" in
    Starting*|Stopped*|ERROR:*|WARN:*|INFO:*)
      append_bounded_log "$PERSIST_LOG" 16384 60 "$*"
      ;;
  esac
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
  if [ "$CURRENT_POWER_MODE" = "usb" ] && command -v lipc-get-prop >/dev/null 2>&1; then
    lipc-get-prop com.lab126.powerd battLevel 2>/dev/null | tr -dc '0-9'
  fi
}

get_charging() {
  # Спершу sysfs (працює навіть коли powerd зупинений у RTC/auto-режимі)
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
  if [ "$CURRENT_POWER_MODE" = "usb" ] && command -v lipc-get-prop >/dev/null 2>&1; then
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

keep_awake_usb() {
  if command -v lipc-set-prop >/dev/null 2>&1; then
    lipc-set-prop com.lab126.powerd preventScreenSaver 1 >/dev/null 2>&1
    lipc-set-prop com.lab126.powerd flIntensity 0 >/dev/null 2>&1
  fi
}

prepare_screen() {
  POWER_MODE="$1"
  command -v lipc-set-prop >/dev/null 2>&1 && lipc-set-prop com.lab126.powerd flIntensity 0 >/dev/null 2>&1

  if [ "$POWER_MODE" = "usb" ]; then
    keep_awake_usb
  else
    command -v lipc-set-prop >/dev/null 2>&1 && lipc-set-prop com.lab126.powerd preventScreenSaver 0 >/dev/null 2>&1
  fi

  stop_service framework
  stop_service lab126_gui
  if [ "$POWER_MODE" = "rtc" ] || [ "$POWER_MODE" = "auto" ]; then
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

is_wifi_ready() {
  has_default_route || return 1
  if command -v lipc-get-prop >/dev/null 2>&1; then
    STATE=$(lipc-get-prop com.lab126.wifid cmState 2>/dev/null)
    if [ -n "$STATE" ]; then
      echo "$STATE" | grep -q "CONNECTED" || return 1
    fi
  fi
  return 0
}

wait_for_wifi() {
  command -v lipc-set-prop >/dev/null 2>&1 && lipc-set-prop com.lab126.cmd wirelessEnable 1 >/dev/null 2>&1
  TRIES=0
  while [ "$TRIES" -lt 25 ]; do
    if is_wifi_ready; then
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

reset_wifi() {
  log_msg "WARN: cycling Wi-Fi to recover from stale network/DHCP state"
  disable_wifi
  sleep 4
  command -v lipc-set-prop >/dev/null 2>&1 && lipc-set-prop com.lab126.cmd wirelessEnable 1 >/dev/null 2>&1
  sleep 2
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
  DEV="$1"
  SLEEP_S="$2"
  WAKE_FILE="/sys/class/rtc/${DEV}/wakealarm"
  EPOCH_FILE="/sys/class/rtc/${DEV}/since_epoch"
  [ -w "$WAKE_FILE" ] || return 1

  echo 0 > "$WAKE_FILE" 2>/dev/null
  # Читаємо час саме з апаратного RTC (since_epoch), щоб розсинхрон з date +%s не завів будильник у минуле!
  RTC_NOW=$(cat "$EPOCH_FILE" 2>/dev/null | tr -dc '0-9')
  if [ -z "$RTC_NOW" ] || ! [ "$RTC_NOW" -gt 1000000000 ] 2>/dev/null; then
    RTC_NOW=$(date +%s 2>/dev/null | tr -dc '0-9')
  fi

  if [ -n "$RTC_NOW" ] && [ "$RTC_NOW" -gt 1000000000 ] 2>/dev/null; then
    TARGET=$((RTC_NOW + SLEEP_S))
    echo "$TARGET" > "$WAKE_FILE" 2>/dev/null
    ARMED=$(cat "$WAKE_FILE" 2>/dev/null | tr -dc '0-9')
    [ -n "$ARMED" ] && [ "$ARMED" -gt "$RTC_NOW" ] 2>/dev/null
    return $?
  fi

  echo "+${SLEEP_S}" > "$WAKE_FILE" 2>/dev/null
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
      if arm_wakealarm "$dev" "$SLEEP_S"; then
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
  HDR="$3"
  if [ -z "$CURL_BIN" ]; then
    log_msg "ERROR: curl binary not found"
    return 1
  fi

  rm -f "$HDR"
  if [ -f "$CA_CERT" ]; then
    "$CURL_BIN" -sS --fail --connect-timeout 8 --max-time 20 \
      --cacert "$CA_CERT" \
      -D "$HDR" \
      -H "Authorization: Bearer ${DASH_KEY}" \
      "$URL" -o "$OUT"
  else
    "$CURL_BIN" -sS --fail --connect-timeout 8 --max-time 20 \
      -D "$HDR" \
      -H "Authorization: Bearer ${DASH_KEY}" \
      "$URL" -o "$OUT"
  fi
}

parse_refresh_header() {
  HDR_FILE="$1"
  [ -f "$HDR_FILE" ] || return 1
  VAL=$(grep -i '^x-refresh-sec:' "$HDR_FILE" 2>/dev/null | tail -n 1 | tr -dc '0-9')
  if [ -n "$VAL" ] && [ "$VAL" -ge 30 ] && [ "$VAL" -le 14400 ] 2>/dev/null; then
    echo "$VAL"
    return 0
  fi
  return 1
}

fallback_refresh_sec() {
  CHG_VAL="$1"
  BAT_VAL="$2"
  if [ "$CHG_VAL" = "1" ]; then
    echo "$USB_REFRESH_SEC"
    return
  fi
  if [ -n "$BAT_VAL" ] && [ "$BAT_VAL" -le 15 ] 2>/dev/null; then
    echo 900
    return
  fi
  echo "$BAT_FALLBACK_REFRESH_SEC"
}

run_loop() {
  CURRENT_POWER_MODE="$1"
  trap '' HUP
  echo $$ > "$PID_FILE"
  log_msg "Starting kindledash daemon (mode=${CURRENT_POWER_MODE}, pid=$$, url=${DASH_BASE_URL}, fbink=${FBINK_BIN:-none}, curl=${CURL_BIN:-none})"

  prepare_screen "$CURRENT_POWER_MODE"
  sleep 2
  STEP=0
  CONSECUTIVE_FAILS=0
  LAST_FULL_FLASH=0
  LAST_HEARTBEAT=0
  LAST_LOGGED_MODE=""

  while true; do
    if [ "$CURRENT_POWER_MODE" = "usb" ]; then
      keep_awake_usb
    fi

    BAT=$(get_battery)
    CHG=$(get_charging)
    NEXT_SEC=""

    if wait_for_wifi; then
      if [ "$CURRENT_POWER_MODE" = "auto" ]; then
        URL="${DASH_BASE_URL}/dashboard.png?w=${WIDTH}&h=${HEIGHT}&bat=${BAT}&chg=${CHG}&auto=1"
      elif [ "$CURRENT_POWER_MODE" = "rtc" ]; then
        URL="${DASH_BASE_URL}/dashboard.png?w=${WIDTH}&h=${HEIGHT}&bat=${BAT}&chg=${CHG}&int=${RTC_REFRESH_SEC}"
      else
        URL="${DASH_BASE_URL}/dashboard.png?w=${WIDTH}&h=${HEIGHT}&bat=${BAT}&chg=${CHG}&int=${USB_REFRESH_SEC}"
      fi

      if fetch_dashboard_png "$URL" "${TMP_PNG}.new" "${TMP_PNG}.hdr"; then
        mv "${TMP_PNG}.new" "$TMP_PNG"
        NOW_S=$(date +%s 2>/dev/null || echo 0)

        # Повна інверсія E-Ink за часом (>= 15 хв), а не за кроками — усуває зайві флеші при 1-хв оновленні
        if [ "$STEP" -eq 0 ] || [ "$NOW_S" -eq 0 ] || [ $((NOW_S - LAST_FULL_FLASH)) -ge "$FULL_FLASH_INTERVAL_SEC" ]; then
          draw_png "full"
          LAST_FULL_FLASH="$NOW_S"
        else
          draw_png "partial"
        fi

        if [ "$CURRENT_POWER_MODE" = "auto" ]; then
          NEXT_SEC=$(parse_refresh_header "${TMP_PNG}.hdr" 2>/dev/null || true)
        fi
        rm -f "${TMP_PNG}.hdr"

        if [ "$CONSECUTIVE_FAILS" -gt 0 ]; then
          log_msg "INFO: recovered after ${CONSECUTIVE_FAILS} failures (bat=${BAT}%, chg=${CHG}, next=${NEXT_SEC:-fallback}s)"
          LAST_HEARTBEAT="$NOW_S"
        elif [ "$STEP" -eq 0 ] || [ $((NOW_S - LAST_HEARTBEAT)) -ge 3600 ]; then
          log_msg "INFO: alive step=${STEP} bat=${BAT}% chg=${CHG} next=${NEXT_SEC:-fallback}s"
          LAST_HEARTBEAT="$NOW_S"
        fi
        CONSECUTIVE_FAILS=0
        STEP=$((STEP + 1))
      else
        rm -f "${TMP_PNG}.new" "${TMP_PNG}.hdr"
        CONSECUTIVE_FAILS=$((CONSECUTIVE_FAILS + 1))
        log_msg "WARN: failed to fetch dashboard PNG (fails=${CONSECUTIVE_FAILS}, bat=${BAT}%, chg=${CHG})"
        if [ $((CONSECUTIVE_FAILS % 3)) -eq 0 ]; then
          reset_wifi
        fi
      fi
    else
      CONSECUTIVE_FAILS=$((CONSECUTIVE_FAILS + 1))
      log_msg "WARN: Wi-Fi did not connect within timeout (fails=${CONSECUTIVE_FAILS}, bat=${BAT}%, chg=${CHG})"
      if [ $((CONSECUTIVE_FAILS % 2)) -eq 0 ]; then
        reset_wifi
      fi
    fi

    if [ "$CURRENT_POWER_MODE" = "auto" ]; then
      CHG_AFTER=$(get_charging)
      [ -z "$NEXT_SEC" ] && NEXT_SEC=$(fallback_refresh_sec "$CHG_AFTER" "$BAT")
      CUR_MODE_TAG="chg=${CHG_AFTER}:sec=${NEXT_SEC}"
      if [ "$CUR_MODE_TAG" != "$LAST_LOGGED_MODE" ]; then
        log_msg "INFO: power mode ${CUR_MODE_TAG} bat=${BAT}%"
        LAST_LOGGED_MODE="$CUR_MODE_TAG"
      fi

      if [ "$CHG_AFTER" = "1" ]; then
        NEXT_SLEEP=$(calc_aligned_sleep "$NEXT_SEC" 1)
        sleep "$NEXT_SLEEP"
      else
        suspend_rtc "$NEXT_SEC"
      fi
    elif [ "$CURRENT_POWER_MODE" = "rtc" ]; then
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
  start-auto|start-rtc)
    stop_existing
    (/bin/sh "$0" daemon-auto </dev/null >>"$LOG_FILE" 2>&1 &)
    ;;
  start-rtc-fixed)
    stop_existing
    (/bin/sh "$0" daemon-rtc </dev/null >>"$LOG_FILE" 2>&1 &)
    ;;
  start-usb|start)
    stop_existing
    (/bin/sh "$0" daemon-usb </dev/null >>"$LOG_FILE" 2>&1 &)
    ;;
  daemon-auto)
    run_loop "auto"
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
    echo "Usage: sh $0 {start-auto|start-rtc|start-usb|stop}"
    exit 1
    ;;
esac
