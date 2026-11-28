#!/bin/sh

# === НАЛАШТУВАННЯ ===
DASH_BASE_URL="https://your-server.example.com"
DASH_KEY="change-me-long-random-token"
WIDTH="600"
HEIGHT="800"

USB_REFRESH_SEC=60
RTC_REFRESH_SEC=300
FULL_FLASH_EVERY=12

EXT_DIR="/mnt/us/extensions/kindledash"
PID_FILE="/tmp/kindledash.pid"
TMP_PNG="/tmp/dash.png"
CA_CERT="${EXT_DIR}/cacert.pem"

FBINK_BIN=""
for p in /mnt/us/usbnet/bin/fbink /usr/bin/fbink /mnt/us/koreader/fbink; do
  if [ -x "$p" ]; then
    FBINK_BIN="$p"
    break
  fi
done

get_battery() {
  if command -v gasgauge-info >/dev/null 2>&1; then
    gasgauge-info -c 2>/dev/null | tr -dc '0-9'
    return
  fi
  for cap in /sys/class/power_supply/*bat*/capacity /sys/class/power_supply/battery/capacity; do
    if [ -r "$cap" ]; then
      tr -dc '0-9' < "$cap"
      return
    fi
  done
  if command -v lipc-get-prop >/dev/null 2>&1; then
    lipc-get-prop com.lab126.powerd battLevel 2>/dev/null | tr -dc '0-9'
  fi
}

get_charging() {
  if command -v lipc-get-prop >/dev/null 2>&1; then
    CHG=$(lipc-get-prop com.lab126.powerd isCharging 2>/dev/null | tr -dc '0-9')
    [ "$CHG" = "1" ] && echo "1" && return
  fi
  echo "0"
}

prepare_screen() {
  POWER_MODE="$1"
  lipc-set-prop com.lab126.powerd flIntensity 0 2>/dev/null

  if [ "$POWER_MODE" = "usb" ]; then
    lipc-set-prop com.lab126.powerd preventScreenSaver 1 2>/dev/null
  else
    lipc-set-prop com.lab126.powerd preventScreenSaver 0 2>/dev/null
  fi

  if command -v stop >/dev/null 2>&1; then
    stop framework 2>/dev/null
    stop lab126_gui 2>/dev/null
    [ "$POWER_MODE" = "rtc" ] && stop powerd 2>/dev/null
  elif command -v systemctl >/dev/null 2>&1; then
    systemctl stop framework 2>/dev/null
    [ "$POWER_MODE" = "rtc" ] && systemctl stop powerd 2>/dev/null
  fi
}

restore_kindle_ui() {
  lipc-set-prop com.lab126.powerd preventScreenSaver 0 2>/dev/null
  lipc-set-prop com.lab126.cmd wirelessEnable 1 2>/dev/null
  if command -v start >/dev/null 2>&1; then
    start powerd 2>/dev/null
    start lab126_gui 2>/dev/null
    start framework 2>/dev/null
  elif command -v systemctl >/dev/null 2>&1; then
    systemctl start powerd 2>/dev/null
    systemctl start framework 2>/dev/null
  fi
}

wait_for_wifi() {
  lipc-set-prop com.lab126.cmd wirelessEnable 1 2>/dev/null
  TRIES=0
  while [ "$TRIES" -lt 15 ]; do
    if ip route 2>/dev/null | grep -q "default"; then
      return 0
    fi
    sleep 1
    TRIES=$((TRIES + 1))
  done
  return 1
}

draw_png() {
  MODE="$1"
  if [ -n "$FBINK_BIN" ]; then
    if [ "$MODE" = "full" ]; then
      "$FBINK_BIN" -q -c -f -g "file=${TMP_PNG},w=${WIDTH},h=${HEIGHT}"
    else
      "$FBINK_BIN" -q -g "file=${TMP_PNG},w=${WIDTH},h=${HEIGHT}"
    fi
  else
    if [ "$MODE" = "full" ]; then
      eips -c
      eips -f -g "$TMP_PNG"
    else
      eips -g "$TMP_PNG"
    fi
  fi
}

suspend_rtc() {
  SLEEP_S="$1"
  sleep 3

  if command -v rtcwake >/dev/null 2>&1; then
    rtcwake -d rtc0 -m mem -s "$SLEEP_S" >/dev/null 2>&1 && return
    rtcwake -d rtc1 -m mem -s "$SLEEP_S" >/dev/null 2>&1 && return
  fi

  for WAKE in /sys/class/rtc/rtc0/wakealarm /sys/class/rtc/rtc1/wakealarm; do
    if [ -w "$WAKE" ]; then
      echo 0 > "$WAKE" 2>/dev/null
      echo "+${SLEEP_S}" > "$WAKE" 2>/dev/null
      echo mem > /sys/power/state 2>/dev/null
      return
    fi
  done

  sleep "$SLEEP_S"
}

run_loop() {
  POWER_MODE="$1"
  prepare_screen "$POWER_MODE"
  sleep 2
  STEP=0

  while true; do
    if wait_for_wifi; then
      BAT=$(get_battery)
      CHG=$(get_charging)
      URL="${DASH_BASE_URL}/dashboard.png?key=${DASH_KEY}&w=${WIDTH}&h=${HEIGHT}&bat=${BAT}&chg=${CHG}"

      CURL_OPTS="-sS --fail --max-time 15"
      [ -f "$CA_CERT" ] && CURL_OPTS="$CURL_OPTS --cacert $CA_CERT"

      if curl $CURL_OPTS "$URL" -o "${TMP_PNG}.new"; then
        mv "${TMP_PNG}.new" "$TMP_PNG"
        if [ $((STEP % FULL_FLASH_EVERY)) -eq 0 ]; then
          draw_png "full"
        else
          draw_png "partial"
        fi
        STEP=$((STEP + 1))
      fi
    fi

    if [ "$POWER_MODE" = "rtc" ]; then
      suspend_rtc "$RTC_REFRESH_SEC"
    else
      sleep "$USB_REFRESH_SEC"
    fi
  done
}

stop_existing() {
  if [ -f "$PID_FILE" ]; then
    kill "$(cat "$PID_FILE")" 2>/dev/null
    rm -f "$PID_FILE"
  fi
}

case "$1" in
  start-rtc)
    stop_existing
    nohup "$0" daemon-rtc >/dev/null 2>&1 &
    echo $! > "$PID_FILE"
    ;;
  start-usb|start)
    stop_existing
    nohup "$0" daemon-usb >/dev/null 2>&1 &
    echo $! > "$PID_FILE"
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
    ;;
  *)
    echo "Usage: $0 {start-rtc|start-usb|stop}"
    exit 1
    ;;
esac
