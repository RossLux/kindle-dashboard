import { createHash, timingSafeEqual } from "node:crypto";
import {
  computeAdaptiveRefreshSec,
  fetchAirQuality,
  fetchAlertStatus,
  fetchClaudeQuota,
  fetchOutages,
  fetchRightQuota,
  fetchSecondaryAlertStatus,
  fetchWeather,
  getHolidaysForDate,
  setManualOutageOverride,
  updatePushedQuotas,
} from "./collectors";
import { getUiStrings, resolveDashboardLanguage, type DashboardLanguage } from "./i18n";
import { buildDashboardSvg, renderKindlePng } from "./renderer";
import type {
  DashboardBottomMode,
  DashboardData,
  OutageSchedule,
  ProviderQuota,
  QuotaWindow,
  SlotState,
} from "./types";

const MAX_JSON_BODY_BYTES = 32 * 1024;
const VALID_SLOTS = new Set<SlotState>(["on", "off", "maybe"]);

function parseBoundedInt(
  raw: string | null | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === null || raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

function parseBatteryParam(raw: string | null): number | null {
  if (raw === null || raw.trim() === "") return null;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return null;
  return Math.min(100, Math.max(0, Math.round(parsed)));
}

function constantTimeEquals(a: string, b: string): boolean {
  const hashA = createHash("sha256").update(a).digest();
  const hashB = createHash("sha256").update(b).digest();
  return timingSafeEqual(hashA, hashB);
}

function extractBearerToken(req: Request): string | null {
  const authHeader = req.headers.get("authorization");
  if (!authHeader) return null;
  const m = authHeader.match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

function isReadAuthorized(req: Request, url: URL): boolean {
  const readKey = process.env.DASHBOARD_KEY?.trim() || "";
  if (!readKey) return true;
  const bearer = extractBearerToken(req);
  if (bearer && constantTimeEquals(bearer, readKey)) return true;
  const qKey = url.searchParams.get("key");
  if (qKey && constantTimeEquals(qKey, readKey)) return true;
  return false;
}

function checkWriteAuthorization(req: Request): { ok: true } | { ok: false; status: number; message: string } {
  const pushKey = process.env.PUSH_API_KEY?.trim() || "";
  const fallbackKey = process.env.DASHBOARD_KEY?.trim() || "";
  const expectedKey = pushKey || fallbackKey;

  // Fail-closed: never accept POST writes without a configured key
  if (!expectedKey) {
    return {
      ok: false,
      status: 503,
      message: "Write endpoints disabled: configure PUSH_API_KEY (or DASHBOARD_KEY)",
    };
  }

  // Authorization: Bearer header only (never accept ?key= in query string for writes)
  const bearer = extractBearerToken(req);
  if (!bearer || !constantTimeEquals(bearer, expectedKey)) {
    return { ok: false, status: 401, message: "Unauthorized" };
  }
  return { ok: true };
}

async function readJsonBodyLimited(
  req: Request,
): Promise<{ ok: true; data: unknown } | { ok: false; status: number; error: string }> {
  const contentLength = Number(req.headers.get("content-length") || "0");
  if (Number.isFinite(contentLength) && contentLength > MAX_JSON_BODY_BYTES) {
    return { ok: false, status: 413, error: "Payload too large" };
  }

  let rawText: string;
  try {
    rawText = await req.text();
  } catch {
    return { ok: false, status: 400, error: "Unable to read request body" };
  }

  if (Buffer.byteLength(rawText, "utf8") > MAX_JSON_BODY_BYTES) {
    return { ok: false, status: 413, error: "Payload too large" };
  }

  try {
    return { ok: true, data: JSON.parse(rawText) as unknown };
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON body" };
  }
}

function validateQuotaWindow(raw: unknown): QuotaWindow | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.label !== "string" || !obj.label.trim() || obj.label.length > 32) return null;
  if (typeof obj.usedPct !== "number" || !Number.isFinite(obj.usedPct)) return null;
  if (typeof obj.windowMinutes !== "number" || !Number.isFinite(obj.windowMinutes) || obj.windowMinutes <= 0) {
    return null;
  }
  const resetsAtIso = typeof obj.resetsAtIso === "string" ? obj.resetsAtIso.trim() : "";
  if (resetsAtIso && !Number.isFinite(Date.parse(resetsAtIso))) return null;

  return {
    label: obj.label.trim(),
    usedPct: Math.round(Math.max(0, Math.min(100, obj.usedPct))),
    resetsAtIso,
    windowMinutes: Math.round(obj.windowMinutes),
  };
}

