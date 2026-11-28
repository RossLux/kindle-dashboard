# Налаштування Kindle: Шлях Б (Jailbreak + KUAL + FBInk)

Покроковий чекліст для реалізації **Шляху Б (нативний режим: Jailbreak + KUAL + FBInk)** з урахуванням усіх оновлень безпеки та автономного режиму. Виконуйте кроки строго за порядком, щоб не втратити можливість джейлбрейка через приховане оновлення прошивки Amazon.

> Джерело: Google Doc [«Джейлбрейк Kindle»](https://docs.google.com/document/d/1IctMQfVGzVHZBgqW6s6Hq7ecMkO-8uaHbjREmhHtrHs/edit) (експорт із NotebookLM «Kindle E-Ink Dashboard: Архітектура, Код (Bun/TS) та Інструкція»).

---

## Етап 1. Перевірка прошивки та захист від автооновлення (ДО ввімкнення Wi-Fi!)

> **⚠️ Критично:** Як тільки Kindle підключається до мережі, він фоново завантажує образ нової прошивки. Якщо пристрій встигне оновитися до версії `5.18.6+`, джейлбрейк буде заблоковано.

1. **Увімкніть режим польоту (Airplane Mode)** на читалці.
2. Відкрийте **Settings → Device Options → Device Info** та перевірте версію прошивки:
   - **До `5.18.0` включно:** підтримується експлойт **WinterBreak** (через Mesquito).
   - **`5.18.1` – `5.18.5.0.1`:** підтримується **AdBreak** (потребує увімкнених рекламних заставок Special Offers).
   - **`5.18.6` і вище:** публічні джейлбрейки закрито — для цих версій доступний лише Шлях А (через браузер і `~ds`).
3. **Захистіть пам'ять від OTA-оновлення («Storage Padding»):**
   - Підключіть Kindle по USB до комп'ютера.
   - Якщо в корені диска Kindle вже є файл `update*.bin` — **негайно видаліть його**.
   - Перевірте вільне місце на диску Kindle та заповніть його пустим файлом так, щоб залишилося лише **~25–35 МБ** вільного простору (цього вистачить для експлойту, але замало для завантаження 350 МБ оновлення Amazon):

```bash
mkdir -p /Volumes/Kindle/_ota_filler
# Створіть файл потрібного розміру (наприклад, 500 МБ або відповідно до вашого вільного місця):
dd if=/dev/zero of=/Volumes/Kindle/_ota_filler/pad1.bin bs=1m count=500
```

---

## Етап 2. Виконання Jailbreak

1. Увімкніть Wi-Fi на Kindle.
2. Застосуйте експлойт для вашої версії:
   - **WinterBreak** (для прошивок `≤ 5.18.0`) або **AdBreak** (для `5.18.1` – `5.18.5.0.1`) згідно з офіційними інструкціями MobileRead Wiki / KindleModding.
3. Після завершення первинного злому **одразу встановіть Hotfix** для закріплення джейлбрейка в системі.

---

## Етап 3. Блокування оновлень та очищення пам'яті

1. **Встановіть блокувальник OTA-оновлень (`renameotabin`)**, щоб Kindle більше ніколи не зміг самостійно оновитися.
2. Підключіть Kindle до комп'ютера по USB і **видаліть тимчасову папку `_ota_filler`**, звільнивши пам'ять.

---

## Етап 4. Встановлення пакетів через MRPI

Для роботи потрібні три стандартні пакети з екосистеми MobileRead:

- **KUAL** (Kindle Unified Application Launcher) — графічне меню для запуску скриптів.
- **USBNetwork** — SSH-доступ до пристрою по Wi-Fi або USB.
- **FBInk** — утиліта прямого виводу зображення у фреймбуфер E-Ink.

**Порядок встановлення:**

1. Підключіть Kindle по USB до комп'ютера.
2. Скопіюйте інсталяційні `.bin` файли цих пакетів у папку `/mnt/us/mrpackages/` (в корені USB-накопичувача це папка `mrpackages`).
3. Безпечно витягніть USB-кабель.
4. У рядок пошуку на головному екрані Kindle введіть команду:

```text
;log mrpi
```

та натисніть **Enter**. Дочекайтеся завершення автоматичного встановлення та перезавантаження інтерфейсу читалки.

---

## Етап 5. Встановлення та налаштування клієнта дашборду (`kindledash`)

1. Підключіть Kindle по USB і створіть каталог розширення:

```text
/Volumes/Kindle/extensions/kindledash/
```

2. **Завантажте SSL-сертифікат** (необхідний для коректної роботи HTTPS на старих сертифікатах Kindle):

```bash
curl -L https://curl.se/ca/cacert.pem -o /Volumes/Kindle/extensions/kindledash/cacert.pem
```

3. Створіть файл `config.xml`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<extension>
  <information>
    <name>Kindle Dashboard</name>
    <version>2.0</version>
    <author>Ross</author>
    <id>kindledash</id>
  </information>
  <menus>
    <menu type="json" dynamic="true">menu.json</menu>
  </menus>
</extension>
```

4. Створіть файл `menu.json` з підтримкою вибору режимів живлення:

```json
{
  "items": [
    {
      "name": "Kindle Dashboard",
      "priority": 1,
      "items": [
        {
          "name": "Start Battery Mode (RTC Sleep, 5 min)",
          "priority": 1,
          "action": "/mnt/us/extensions/kindledash/dash.sh",
          "params": "start-rtc",
          "exitmenu": true
        },
        {
          "name": "Start USB Desk Mode (Awake, 1 min)",
          "priority": 2,
          "action": "/mnt/us/extensions/kindledash/dash.sh",
          "params": "start-usb",
          "exitmenu": true
        },
        {
          "name": "Stop Dashboard & Restore Kindle UI",
          "priority": 3,
          "action": "/mnt/us/extensions/kindledash/dash.sh",
          "params": "stop",
          "exitmenu": true
        }
      ]
    }
  ]
}
```

5. Створіть виконуваний скрипт `dash.sh`:
   - Скопіюйте повний код `dash.sh` v2 (із підтримкою `suspend_rtc`, таймера пробудження та оновлення через FBInk).
   - На початку файлу відредагуйте параметри під свій сервер і роздільну здатність екрана:

```sh
DASH_BASE_URL="https://your-server.example.com" # або http://IP:3080
DASH_KEY="ваш_довгий_секретний_ключ"
WIDTH="600"   # роздільна здатність вашого пристрою (напр. 600, 758, 1072 або 1264)
HEIGHT="800"  # (напр. 800, 1024, 1448 або 1680)
```

6. **Надайте права на виконання скрипту:**
   Підключіться до Kindle по SSH (через USBNetwork) або через термінал KUAL і виконайте:

```bash
chmod +x /mnt/us/extensions/kindledash/dash.sh
```

---

## Етап 6. Запуск і керування

1. Від'єднайте Kindle від комп'ютера.
2. Відкрийте в бібліотеці книгу-лаунчер **KUAL**.
3. Перейдіть у меню **Kindle Dashboard** та оберіть потрібний режим:
   - **Start Battery Mode (RTC Sleep, 5 min)** — автономний режим для роботи без кабелю живлення (до 5–7 тижнів від одного заряду акумулятора). Пристрій засинає в глибокий RTC-сон і прокидається кожні 5 хвилин для оновлення. Коротким натисканням кнопки живлення можна примусово оновити екран у будь-який момент.
   - **Start USB Desk Mode (Awake, 1 min)** — настільний режим при постійному живленні від USB з живим оновленням щохвилини.
4. **Як зупинити дашборд:**
   - Через KUAL: пункт **Stop Dashboard & Restore Kindle UI**.
   - Або по SSH:

```bash
/mnt/us/extensions/kindledash/dash.sh stop
```

   - Або утриманням кнопки живлення для повного перезавантаження читалки.

---

> 🔋 Якщо ваш Kindle стоятиме автономно на підставці, рекомендується відразу запускати режим **Battery Mode (RTC Sleep)**, оскільки без RTC постійно активний Wi-Fi та процесор посадять акумулятор менш ніж за добу.
