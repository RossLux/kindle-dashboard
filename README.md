# Kindle E-Ink Dashboard

> Autonomous, zero-API-key E-Ink home/desk dashboard for jailbroken Kindle devices powered by a lightweight Bun + TypeScript server (Raspberry Pi, VPS, or Mac).

Автономний серверний рендерер та клієнт для перетворення старого Kindle (Voyage, Paperwhite, Oasis, Scribe тощо) на енергоефективний E-Ink дашборд для України. Працює **повністю автономно без платних API-ключів, OAuth-токенів і ручного обслуговування**.

## Що показує дашборд

1. **Темний хедер:** великий годинник (`Europe/Kyiv`), дата українською, заряд і статус зарядки Kindle, поточна температура та «відчувається як» (Open-Meteo), а також компактна плашка інтервалу оновлення під годинником при роботі від батареї.
2. **Повітряна тривога:**
   - основна плашка для вашого регіону (за замовчуванням `м. Київ`, підтримуються всі області України через публічний `ubilling.net.ua` та опційно `alerts.in.ua` з автоматичним fallback);
   - опційна **компактна друга плашка праворуч** — зручно стежити за рідним містом або областю поруч із поточною локацією (`ALERT_SECONDARY_REGION_NAME`).
3. **Графік відключень світла (Сьогодні + Завтра):**
   - підтримка **YASNO** (Київ / Дніпро), **Прикарпаттяобленерго** (`svitlo.oe.if.ua`) та ручного `POST /api/push-outages`;
   - 24-годинна шкала на сьогодні з маркером поточного часу, часом наступного ввімкнення/вимкнення та підсумком годин зі світлом;
   - вирівняна друга шкала на **завтра** (підтягується автоматично щойно оператор публікує графік).
4. **Прогноз погоди на 3 дні:** монохромні векторні іконки, ймовірність опадів (`%`), макс/мін температура, **схід і захід сонця** та швидкість **вітру** (`м/с`) — усе з Open-Meteo без ключів.
5. **Якість повітря та атмосфера:** європейський індекс **EAQI** зі шкалою, **PM2.5**, **PM10**, **вологість (%)** та **тиск (мм рт.ст.)** (Open-Meteo Air Quality).
6. **Опційний режим AI-квот (`DASHBOARD_BOTTOM_MODE=quotas`):** за бажання нижні дві картки можна перемкнути на моніторинг лімітів Claude / Gemini / Codex.

## Ключові інженерні особливості

- **Ідеальний рендер під E-Ink:** SVG → `@resvg/resvg-js` → строгий 8-bit 1-channel Grayscale (`colorType=0`) non-interlaced PNG через `sharp` із точною пропорцією під будь-який екран Kindle (`600×800`, `758×1024`, `1072×1448`, `1264×1680`).
- **Anti-Silent-Failure:** жоден збій API ніколи не маскується під «тривоги немає» чи «без відключень» — показується чесний стан помилки або кеш із часом; вбудований SWR-кеш та експоненційний backoff на `HTTP 429`.
- **Розумний авто-режим живлення на Kindle (`dash.sh`):**
  - **На зарядці (`chg=1`):** оновлює екран **щохвилини (`60 с`)**, вирівняно до початку кожної хвилини (`:01–:02`), без плашки під годинником.
  - **На батареї (`chg=0`):** автоматично переходить у глибокий **RTC-сон** із вимкненням Wi-Fi — **5 хв** вдень, **15 хв** при заряді `≤ 15%` та **30 хв** вночі (`00:00–07:00` за Києвом), показуючи компактну плашку `оновлення кожні X хв` під годинником.
  - Автоматичний перезапуск Wi-Fi при залипанні DHCP/роутера, апаратний RTC (`since_epoch`), повна інверсія E-Ink раз на 15 хв проти ghosting та компактний постійний лог `extensions/kindledash/dash.log`.
- **Безпека:** розділені ключі `DASHBOARD_KEY` (read-only для Kindle) і `PUSH_API_KEY` (write-only через `Authorization: Bearer`), fail-closed захист write-ендпоінтів і порівняння ключів через `timingSafeEqual`.

---

## Структура проєкту