function validateProviderQuota(raw: unknown): ProviderQuota | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.title !== "string" || !obj.title.trim() || obj.title.length > 32) return null;
  if (obj.icon !== "claude" && obj.icon !== "codex" && obj.icon !== "gemini") return null;
  if (!Array.isArray(obj.windows) || obj.windows.length > 4) return null;

  const windows: QuotaWindow[] = [];
  for (const w of obj.windows) {
    const validated = validateQuotaWindow(w);
    if (!validated) return null;
    windows.push(validated);
  }

  const fetchedAtMs =
    typeof obj.fetchedAtMs === "number" && Number.isFinite(obj.fetchedAtMs) && obj.fetchedAtMs > 0
      ? obj.fetchedAtMs
      : undefined;
  const staleReason =
    typeof obj.staleReason === "string" && obj.staleReason.trim()
      ? obj.staleReason.trim().slice(0, 80)
      : undefined;

  return {
    title: obj.title.trim(),
    icon: obj.icon,
    windows,
    fetchedAtMs,
    staleReason,
  };
}

function validateOutageSchedule(raw: unknown): OutageSchedule | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.queue !== "string" || !obj.queue.trim() || obj.queue.length > 16) return null;
  if (!Array.isArray(obj.halfHours) || obj.halfHours.length !== 48) return null;

  const halfHours: SlotState[] = [];
  for (const slot of obj.halfHours) {
    if (typeof slot !== "string" || !VALID_SLOTS.has(slot as SlotState)) return null;
    halfHours.push(slot as SlotState);
  }

  const statusText =
    typeof obj.statusText === "string" && obj.statusText.trim()
      ? obj.statusText.trim().slice(0, 64)
      : getUiStrings(resolveDashboardLanguage()).outageManualDefault;
  const staleReason =
    typeof obj.staleReason === "string" && obj.staleReason.trim()
      ? obj.staleReason.trim().slice(0, 80)
      : undefined;

  return {
    queue: obj.queue.trim(),
    halfHours,
    statusText,
    loadFailed: false,
    staleReason,
  };
}

const NO_CACHE_HEADERS = {
  "Cache-Control": "no-store, no-cache, max-age=0",
  Pragma: "no-cache",
  Expires: "0",
};

function resolveBottomMode(): DashboardBottomMode {
  const raw = (process.env.DASHBOARD_BOTTOM_MODE || "environment").trim().toLowerCase();
  return raw === "quotas" ? "quotas" : "environment";
}

async function assembleData(
  batteryPct: number | null,
  charging: boolean,
  explicitRefreshSec: number | null,
  autoMode: boolean,
  language: DashboardLanguage,
): Promise<DashboardData> {
  const now = new Date();
  const bottomMode = resolveBottomMode();
  const refreshIntervalSec =
    explicitRefreshSec !== null
      ? explicitRefreshSec
      : autoMode || batteryPct !== null
        ? computeAdaptiveRefreshSec(now, batteryPct, charging)
        : null;

  if (bottomMode === "quotas") {
    const [weather, alert, secondaryAlert, outages, leftQuota, rightQuota] = await Promise.all([
      fetchWeather(language),
      fetchAlertStatus(language),
      fetchSecondaryAlertStatus(language),
      fetchOutages(now, language),
      fetchClaudeQuota(language),
      fetchRightQuota(language),
    ]);
    return {
      now,
      language,
      batteryPct,
      charging,
      refreshIntervalSec,
      holidaysText: getHolidaysForDate(now, language),
      weather,
      alert,
      secondaryAlert,
      outages,
      bottomMode,
      leftQuota,
      rightQuota,
    };
  }

  const [weather, airQuality, alert, secondaryAlert, outages] = await Promise.all([
    fetchWeather(language),
    fetchAirQuality(language),
    fetchAlertStatus(language),
    fetchSecondaryAlertStatus(language),
    fetchOutages(now, language),
  ]);

  return {
    now,
    language,
    batteryPct,
    charging,
    refreshIntervalSec,
    holidaysText: getHolidaysForDate(now, language),
    weather,
    airQuality,
    alert,
    secondaryAlert,
    outages,
    bottomMode,
  };
}

