# Kindle E-Ink Dashboard v2 (Bun + TypeScript)

Повний пакет серверного рендера та клієнтських скриптів для E-Ink дашборда Kindle (погода, повітряні тривоги, графіки відключень та квоти Claude / Codex).

## Структура архіву

- `src/types.ts`, `src/collectors.ts`, `src/renderer.ts`, `src/server.ts` — сервер на Bun + TypeScript із SWR-кешем, backoff на `HTTP 429` для квот, підтримкою Прикарпаттяобленерго / YASNO та адаптивним SVG під 167/212/300 PPI.
- `kindle-client/extensions/kindledash/` — розширення KUAL із режимом глибокого RTC-сну (`start-rtc`) та настільним USB-режимом (`start-usb`).
- `scripts/push-from-mac.ts` + `deploy/com.ross.kindledash-push.plist` — локальний пушер квот для macOS/Linux.
- `deploy/kindle-dash.service`, `deploy/caddy.conf` — шаблони сервісу та reverse proxy.

## Швидкий старт

1. Скопіюйте `.env.example` у `.env` і задайте `DASHBOARD_KEY`.
2. Встановіть залежності та запустіть сервер: `bun install && bun run typecheck && bun run start`.
3. Для клієнта Kindle скопіюйте `kindle-client/extensions/kindledash` у каталог `extensions/kindledash` на пристрої, додайте `cacert.pem` та вкажіть адресу сервера, ключ і роздільну здатність у `dash.sh`.
4. Детальні нотатки щодо прошивки та додаткові варіанти налаштування збережено у вашому Gemini Notebook «Kindle E-Ink Dashboard».