```text
src/
  types.ts            # Типи даних з явними станами збоїв (Anti-Silent-Failure)
  collectors.ts       # Open-Meteo (погода + AQI), ubilling/alerts.in.ua, YASNO/OE IF, SWR-кеш
  renderer.ts         # SVG -> 8-bit 1-channel Grayscale PNG (resvg + sharp)
  server.ts           # Bun HTTP-сервер, X-Refresh-Sec, auth, ES3 browser view
  dashboard.test.ts   # Автотести (26 тестів)
kindle-client/
  documents/          # WinterBreak2 / SH_Integration скриптлети для бібліотеки Kindle
  extensions/kindledash/
    dash.sh           # Автономний клієнт Kindle (smart auto / RTC / USB)
    config.sh.example # Шаблон конфігу клієнта
    config.xml, menu.json # Сумісність із KUAL
scripts/
  install-to-kindle.sh    # Інсталятор клієнта на USB-диск Kindle
  push-outages-example.sh # Приклад ручного пушу графіка відключень
  push-from-mac.ts        # Опційно: macOS пушер AI-квот (для режиму quotas)
  sync-gemini-usage.ts    # Опційно: ручний імпорт знімка agy -p /usage
deploy/
  kindle-dash.service     # Шаблон systemd-сервісу для Raspberry Pi / Linux VPS
  caddy.conf              # Шаблон Caddy reverse proxy
  com.kindledash.push.plist # Опційно: macOS LaunchAgent
docs/
  kindle-jailbreak-setup.md # Покроковий гід із підготовки Kindle (Jailbreak + FBInk)
```

---

## Швидкий старт: 1. Сервер (Raspberry Pi / Linux VPS / Mac)

