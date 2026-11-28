#!/bin/sh
set -eu

DASH_SERVER_URL="${DASH_SERVER_URL:-https://your-server.example.com}"
DASHBOARD_KEY="${DASHBOARD_KEY:?Задайте DASHBOARD_KEY}"

curl -sS --fail -X POST "${DASH_SERVER_URL}/api/push-outages" \
  -H "Authorization: Bearer ${DASHBOARD_KEY}" \
  -H "Content-Type: application/json" \
  -d '{
    "queue": "2.2",
    "statusText": "оновлено з резерву",
    "halfHours": [
      "on","on","on","on","on","on","on","on","off","off","off","off",
      "on","on","on","on","on","on","on","on","off","off","off","off",
      "on","on","on","on","on","on","on","on","maybe","maybe","on","on",
      "on","on","on","on","on","on","on","on","on","on","on","on"
    ]
  }'
echo ""
