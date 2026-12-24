import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import sharp from "sharp";
import {
  computeAdaptiveRefreshSec,
  computeOutageSummary,
  computePowerHours,
  fetchOutages,
  formatOutageHoursSummary,
  getHolidaysForDate,
  getKyivDateOffset,
  parseAntigravityUsage,
  parseOeIfIntervals,
  parseRetryAfterSec,
  resetCollectorsStateForTests,
} from "./collectors";
import {
  formatRegionDisplayName,
  resolveDashboardLanguage,
  resolveUbillingRegionKey,
} from "./i18n";
import { buildDashboardSvg, renderKindlePng } from "./renderer";
import { handleRequest } from "./server";
import type { DashboardData, SlotState } from "./types";

function makeSampleData(overrides: Partial<DashboardData> = {}): DashboardData {
  const now = new Date("2026-10-01T10:15:00+03:00");
  return {
    now,
    language: "uk",
    batteryPct: 84,
    charging: true,
    holidaysText: "День захисників і захисниць України · День українського козацтва",
    weather: { tempC: 12, description: "мінлива хмарність" },
    alert: { active: false, regionName: "Івано-Франківська область" },
    outages: {
      queue: "2.2",
      halfHours: Array.from({ length: 48 }, (_, i): SlotState => (i >= 24 && i < 28 ? "off" : "on")),
      statusText: "вимкнуть о 12:00",
      loadFailed: false,
    },
    leftQuota: {
      title: "Claude",
      icon: "claude",
      windows: [
        {
          label: "5 год",
          usedPct: 42,
          resetsAtIso: new Date(now.getTime() + 120 * 60_000).toISOString(),
          windowMinutes: 300,
        },
        {
          label: "тиждень",
          usedPct: 68,
          resetsAtIso: new Date(now.getTime() + 3 * 86400_000).toISOString(),
          windowMinutes: 10080,
        },
      ],
    },
    rightQuota: {
      title: "Codex",
      icon: "codex",
      windows: [
        {
          label: "тиждень",
          usedPct: 25,
          resetsAtIso: new Date(now.getTime() + 4 * 86400_000).toISOString(),
          windowMinutes: 10080,
        },
      ],
    },
    ...overrides,
  };
}

describe("Renderer: strict 8-bit 1-channel Grayscale PNG & resolutions", () => {
  for (const [w, h] of [
    [600, 800],
    [758, 1024],
    [1072, 1448],
    [1264, 1680],
  ] as const) {
    test(`renders exact ${w}x${h} 8-bit 1-channel grayscale non-interlaced PNG`, async () => {
      const png = await renderKindlePng(makeSampleData(), w, h);
      const meta = await sharp(png).metadata();

      expect(meta.format).toBe("png");
      expect(meta.width).toBe(w);
      expect(meta.height).toBe(h);
      expect(Number(meta.channels)).toBe(1);
      expect(meta.space).toBe("b-w");
      expect(meta.hasAlpha).toBe(false);
      // PNG IHDR header: byte 24 = bitDepth (8), byte 25 = colorType (0 = grayscale), byte 28 = interlace (0)
      expect(png[24]).toBe(8);
      expect(png[25]).toBe(0);
      expect(png[28]).toBe(0);
    });
  }
});

