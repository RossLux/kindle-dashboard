#!/bin/sh
set -eu

DASH_SERVER_URL="${DASH_SERVER_URL:-https://your-server.example.com}"
DASH_SERVER_URL="${DASH_SERVER_URL%/}"
PUSH_TOKEN="${PUSH_API_KEY:-${DASHBOARD_KEY:?Задайте PUSH_API_KEY або DASHBOARD_KEY}}"

curl -sS --fail --max-time 10 -X POST "${DASH_SERVER_URL}/api/push-outages" \
  -H "Authorization: Bearer ${PUSH_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{
    "queue": "1.1",
    "statusText": "оновлено з резерву",
    "halfHours": [
      "on","on","on","on","on","on","on","on","off","off","off","off",
      "on","on","on","on","on","on","on","on","off","off","off","off",
      "on","on","on","on","on","on","on","on","maybe","maybe","on","on",
      "on","on","on","on","on","on","on","on","on","on","on","on"
    ]
  }'
echo ""