export async function handleRequest(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const method = req.method.toUpperCase();

  if (url.pathname === "/health") {
    if (method !== "GET" && method !== "HEAD") {
      return new Response("Method Not Allowed", { status: 405 });
    }
    return Response.json({ ok: true, ts: new Date().toISOString() });
  }

  if (url.pathname === "/api/push-quotas" || url.pathname === "/api/push-outages") {
    if (method !== "POST") {
      return new Response("Method Not Allowed", { status: 405 });
    }
    const auth = checkWriteAuthorization(req);
    if (!auth.ok) {
      return Response.json({ error: auth.message }, { status: auth.status });
    }

    const parsedBody = await readJsonBodyLimited(req);
    if (!parsedBody.ok) {
      return Response.json({ error: parsedBody.error }, { status: parsedBody.status });
    }

    if (url.pathname === "/api/push-quotas") {
      if (!parsedBody.data || typeof parsedBody.data !== "object") {
        return Response.json({ error: "Expected JSON object with left and/or right" }, { status: 400 });
      }
      const raw = parsedBody.data as Record<string, unknown>;
      const payload: { left?: ProviderQuota; right?: ProviderQuota } = {};

      if (raw.left !== undefined) {
        const validatedLeft = validateProviderQuota(raw.left);
        if (!validatedLeft) {
          return Response.json({ error: "Invalid 'left' ProviderQuota payload" }, { status: 400 });
        }
        payload.left = validatedLeft;
      }
      if (raw.right !== undefined) {
        const validatedRight = validateProviderQuota(raw.right);
        if (!validatedRight) {
          return Response.json({ error: "Invalid 'right' ProviderQuota payload" }, { status: 400 });
        }
        payload.right = validatedRight;
      }
      if (!payload.left && !payload.right) {
        return Response.json({ error: "Provide at least one of 'left' or 'right'" }, { status: 400 });
      }
      updatePushedQuotas(payload);
      return Response.json({ updated: true });
    }

    const validatedOutages = validateOutageSchedule(parsedBody.data);
    if (!validatedOutages) {
      return Response.json(
        {
          error:
            "Expected { queue: string, halfHours: 48 x ('on'|'off'|'maybe'), statusText?: string }",
        },
        { status: 400 },
      );
    }
    setManualOutageOverride(validatedOutages);
    return Response.json({ updated: true });
  }

  if (method !== "GET" && method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405 });
  }

  if (!isReadAuthorized(req, url)) {
    return new Response("Unauthorized", { status: 401 });
  }

  const defaultW = parseBoundedInt(process.env.DEFAULT_WIDTH, 600, 300, 2400);
  const defaultH = parseBoundedInt(process.env.DEFAULT_HEIGHT, 800, 400, 3200);
  const w = parseBoundedInt(url.searchParams.get("w"), defaultW, 300, 2400);
  const h = parseBoundedInt(url.searchParams.get("h"), defaultH, 400, 3200);
  const batteryPct = parseBatteryParam(url.searchParams.get("bat"));
  const charging = url.searchParams.get("chg") === "1";
  const autoMode = url.searchParams.get("auto") === "1";
  const rawLang = url.searchParams.get("lang");
  const language = resolveDashboardLanguage(rawLang && rawLang.trim() ? rawLang : undefined);
  const rawInt = url.searchParams.get("int");
  const explicitRefreshSec =
    rawInt !== null && rawInt.trim() !== ""
      ? parseBoundedInt(rawInt, 300, 30, 14400)
      : null;

  if (url.pathname === "/preview.svg") {
    const data = await assembleData(batteryPct, charging, explicitRefreshSec, autoMode, language);
    const headers: Record<string, string> = {
      "Content-Type": "image/svg+xml; charset=utf-8",
      ...NO_CACHE_HEADERS,
    };
    if (data.refreshIntervalSec) {
      headers["X-Refresh-Sec"] = String(data.refreshIntervalSec);
    }
    return new Response(buildDashboardSvg(data, w, h), { headers });
  }

  if (url.pathname === "/dashboard.png") {
    const data = await assembleData(batteryPct, charging, explicitRefreshSec, autoMode, language);
    const png = await renderKindlePng(data, w, h);
    const headers: Record<string, string> = {
      "Content-Type": "image/png",
      ...NO_CACHE_HEADERS,
    };
    if (data.refreshIntervalSec) {
      headers["X-Refresh-Sec"] = String(data.refreshIntervalSec);
    }
    return new Response(new Uint8Array(png), { headers });
  }

  if (url.pathname === "/") {
    const readKey = process.env.DASHBOARD_KEY?.trim() || "";
    const params = [`w=${w}`, `h=${h}`];
    if (batteryPct !== null) params.push(`bat=${batteryPct}`);
    if (charging) params.push("chg=1");
    if (rawLang && rawLang.trim()) params.push(`lang=${encodeURIComponent(language)}`);
    if (readKey) params.push(`key=${encodeURIComponent(readKey)}`);
    const baseImgUrl = `/dashboard.png?${params.join("&")}`;
    const initialSrc = `${baseImgUrl}&t=${Date.now()}`;
    const jsBaseUrl = JSON.stringify(baseImgUrl);

    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no">
  <title>Kindle Dashboard</title>
  <style>
    html, body { width: 100%; height: 100%; margin: 0; padding: 0; background: #dcdcdc; overflow: hidden; text-align: center; }
    img { max-width: 100%; max-height: 100%; width: auto; height: auto; display: block; margin: 0 auto; border: 0; }
  </style>
</head>
<body>
  <img id="dash" src="${initialSrc}" alt="Dashboard">
  <script type="text/javascript">
    (function () {
      var baseUrl = ${jsBaseUrl};
      var refreshMs = 60000;
      var timeoutMs = 20000;

      function scheduleNext() {
        setTimeout(refreshImage, refreshMs);
      }

      function refreshImage() {
        var img = document.getElementById("dash");
        if (!img) {
          scheduleNext();
          return;
        }
        var done = false;
        var loader = new Image();
        var watchdog = setTimeout(function () {
          if (done) return;
          done = true;
          loader.onload = null;
          loader.onerror = null;
          scheduleNext();
        }, timeoutMs);

        loader.onload = function () {
          if (done) return;
          done = true;
          clearTimeout(watchdog);
          if (loader.width > 0) {
            img.src = loader.src;
          }
          scheduleNext();
        };
        loader.onerror = function () {
          if (done) return;
          done = true;
          clearTimeout(watchdog);
          scheduleNext();
        };
        loader.src = baseUrl + "&t=" + new Date().getTime();
      }

      scheduleNext();
    })();
  </script>
</body>
</html>`;
    return new Response(html, {
      headers: { "Content-Type": "text/html; charset=utf-8", ...NO_CACHE_HEADERS },
    });
  }

  return new Response("Not Found", { status: 404 });
}

if (import.meta.main) {
  const port = parseBoundedInt(process.env.PORT, 3080, 1, 65535);
  const hostname = process.env.HOST?.trim() || "0.0.0.0";

  if (!process.env.PUSH_API_KEY?.trim() && process.env.DASHBOARD_KEY?.trim()) {
    console.warn(
      "[kindle-dash v2] PUSH_API_KEY not set — falling back to DASHBOARD_KEY for POST /api/* (set separate PUSH_API_KEY for read/write key isolation).",
    );
  }

  Bun.serve({
    hostname,
    port,
    fetch: handleRequest,
    error(err) {
      console.error("[kindle-dash v2] Unhandled server error:", err);
      return new Response("Internal Server Error", { status: 500 });
    },
  });

  console.log(`[kindle-dash v2] Listening on http://${hostname}:${port}`);
}