describe("Renderer: Anti-Silent-Failure & edge cases", () => {
  test("preserves active air raid alert banner even when staleReason is present", () => {
    const svg = buildDashboardSvg(
      makeSampleData({
        alert: {
          active: true,
          regionName: "Івано-Франківська область",
          sinceText: "11:42",
          staleReason: "кеш 11:45 (ubilling HTTP 503)",
        },
      }),
    );
    expect(svg).toContain("ПОВІТРЯНА ТРИВОГА");
    expect(svg).toContain('fill="#141414"');
    expect(svg).toContain("кеш 11:45");
    expect(svg).not.toContain("Тривоги немає");
  });

  test("renders unknown alert (active: null) distinctly and never masks it as safe", () => {
    const svg = buildDashboardSvg(
      makeSampleData({
        alert: {
          active: null,
          regionName: "Івано-Франківська область",
          staleReason: "ubilling HTTP 503",
        },
      }),
    );
    expect(svg).toContain("СТАТУС ТРИВОГИ НЕВІДОМИЙ");
    expect(svg).not.toContain("Тривоги немає");
  });

  test("keeps valid cached weather temperature when staleReason is set, and uses --° only on null", () => {
    const cachedSvg = buildDashboardSvg(
      makeSampleData({
        weather: { tempC: -4, description: "сніг", staleReason: "кеш 10:05 (HTTP 502)" },
      }),
    );
    expect(cachedSvg).toContain("-4°");
    expect(cachedSvg).toContain("кеш 10:05");

    const coldFailSvg = buildDashboardSvg(
      makeSampleData({
        weather: { tempC: null, description: "немає даних", staleReason: "HTTP 503" },
      }),
    );
    expect(coldFailSvg).toContain("--°");
  });

  test("does not crash or emit NaN on invalid/expired quota windows or NaN battery", () => {
    const now = new Date("2026-10-01T10:15:00+03:00");
    const svg = buildDashboardSvg(
      makeSampleData({
        now,
        batteryPct: Number.NaN,
        leftQuota: {
          title: "Claude",
          icon: "claude",
          windows: [
            { label: "5 год", usedPct: 0, resetsAtIso: "", windowMinutes: 300 },
            {
              label: "тиждень",
              usedPct: 120.7,
              resetsAtIso: new Date(now.getTime() - 60_000).toISOString(),
              windowMinutes: 10080,
            },
          ],
        },
        rightQuota: {
          title: "Codex",
          icon: "codex",
          windows: [
            { label: "broken", usedPct: Number.NaN, resetsAtIso: "not-a-date", windowMinutes: 0 },
          ],
        },
      }),
    );
    expect(svg).not.toContain("NaN");
    expect(svg).toContain("час скидання невідомий");
    expect(svg).toContain("скинуто · очікує оновлення");
  });

  test("renders explicit error box for loadFailed outages instead of fake slots", () => {
    const svg = buildDashboardSvg(
      makeSampleData({
        outages: {
          queue: "2.2",
          halfHours: Array(48).fill("maybe"),
          statusText: "збій завантаження графіка",
          loadFailed: true,
          staleReason: "OE IF HTTP 503",
        },
      }),
    );
    expect(svg).toContain("збій завантаження графіка");
    expect(svg).toContain("OE IF HTTP 503");
    expect(svg).not.toContain("без відключень");
  });
});