1. Встановіть [Bun](https://bun.sh/) та кириличні шрифти (на Linux):
   ```bash
   sudo apt-get install -y fonts-dejavu-core
   ```
   *(Опційно можна покласти TTF-файли шрифту `Inter` у папку `./fonts`.)*

2. Створіть `.env` із шаблону й задайте власні довгі випадкові ключі `DASHBOARD_KEY` та `PUSH_API_KEY`, а також ваше місто/чергу (за замовчуванням — **Київ, YASNO черга `1.1`**):
   ```bash
   cp .env.example .env
   nano .env
   ```

3. Встановіть залежності, проженіть тести й запустіть сервер:
   ```bash
   bun install
   bun run typecheck
   bun test
   bun run start
   ```

4. Перевірте в браузері (для LAN-доступу з Kindle виставте `HOST=0.0.0.0` у `.env`):
   - `http://<IP-СЕРВЕРА>:3080/health`
   - `http://<IP-СЕРВЕРА>:3080/preview.svg?key=<DASHBOARD_KEY>`
   - `http://<IP-СЕРВЕРА>:3080/dashboard.png?key=<DASHBOARD_KEY>&w=1072&h=1448&bat=80`

5. Для автозапуску 24/7 на Raspberry Pi / Linux адаптуйте [`deploy/kindle-dash.service`](deploy/kindle-dash.service) (шлях і користувач) та увімкніть через `systemctl enable --now kindle-dash`.

---

## Швидкий старт: 2. Клієнт на Kindle

> **⚠️ Дисклеймер:** Цей проєкт створено виключно з освітньою та хобійною метою і він не повʼязаний з Amazon. Автор **не закликає** зламувати чи модифікувати ваш пристрій — усі дії з джейлбрейком ви виконуєте добровільно, **на власний страх і ризик** (це може порушувати гарантію або призвести до збою ПЗ). Програмне забезпечення надається «як є» (`AS IS`), без жодних гарантій. Якщо ви не хочете робити джейлбрейк — скористайтеся **Варіантом Б** через вбудований браузер.

### Варіант А — Нативний режим (Jailbreak + FBInk, рекомендовано)

#### Крок 2.1. Якщо Kindle ще НЕ має джейлбрейка (WinterBreak2 v1.1.0+)
Актуальну сумісність прошивок завжди перевіряйте на [kindlemodding.org](https://kindlemodding.org/) перед початком.

1. **Увімкніть Airplane Mode (режим польоту)** на Kindle — доки не заблоковано OTA-оновлення, Wi-Fi не вмикайте.
2. Перевірте версію прошивки (**Settings → Device Options → Device Info**).
3. Підключіть Kindle по USB до компʼютера (на macOS зʼявиться `/Volumes/Kindle`) і запустіть інсталятор **без `--skip-wb2`** — він видалить незавершені `update*.bin`, розпакує WinterBreak2 v1.1.0 та одразу скопіює клієнт дашборду:
   ```bash
   sh scripts/install-to-kindle.sh \
     --server "http://<IP-СЕРВЕРА>:3080" \
     --key "<DASHBOARD_KEY>" \
     --width 1072 \
     --height 1448
   ```
   *(Для Kindle Paperwhite 3/4/Voyage: `1072×1448`, Paperwhite 1/2: `758×1024`, Basic: `600×800`, Oasis 2/3: `1264×1680`.)*
4. Безпечно витягніть (`Eject`) Kindle та відʼєднайте кабель.
5. Вимкніть Airplane Mode, підключіть Kindle до домашнього Wi-Fi та відкрийте **Menu (три крапки) → Experimental Browser**.
6. Перейдіть на `https://penguins184.xyz/wb2`, натисніть **Jailbreak** і дочекайтеся завершення та автоматичного перезавантаження.
   - *Важливо:* **не встановлюйте** старий `Update_hotfix_universal.bin` поверх WinterBreak2 v1.1.0 — він уже містить блокування OTA, `FBInk` та підтримку `.sh`-скриптлетів.
7. Після перезавантаження відкрийте бібліотеку Kindle і натисніть **`Kindle Dashboard (Auto)`**.

*(Для класичної схеми з OTA Storage Padding / MRPI / KUAL / AdBreak див. детальний чекліст у [`docs/kindle-jailbreak-setup.md`](docs/kindle-jailbreak-setup.md).)*

#### Крок 2.2. Якщо Kindle УЖЕ має джейлбрейк
Підключіть Kindle по USB і запустіть інсталятор із `--skip-wb2`:

```bash
sh scripts/install-to-kindle.sh \
  --skip-wb2 \
  --server "http://<IP-СЕРВЕРА>:3080" \
  --key "<DASHBOARD_KEY>" \
  --width 1072 \
  --height 1448
```

Далі:
1. Безпечно витягніть (`Eject`) Kindle та відʼєднайте кабель.
2. Переконайтеся, що Kindle підключений до Wi-Fi.
3. У бібліотеці Kindle натисніть **`Kindle Dashboard (Auto)`** — дашборд запуститься у розумному режимі (1 хв від розетки, 5/15/30 хв RTC-сон від батареї).

> **Як вийти з дашборду назад у звичайний Kindle:** затисніть кнопку живлення на ~10–15 секунд до перезавантаження. Автостарту після ребуту немає, тому пристрій повернеться у звичайну бібліотеку.
> **Важливо:** для постійного живлення вмикайте Kindle у звичайну **зарядку в розетці**, а не в USB компʼютера (компʼютер переводить Kindle в режим флешки і зупиняє скрипт).

### Варіант Б — Без джейлбрейка (браузер Kindle)
Відкрийте у вбудованому браузері Kindle `http://<IP-СЕРВЕРА>:3080/?key=<DASHBOARD_KEY>&w=1072&h=1448` та введіть `~ds` у пошуку Kindle, щоб тимчасово вимкнути заставку.

---

## Основні змінні `.env`

| Змінна | За замовчуванням | Опис |
|---|---|---|
| `HOST` / `PORT` | `127.0.0.1` / `3080` | Адреса та порт сервера (для LAN з Kindle ставте `HOST=0.0.0.0`) |
| `DASHBOARD_KEY` | — | Read-only ключ для `/dashboard.png`, `/preview.svg`, `/` |
| `PUSH_API_KEY` | — | Окремий Write-ключ для `POST /api/push-outages` і `/api/push-quotas` |
| `WEATHER_LAT` / `WEATHER_LON` | `50.4501` / `30.5234` | Координати міста (Open-Meteo погода + AQI) |
| `ALERT_REGION_NAME` / `ALERT_REGION_UID` | `м. Київ` / `31` | Основний регіон повітряної тривоги |
| `ALERT_SECONDARY_REGION_NAME` | *(вимкнено)* | Опційна компактна друга плашка тривоги праворуч (напр. `Львівська область`) |
| `OUTAGE_PROVIDER` / `OUTAGE_QUEUE` | `yasno` / `1.1` | `yasno` (Київ/Дніпро), `prykarpattia` (`svitlo.oe.if.ua`) або `manual` |
| `DASHBOARD_BOTTOM_MODE` | `environment` | `environment` (Прогноз 3 дні + Повітря AQI) або `quotas` (AI-квоти) |
| `USB_REFRESH_SEC` / `BAT_DAY_REFRESH_SEC` | `60` / `300` | Інтервали оновлення на зарядці (1 хв) та на батареї вдень (5 хв) |
| `BAT_LOW_REFRESH_SEC` / `BAT_NIGHT_REFRESH_SEC` | `900` / `1800` | Інтервали при заряді `≤ 15%` (15 хв) та вночі `00:00–07:00` (30 хв) |

## Діагностика

- **Сервер:** `sudo systemctl status kindle-dash` / `journalctl -u kindle-dash -n 50`
- **Kindle:** підключіть Kindle до компʼютера по USB і перегляньте `/Volumes/Kindle/extensions/kindledash/dash.log` (компактний лог стартів, помилок, Wi-Fi-відновлень і щогодинного статусу батареї).

## Ліцензія

[MIT](LICENSE)
