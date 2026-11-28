import {
  fetchAlertStatus,
  fetchClaudeQuota,
  fetchCodexQuota,
  fetchOutages,
  fetchWeather,
  getHolidaysForDate,
  setManualOutageOverride,
  updatePushedQuotas,
} from "./collectors";
import { buildDashboardSvg, renderKindlePng } from "./renderer";
import type { DashboardData, OutageSchedule, ProviderQuota } from "./types";

const PORT = Number(process.env.PORT || 3080);
const DASHBOARD_KEY = process.env.DASHBOARD_KEY || "";
const DEFAULT_W = Number(process.env.DEFAULT_WIDTH || 600);
const DEFAULT_H = Number(process.env.DEFAULT_HEIGHT || 800);

function isAuthorized(req: Request, url: URL): boolean {
  if (!DASHBOARD_KEY) return true;
  const qKey = url.searchParams.get("key");
  const authHeader = req.headers.get("authorization");
  return qKey === DASHBOARD_KEY || authHeader === `Bearer ${DASHBOARD_KEY}`;
}

async function assembleData(batteryPct: number | null, charging: boolean): Promise<DashboardData> {
  const now = new Date();
  const [weather, alert, outages, leftQuota, rightQuota] = await Promise.all([
    fetchWeather(),
    fetchAlertStatus(),
    fetchOutages(now),
    fetchClaudeQuota(),
    fetchCodexQuota(),
  ]);

  return {
    now,
    batteryPct,
    charging,
    holidaysText: getHolidaysForDate(now),
    weather,
    alert,
    outages,
    leftQuota,
    rightQuota,
  };
}

Bun.serve({
  port: PORT,
  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);

    if (url.pathname === "/health") {
      return Response.json({ ok: true, ts: new Date().toISOString() });
    }

    if (!isAuthorized(req, url)) {
      return new Response("Unauthorized", { status: 401 });
    }

    if (req.method === "POST" && url.pathname === "/api/push-quotas") {
      const body = (await req.json()) as { left?: ProviderQuota; right?: ProviderQuota };
      updatePushedQuotas(body);
      return Response.json({ updated: true });
    }

    if (req.method === "POST" && url.pathname === "/api/push-outages") {
      const body = (await req.json()) as OutageSchedule;
      if (!Array.isArray(body.halfHours) || body.halfHours.length !== 48) {
        return Response.json(
          { error: "halfHours має містити рівно 48 слотів ('on' | 'off' | 'maybe')" },
          { status: 400 },
        );
      }
      setManualOutageOverride(body);
      return Response.json({ updated: true });
    }

    const w = Math.min(2400, Math.max(300, Number(url.searchParams.get("w") || DEFAULT_W)));
    const h = Math.min(3200, Math.max(400, Number(url.searchParams.get("h") || DEFAULT_H)));
    const batRaw = url.searchParams.get("bat");
    const batteryPct = batRaw !== null && batRaw !== "" ? Number(batRaw) : null;
    const charging = url.searchParams.get("chg") === "1";

    if (url.pathname === "/preview.svg") {
      const data = await assembleData(batteryPct, charging);
      return new Response(buildDashboardSvg(data, w, h), {
        headers: { "Content-Type": "image/svg+xml; charset=utf-8", "Cache-Control": "no-store" },
      });
    }

    if (url.pathname === "/dashboard.png") {
      const data = await assembleData(batteryPct, charging);
      const png = await renderKindlePng(data, w, h);
      return new Response(new Uint8Array(png), {
        headers: {
          "Content-Type": "image/png",
          "Cache-Control": "no-store, max-age=0",
        },
      });
    }

    if (url.pathname === "/") {
      const keyParam = DASHBOARD_KEY ? "&key=" + encodeURIComponent(DASHBOARD_KEY) : "";
      const imgUrl = "/dashboard.png?w=" + w + "&h=" + h + keyParam;
      const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, user-scalable=no">
  <title>Kindle Dashboard</title>
  <style>
    html, body { margin: 0; padding: 0; background: #dcdcdc; overflow: hidden; text-align: center; }
    img { width: 100%; height: auto; display: block; border: 0; }
  </style>
</head>
<body>
  <img id="dash" src="${imgUrl}" alt="Dashboard">
  <script type="text/javascript">
    setInterval(function () {
      var img = document.getElementById("dash");
      if (img) {
        img.src = "${imgUrl}&t=" + new Date().getTime();
      }
    }, 60000);
  </script>
</body>
</html>`;
      return new Response(html, {
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
      });
    }

    return new Response("Not Found", { status: 404 });
  },
});

console.log(`[kindle-dash v2] Listening on port ${PORT}`);