describe("Collectors: interval parsing, outage summaries & Retry-After", () => {
  test("parseOeIfIntervals handles 23:59, midnight 00:00 end, 00:00-00:00 no-op, and sub-30m", () => {
    const slots = parseOeIfIntervals([
      { from: "00:00", to: "00:00", status: 1 }, // empty interval, must be ignored
      { from: "14:00", to: "14:15", status: 2 }, // slot 28 = maybe
      { from: "23:00", to: "23:59", status: 1 }, // slots 46 and 47 = off
    ]);
    expect(slots[0]).toBe("on");
    expect(slots[28]).toBe("maybe");
    expect(slots[29]).toBe("on");
    expect(slots[46]).toBe("off");
    expect(slots[47]).toBe("off");

    const midnightSlots = parseOeIfIntervals([{ from: "22:00", to: "00:00", status: 1 }]);
    expect(midnightSlots[43]).toBe("on");
    expect(midnightSlots[44]).toBe("off");
    expect(midnightSlots[47]).toBe("off");
  });

  test("computeOutageSummary never reports no-outages when maybe slots exist (en default & uk)", () => {
    const now = new Date("2026-10-01T10:15:00+03:00"); // slot 20
    const allMaybe: SlotState[] = Array(48).fill("maybe");
    expect(computeOutageSummary(allMaybe, now)).toBe("possible outage");
    expect(computeOutageSummary(allMaybe, now, "uk")).toBe("можливе відключення");

    const laterMaybe: SlotState[] = Array(48).fill("on");
    laterMaybe[30] = "maybe";
    expect(computeOutageSummary(laterMaybe, now)).toBe("possible outages");
    expect(computeOutageSummary(laterMaybe, now, "uk")).toBe("можливі відключення");
  });

  test("parseRetryAfterSec parses numeric and HTTP-date values within bounds", () => {
    expect(parseRetryAfterSec("120")).toBe(120);
    expect(parseRetryAfterSec("5")).toBe(30);
    expect(parseRetryAfterSec("99999")).toBe(900);
    const futureDate = new Date(Date.now() + 200_000).toUTCString();
    const parsed = parseRetryAfterSec(futureDate);
    expect(parseRetryAfterSec(futureDate)).toBeGreaterThanOrEqual(190);
    expect(parseRetryAfterSec(futureDate)).toBeLessThanOrEqual(210);
  });

  test("prykarpattia treats HTTP 200 [] as unpublished schedule, not load failure", async () => {
    const savedEnv = { ...process.env };
    const origFetch = globalThis.fetch;
    resetCollectorsStateForTests();
    process.env.OUTAGE_PROVIDER = "prykarpattia";
    process.env.OUTAGE_QUEUE = "2.2";
    delete process.env.OE_IF_ACCOUNT_NUMBER;
    const now = new Date("2026-12-24T10:30:00+02:00");

    try {
      globalThis.fetch = (async () =>
        new Response("[]", {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })) as typeof fetch;

      const ukRes = await fetchOutages(now, "uk");
      expect(ukRes.loadFailed).toBe(true);
      expect(ukRes.statusText).toBe("очікує графік");
      expect(ukRes.staleReason).toBe("Графік на 24.12.2026 ще не опубліковано");
      expect(ukRes.statusText).not.toBe("збій завантаження графіка");

      resetCollectorsStateForTests();
      const enRes = await fetchOutages(now, "en");
      expect(enRes.loadFailed).toBe(true);
      expect(enRes.statusText).toBe("waiting for schedule");
      expect(enRes.staleReason).toBe("No schedule published for 24.12.2026");

      // Explicit empty queue for today means no outages planned
      resetCollectorsStateForTests();
      globalThis.fetch = (async () =>
        new Response(JSON.stringify([{ eventDate: "24.12.2026", queues: { "2.2": [] } }]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })) as typeof fetch;
      const clearRes = await fetchOutages(now, "uk");
      expect(clearRes.loadFailed).toBe(false);
      expect(clearRes.statusText).toBe("без відключень");

      // Real HTTP 503 still reports load failure
      resetCollectorsStateForTests();
      globalThis.fetch = (async () => new Response("error", { status: 503 })) as typeof fetch;
      const errRes = await fetchOutages(now, "uk");
      expect(errRes.loadFailed).toBe(true);
      expect(errRes.statusText).toBe("збій завантаження графіка");
      expect(errRes.staleReason).toBe("OE IF HTTP 503");

      // Fallback POST /schedule-by-search supports current { current, schedule } shape
      resetCollectorsStateForTests();
      process.env.OE_IF_ACCOUNT_NUMBER = "123456";
      let calls = 0;
      globalThis.fetch = (async (input: string | URL | Request) => {
        calls += 1;
        const url = String(input);
        if (url.includes("schedule-by-queue")) {
          return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
        }
        return new Response(
          JSON.stringify({
            current: { queue: "2", subQueue: "2" },
            schedule: [
              {
                eventDate: "24.12.2026",
                queues: { "2.2": [{ from: "12:00", to: "14:00", status: 1 }] },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }) as typeof fetch;
      const searchRes = await fetchOutages(now, "uk");
      expect(calls).toBe(2);
      expect(searchRes.loadFailed).toBe(false);
      expect(searchRes.statusText).toBe("вимкнуть о 12:00");
    } finally {
      globalThis.fetch = origFetch;
      process.env = savedEnv;
      resetCollectorsStateForTests();
    }
  });
});

describe("Server: Read/Write auth separation, schema validation & Path A HTML", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    resetCollectorsStateForTests();
    process.env.DASHBOARD_KEY = "read-secret-123";
    process.env.PUSH_API_KEY = "write-secret-456";
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    resetCollectorsStateForTests();
  });

  test("rejects Kindle read-only key on POST /api/push-quotas and rejects query-param write auth", async () => {
    const validQuotaBody = JSON.stringify({
      left: {
        title: "Claude",
        icon: "claude",
        windows: [{ label: "5 год", usedPct: 20, resetsAtIso: "", windowMinutes: 300 }],
      },
    });

    const withReadKey = await handleRequest(
      new Request("http://localhost/api/push-quotas", {
        method: "POST",
        headers: { Authorization: "Bearer read-secret-123", "Content-Type": "application/json" },
        body: validQuotaBody,
      }),
    );
    expect(withReadKey.status).toBe(401);

    const withQueryKey = await handleRequest(
      new Request("http://localhost/api/push-quotas?key=write-secret-456", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: validQuotaBody,
      }),
    );
    expect(withQueryKey.status).toBe(401);

    const withWriteBearer = await handleRequest(
      new Request("http://localhost/api/push-quotas", {
        method: "POST",
        headers: { Authorization: "Bearer write-secret-456", "Content-Type": "application/json" },
        body: validQuotaBody,
      }),
    );
    expect(withWriteBearer.status).toBe(200);
  });

  test("write endpoints fail closed (503) when no keys are configured", async () => {
    delete process.env.DASHBOARD_KEY;
    delete process.env.PUSH_API_KEY;
    const res = await handleRequest(
      new Request("http://localhost/api/push-outages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      }),
    );
    expect(res.status).toBe(503);
  });

  test("validates malformed JSON and invalid schemas cleanly with HTTP 400", async () => {
    const badJson = await handleRequest(
      new Request("http://localhost/api/push-quotas", {
        method: "POST",
        headers: { Authorization: "Bearer write-secret-456", "Content-Type": "application/json" },
        body: "{not-json",
      }),
    );
    expect(badJson.status).toBe(400);

    const badQuota = await handleRequest(
      new Request("http://localhost/api/push-quotas", {
        method: "POST",
        headers: { Authorization: "Bearer write-secret-456", "Content-Type": "application/json" },
        body: JSON.stringify({ left: { title: "Claude", icon: "claude", windows: [{ label: "x", usedPct: 50, resetsAtIso: "bad", windowMinutes: 0 }] } }),
      }),
    );
    expect(badQuota.status).toBe(400);

    const badOutageSlot = await handleRequest(
      new Request("http://localhost/api/push-outages", {
        method: "POST",
        headers: { Authorization: "Bearer write-secret-456", "Content-Type": "application/json" },
        body: JSON.stringify({ queue: "2.2", halfHours: Array(48).fill("invalid") }),
      }),
    );
    expect(badOutageSlot.status).toBe(400);
  });

  test("Path A browser page serves ES3 preloader with safe bounds on NaN query params", async () => {
    const res = await handleRequest(
      new Request("http://localhost/?key=read-secret-123&w=abc&h=foo&bat=unknown"),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const html = await res.text();
    expect(html).toContain("new Image()");
    expect(html).toContain("w=600&h=800");
    expect(html).not.toContain("NaN");
    expect(html).not.toContain("=>");
  });

  test("accepts icon: 'gemini' on POST /api/push-quotas", async () => {
    const res = await handleRequest(
      new Request("http://localhost/api/push-quotas", {
        method: "POST",
        headers: { Authorization: "Bearer write-secret-456", "Content-Type": "application/json" },
        body: JSON.stringify({
          right: {
            title: "Gemini",
            icon: "gemini",
            windows: [
              { label: "5 год", usedPct: 19, resetsAtIso: "2026-11-28T23:00:00Z", windowMinutes: 300 },
              { label: "тиждень", usedPct: 20, resetsAtIso: "2026-12-03T23:00:00Z", windowMinutes: 10080 },
            ],
          },
        }),
      }),
    );
    expect(res.status).toBe(200);
  });
});

describe("Gemini (Antigravity /usage): JSON & TSV parser + sparkle icon", () => {
  test("parses agy -p /usage --output-format json (including proto3 omitted 0) and skips Argon/3p", () => {
    const jsonPayload = JSON.stringify({
      command: {
        data: {
          groups: [
            {
              displayName: "Claude and GPT models",
              buckets: [
                { bucketId: "3p-5h", remainingFraction: 0.5, resetTime: "2026-11-28T23:00:00Z" },
              ],
            },
            {
              displayName: "Gemini 4 Argon",
              buckets: [
                { bucketId: "gemini-argon-wtu-weekly", remainingFraction: 0, resetTime: "2026-12-05T10:00:00Z" },
              ],
            },
            {
              displayName: "Gemini Models",
              buckets: [
                { bucketId: "gemini-5h", remainingFraction: 0.81, resetTime: "2026-11-28T23:00:00Z" },
                { bucketId: "gemini-weekly", resetTime: "2026-12-03T10:00:00Z" }, // proto3 omitted 0 => 100% used
              ],
            },
          ],
        },
      },
    });
    const windows = parseAntigravityUsage(jsonPayload);
    expect(windows).toHaveLength(2);
    expect(windows[0]).toEqual({
      label: "5h",
      usedPct: 19,
      resetsAtIso: "2026-11-28T23:00:00Z",
      windowMinutes: 300,
    });
    expect(windows[1]).toEqual({
      label: "weekly",
      usedPct: 100,
      resetsAtIso: "2026-12-03T10:00:00Z",
      windowMinutes: 10080,
    });
  });

  test("parses agy -p /usage TSV output and renders Gemini 4-pointed sparkle icon", () => {
    const tsv = [
      "Gemini Models\tWeekly Limit Remaining\t80%\t2026-12-03T23:28:29Z",
      "Gemini Models\tFive Hour Limit Remaining\t81%\t2026-11-28T23:18:33Z",
      "Claude and GPT models\tWeekly Limit Remaining\t100%\t2026-12-05T05:16:42Z",
      "Gemini 4 Argon\tGemini 4 Argon Weekly Limit\t50%\t2026-12-05T05:16:42Z",
    ].join("\n");

    const windows = parseAntigravityUsage(tsv, "uk");
    expect(windows).toHaveLength(2);
    expect(windows[0].label).toBe("5 год");
    expect(windows[0].usedPct).toBe(19);
    expect(windows[1].label).toBe("тиждень");
    expect(windows[1].usedPct).toBe(20);

    const svg = buildDashboardSvg(
      makeSampleData({
        bottomMode: "quotas",
        rightQuota: { title: "Gemini", icon: "gemini", windows },
      }),
    );
    expect(svg).toContain("Gemini");
    expect(svg).toContain("M 0,-12 C 1,-4 4,-1 12,0");
  });
});

describe("Autonomous widgets: Forecast 3d, Air Quality & Tomorrow Outages", () => {
  test("computePowerHours and formatOutageHoursSummary count 30-min slots accurately", () => {
    const slots: SlotState[] = Array(48).fill("on");
    for (let i = 0; i < 15; i++) slots[i] = "off"; // 7.5 h without power, 16.5 h with power
    expect(computePowerHours(slots)).toEqual({ onHours: 16.5, offHours: 7.5, maybeHours: 0 });
    expect(formatOutageHoursSummary(slots)).toBe("power 16.5h · off 7.5h");
    expect(formatOutageHoursSummary(slots, "uk")).toBe("світло 16,5 год · без 7,5 год");

    const allOn: SlotState[] = Array(48).fill("on");
    expect(formatOutageHoursSummary(allOn)).toBe("24h with power");
    expect(formatOutageHoursSummary(allOn, "uk")).toBe("24 год зі світлом");
  });

  test("getKyivDateOffset handles month and year rollovers cleanly", () => {
    const dec31 = new Date("2026-12-31T23:30:00+02:00");
    const nextDay = getKyivDateOffset(dec31, 1);
    expect(nextDay.ddmmyyyy).toBe("01.01.2027");
    expect(nextDay.ddmm).toBe("01.01");
    expect(nextDay.iso).toBe("2027-01-01");
  });

  test("renders environment bottom cards (3-day forecast, sunrise/sunset, wind, EAQI, PM2.5, humidity, pressure) and tomorrow outage bar", async () => {
    const tomorrowSlots: SlotState[] = Array.from({ length: 48 }, (_, i): SlotState =>
      i >= 16 && i < 24 ? "off" : "on",
    );
    const envData = makeSampleData({
      bottomMode: "environment",
      weather: {
        tempC: -4,
        apparentTempC: -8,
        humidityPct: 81,
        pressureHpa: 1016,
        windSpeedMs: 3.6,
        sunriseHHMM: "07:51",
        sunsetHHMM: "16:23",
        description: "сніг",
        daily: [
          { dateIso: "2026-11-28", minTempC: -6, maxTempC: 0, weatherCode: 73, precipProbPct: 75 },
          { dateIso: "2026-11-29", minTempC: -3, maxTempC: 3, weatherCode: 2, precipProbPct: 20 },
          { dateIso: "2026-11-30", minTempC: -1, maxTempC: 5, weatherCode: 0, precipProbPct: 5 },
        ],
      },
      airQuality: {
        europeanAqi: 24,
        pm25: 6.2,
        pm10: 11.4,
      },
      outages: {
        queue: "2.2",
        halfHours: Array.from({ length: 48 }, (_, i): SlotState => (i >= 24 && i < 32 ? "off" : "on")),
        statusText: "вимкнуть о 12:00",
        tomorrow: {
          dateLabel: "29.11",
          halfHours: tomorrowSlots,
          statusText: formatOutageHoursSummary(tomorrowSlots, "uk"),
        },
        loadFailed: false,
      },
    });

    const svg = buildDashboardSvg(envData, 1072, 1448);
    expect(svg).toContain("Прогноз");
    expect(svg).toContain("Сьогодні");
    expect(svg).toContain("Завтра · 29.11");
    expect(svg).toContain("світло 20 год · без 4 год");
    expect(svg).toContain("Схід 07:51");
    expect(svg).toContain("Захід 16:23");
    expect(svg).toContain("3,6 м/с");
    expect(svg).toContain("Повітря");
    expect(svg).toContain("Задовільно");
    expect(svg).toContain("6,2 мкг");
    expect(svg).toContain("11,4 мкг");
    expect(svg).toContain("81%");
    expect(svg).toContain("762 мм");
    expect(svg).toContain("відчувається -8°");
    expect(svg).not.toContain("NaN");

    // Verify strict 1-channel 8-bit grayscale PNG for Kindle Voyage
    const png = await renderKindlePng(envData, 1072, 1448);
    const meta = await sharp(png).metadata();
    expect(meta.width).toBe(1072);
    expect(meta.height).toBe(1448);
    expect(Number(meta.channels)).toBe(1);
    expect(png[24]).toBe(8);
    expect(png[25]).toBe(0);
  });

  test("handles missing tomorrow schedule and cold air-quality failure honestly without NaN", () => {
    const svg = buildDashboardSvg(
      makeSampleData({
        bottomMode: "environment",
        weather: { tempC: null, description: "немає даних", staleReason: "Open-Meteo HTTP 503" },
        airQuality: { europeanAqi: null, pm25: null, pm10: null, staleReason: "AQI HTTP 503" },
        outages: {
          queue: "2.2",
          halfHours: Array(48).fill("on"),
          statusText: "без відключень",
          tomorrow: null,
          loadFailed: false,
        },
      }),
      1072,
      1448,
    );
    expect(svg).toContain("графік ще не опубліковано");
    expect(svg).toContain("Немає даних");
    expect(svg).toContain("AQI HTTP 503");
    expect(svg).not.toContain("NaN");
  });

  test("renders smaller secondary Kyiv alert pill alongside larger primary Frankivsk alert banner", () => {
    const clearSvg = buildDashboardSvg(
      makeSampleData({
        bottomMode: "environment",
        alert: { active: false, regionName: "Івано-Франківська область" },
        secondaryAlert: { active: false, regionName: "м. Київ" },
      }),
      1072,
      1448,
    );
    expect(clearSvg).toContain("Івано-Франківська обл.");
    expect(clearSvg).toContain("Київ");
    expect(clearSvg).toContain("тривоги немає");
    expect(clearSvg).toContain('width="374"');
    expect(clearSvg).toContain('width="180"');

    const kyivAlertSvg = buildDashboardSvg(
      makeSampleData({
        bottomMode: "environment",
        alert: { active: false, regionName: "Івано-Франківська область" },
        secondaryAlert: { active: true, regionName: "м. Київ", sinceText: "14:12" },
      }),
      1072,
      1448,
    );
    expect(kyivAlertSvg).toContain("КИЇВ · ТРИВОГА");
    expect(kyivAlertSvg).toContain("з 14:12");
    expect(kyivAlertSvg).toContain('fill="#1F1F1F"');

    const unknownSvg = buildDashboardSvg(
      makeSampleData({
        bottomMode: "environment",
        alert: { active: false, regionName: "Івано-Франківська область" },
        secondaryAlert: { active: null, regionName: "м. Київ", staleReason: "HTTP 503" },
      }),
      1072,
      1448,
    );
    expect(unknownSvg).toContain("невідомо");
  });

  test("computeAdaptiveRefreshSec picks 60s charging, 300s day, 900s low battery, 1800s Kyiv night", () => {
    const kyivDay = new Date("2026-12-04T14:00:00+02:00");
    const kyivNight = new Date("2026-12-04T03:00:00+02:00");

    expect(computeAdaptiveRefreshSec(kyivDay, 80, true)).toBe(60);
    expect(computeAdaptiveRefreshSec(kyivNight, 10, true)).toBe(60);
    expect(computeAdaptiveRefreshSec(kyivDay, 80, false)).toBe(300);
    expect(computeAdaptiveRefreshSec(kyivDay, 15, false)).toBe(900);
    expect(computeAdaptiveRefreshSec(kyivNight, 80, false)).toBe(1800);
  });

  test("renders refresh mode pill under clock only when on battery (>60s) and hides it when charging", () => {
    const bat5Svg = buildDashboardSvg(
      makeSampleData({
        bottomMode: "environment",
        charging: false,
        batteryPct: 72,
        refreshIntervalSec: 300,
      }),
      1072,
      1448,
    );
    expect(bat5Svg).toContain("оновлення кожні 5 хв");

    const bat30Svg = buildDashboardSvg(
      makeSampleData({
        bottomMode: "environment",
        charging: false,
        batteryPct: 60,
        refreshIntervalSec: 1800,
      }),
      1072,
      1448,
    );
    expect(bat30Svg).toContain("оновлення кожні 30 хв");

    const chargingSvg = buildDashboardSvg(
      makeSampleData({
        bottomMode: "environment",
        charging: true,
        batteryPct: 84,
        refreshIntervalSec: 60,
      }),
      1072,
      1448,
    );
    expect(chargingSvg).not.toContain("оновлення кожні");
  });
});

describe("Internationalization: English default & Ukrainian mode", () => {
  test("resolveDashboardLanguage defaults to English and parses english/ukrainian/en/uk", () => {
    const prev = process.env.DASHBOARD_LANGUAGE;
    delete process.env.DASHBOARD_LANGUAGE;
    try {
      expect(resolveDashboardLanguage()).toBe("en");
      expect(resolveDashboardLanguage("english")).toBe("en");
      expect(resolveDashboardLanguage("EN")).toBe("en");
      expect(resolveDashboardLanguage("ukrainian")).toBe("uk");
      expect(resolveDashboardLanguage("uk")).toBe("uk");
      expect(resolveDashboardLanguage("UA")).toBe("uk");

      process.env.DASHBOARD_LANGUAGE = "ukrainian";
      expect(resolveDashboardLanguage()).toBe("uk");
      process.env.DASHBOARD_LANGUAGE = "english";
      expect(resolveDashboardLanguage()).toBe("en");
    } finally {
      if (prev === undefined) delete process.env.DASHBOARD_LANGUAGE;
      else process.env.DASHBOARD_LANGUAGE = prev;
    }
  });

  test("maps English and Ukrainian region names for ubilling and display", () => {
    expect(resolveUbillingRegionKey("Kyiv")).toBe("м. Київ");
    expect(resolveUbillingRegionKey("Lviv Oblast")).toBe("Львівська область");
    expect(resolveUbillingRegionKey("Ivano-Frankivsk")).toBe("Івано-Франківська область");

    expect(formatRegionDisplayName("м. Київ", "en", false)).toBe("Kyiv");
    expect(formatRegionDisplayName("Львівська область", "en", true)).toBe("Lviv");
    expect(formatRegionDisplayName("Івано-Франківська область", "uk", true)).toBe(
      "Івано-Франківська обл.",
    );
  });

  test("renders full English dashboard by default when language is omitted", () => {
    const prev = process.env.DASHBOARD_LANGUAGE;
    delete process.env.DASHBOARD_LANGUAGE;
    try {
      const now = new Date("2026-12-06T10:15:00+02:00");
      const tomorrowSlots: SlotState[] = Array.from({ length: 48 }, (_, i): SlotState =>
        i >= 16 && i < 24 ? "off" : "on",
      );
      const svg = buildDashboardSvg(
        {
          now,
          batteryPct: 74,
          charging: false,
          refreshIntervalSec: 300,
          holidaysText: getHolidaysForDate(now),
          weather: {
            tempC: 3,
            apparentTempC: -1,
            humidityPct: 72,
            pressureHpa: 1018,
            windSpeedMs: 4.2,
            sunriseHHMM: "07:45",
            sunsetHHMM: "15:54",
            description: "partly cloudy",
            daily: [
              { dateIso: "2026-12-06", minTempC: -1, maxTempC: 4, weatherCode: 2, precipProbPct: 20 },
              { dateIso: "2026-12-07", minTempC: -2, maxTempC: 3, weatherCode: 3, precipProbPct: 10 },
              { dateIso: "2026-12-08", minTempC: -4, maxTempC: 1, weatherCode: 71, precipProbPct: 60 },
            ],
          },
          airQuality: { europeanAqi: 18, pm25: 5.4, pm10: 10.2 },
          alert: { active: false, regionName: "м. Київ" },
          secondaryAlert: { active: false, regionName: "Львівська область" },
          outages: {
            queue: "1.1",
            halfHours: Array.from({ length: 48 }, (_, i): SlotState => (i >= 24 && i < 32 ? "off" : "on")),
            statusText: computeOutageSummary(
              Array.from({ length: 48 }, (_, i): SlotState => (i >= 24 && i < 32 ? "off" : "on")),
              now,
            ),
            tomorrow: {
              dateLabel: "07.12",
              halfHours: tomorrowSlots,
              statusText: formatOutageHoursSummary(tomorrowSlots),
            },
            loadFailed: false,
          },
          bottomMode: "environment",
        },
        1072,
        1448,
      );

      expect(svg).toContain("Armed Forces Day of Ukraine");
      expect(svg).toContain("updates every 5 min");
      expect(svg).toContain("feels like -1°");
      expect(svg).toContain("No air raid alert");
      expect(svg).toContain("Kyiv");
      expect(svg).toContain("Lviv");
      expect(svg).toContain("no alert");
      expect(svg).toContain("Queue 1.1");
      expect(svg).toContain("power off at 12:00");
      expect(svg).toContain("Today · power 20h · off 4h");
      expect(svg).toContain("Tomorrow · 07.12");
      expect(svg).toContain("no power");
      expect(svg).toContain("possible outage");
      expect(svg).toContain("power on");
      expect(svg).toContain("Forecast");
      expect(svg).toContain("3 days");
      expect(svg).toContain("Sunrise 07:45");
      expect(svg).toContain("Sunset 15:54");
      expect(svg).toContain("4.2 m/s");
      expect(svg).toContain("Air Quality");
      expect(svg).toContain("Good");
      expect(svg).toContain("5.4 µg");
      expect(svg).toContain("764 mmHg");
      expect(svg).toContain("Humidity");
      expect(svg).toContain("Pressure");
      // Ensure zero Cyrillic characters leak into English UI
      expect(svg).not.toMatch(/[А-Яа-яЇїІіЄєҐґ]/);
    } finally {
      if (prev === undefined) delete process.env.DASHBOARD_LANGUAGE;
      else process.env.DASHBOARD_LANGUAGE = prev;
    }
  });
});
