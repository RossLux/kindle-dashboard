# Kindle E-Ink Dashboard v2 (Bun + TypeScript)

Автономний серверний рендерер та клієнт для перетворення Kindle на енергоефективний E-Ink дашборд (точний час, погода Open-Meteo, повітряні тривоги `alerts.in.ua` / `ubilling`, графік відключень Прикарпаттяобленерго / YASNO та квоти Claude / Codex) із часом роботи до 5–7 тижнів від батареї в режимі RTC Deep-Sleep.

## Структура проєкту

- `src/types.ts` — типи даних дашборду з явними станами помилок/невідомості (Anti-Silent-Failure).
- `src/collectors.ts` — збір даних із SWR-кешем, експоненційним backoff на `HTTP 429`, fallback `alerts.in.ua` → `ubilling`, підтримкою Прикарпаттяобленерго (`svitlo.oe.if.ua`) / YASNO / ручного графіка та детермінованим часом у `Europe/Kyiv`.
- `src/renderer.ts` — адаптивний SVG (`600×800` .. `1264×1680`) → `@resvg/resvg-js` → строгий 8-bit 1-channel Grayscale (`colorType=0`) non-interlaced PNG через `sharp`.
- `src/server.ts` — Bun HTTP-сервер із розділенням Read (`DASHBOARD_KEY`) і Write (`PUSH_API_KEY`) ключів, валідацією payload та ES3-сумісною сторінкою для Шляху А.
- `kindle-client/extensions/kindledash/` — розширення KUAL (`config.xml`, `menu.json`, `dash.sh`) із режимом глибокого RTC-сну (`start-rtc`) та настільним USB-режимом (`start-usb`).
- `scripts/push-from-mac.ts` + `deploy/com.ross.kindledash-push.plist` — локальний пушер квот для macOS (читає Claude/Codex токени з macOS Keychain або локальних файлів — токени не залишають вашу машину).
- `deploy/kindle-dash.service`, `deploy/caddy.conf` — шаблони systemd-сервісу та reverse proxy.
- `docs/kindle-jailbreak-setup.md` — покроковий чекліст підготовки Kindle (Шлях Б: OTA Storage Padding, Jailbreak, `renameotabin`, MRPI, KUAL, FBInk).

## Швидкий старт (сервер)

1. На Linux VPS переконайтеся, що встановлено кириличні шрифти (або покладіть TTF-файли `Inter` у `./fonts`):
   ```bash
   sudo apt-get install -y fonts-dejavu-core
   ```
2. Скопіюйте `.env.example` у `.env` і задайте окремі довгі ключі `DASHBOARD_KEY` (read-only для Kindle) та `PUSH_API_KEY` (write-only для `POST /api/*`).
3. Встановіть залежності, перевірте типи, тести і запустіть сервер:
   ```bash
   bun install
   bun run typecheck
   bun test
   bun run start
   ```
4. Перевірте локально:
   - `http://127.0.0.1:3080/health`
   - `http://127.0.0.1:3080/preview.svg?key=YOUR_DASHBOARD_KEY`
   - `http://127.0.0.1:3080/dashboard.png?key=YOUR_DASHBOARD_KEY&w=600&h=800&bat=85`

## Налаштування клієнта Kindle та macOS-пушера

- **Kindle (Шлях Б — Jailbreak + KUAL + FBInk):** див. повний покроковий чекліст у [`docs/kindle-jailbreak-setup.md`](docs/kindle-jailbreak-setup.md). Скопіюйте `kindle-client/extensions/kindledash` у `/Volumes/Kindle/extensions/kindledash/`, завантажте туди `cacert.pem` (`curl -L https://curl.se/ca/cacert.pem -o cacert.pem`) і задайте `DASH_BASE_URL`, `DASH_KEY`, `WIDTH`, `HEIGHT` у `config.sh` або на початку `dash.sh`.
- **macOS `launchd` пушер квот:** скопіюйте `deploy/com.ross.kindledash-push.plist` у `~/Library/LaunchAgents/`, впишіть `DASH_SERVER_URL` і `PUSH_API_KEY`, виставте `chmod 600` і завантажте через `launchctl load ~/Library/LaunchAgents/com.ross.kindledash-push.plist`.
