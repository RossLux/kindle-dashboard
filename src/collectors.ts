import { readFile, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  formatDecimalLocalized,
  getNotableDays,
  getUiStrings,
  mapWmoCodeLocalized,
  resolveDashboardLanguage,
  resolveUbillingRegionKey,
  type DashboardLanguage,
} from "./i18n";
import type {
  AirQualityStatus,
  AlertStatus,
  ForecastDay,
  OutageSchedule,
  OutageTomorrow,
  ProviderQuota,
  QuotaWindow,
  SlotState,
  WeatherStatus,
} from "./types";

const KYIV_TZ = "Europe/Kyiv";

// --- Deterministic Europe/Kyiv time parsing without toLocaleString parsing ---
export interface KyivClock {
  year: string;
  month: string;
  day: string;
  hour: number;
  minute: number;
  weekdayIdx: number; // 0 = Sun .. 6 = Sat
}

const WEEKDAY_EN_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export function getKyivClock(date: Date): KyivClock {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: KYIV_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    weekday: "short",
    hour12: false,
  }).formatToParts(date);

  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? "";
  const rawHour = Number(get("hour") || "0");
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: rawHour === 24 ? 0 : rawHour,
    minute: Number(get("minute") || "0"),
    weekdayIdx: WEEKDAY_EN_MAP[get("weekday")] ?? 0,
  };
}

export function formatKyivHHMM(ms: number): string {
  const clk = getKyivClock(new Date(ms));
  return `${String(clk.hour).padStart(2, "0")}:${String(clk.minute).padStart(2, "0")}`;
}

export function getKyivDateKey(date: Date): string {
  const clk = getKyivClock(date);
  return `${clk.year}-${clk.month}-${clk.day}`;
}

export function getKyivDateOffset(
  date: Date,
  deltaDays: number,
): { year: string; month: string; day: string; ddmmyyyy: string; ddmm: string; iso: string } {
  const clk = getKyivClock(date);
  const shifted = new Date(
    Date.UTC(Number(clk.year), Number(clk.month) - 1, Number(clk.day) + deltaDays),
  );
  const year = String(shifted.getUTCFullYear());
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const day = String(shifted.getUTCDate()).padStart(2, "0");
  return {
    year,
    month,
    day,
    ddmmyyyy: `${day}.${month}.${year}`,
    ddmm: `${day}.${month}`,
    iso: `${year}-${month}-${day}`,
  };
}

function readEnvInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

export function isKyivNightHour(hour: number, startHour: number, endHour: number): boolean {
  if (startHour === endHour) return false;
  if (startHour < endHour) {
    return hour >= startHour && hour < endHour;
  }
  return hour >= startHour || hour < endHour;
}

export function computeAdaptiveRefreshSec(
  now: Date,
  batteryPct: number | null,
  charging: boolean,
): number {
  const usbSec = readEnvInt("USB_REFRESH_SEC", 60, 30, 3600);
  if (charging) {
    return usbSec;
  }

  const daySec = readEnvInt("BAT_DAY_REFRESH_SEC", 300, 60, 7200);
  const lowSec = readEnvInt("BAT_LOW_REFRESH_SEC", 900, 60, 7200);
  const nightSec = readEnvInt("BAT_NIGHT_REFRESH_SEC", 1800, 60, 14400);
  const nightStart = readEnvInt("NIGHT_START_HOUR", 0, 0, 23);
  const nightEnd = readEnvInt("NIGHT_END_HOUR", 7, 0, 23);
  const lowBatPct = readEnvInt("LOW_BATTERY_PCT", 15, 1, 50);

  const hour = getKyivClock(now).hour;
  if (isKyivNightHour(hour, nightStart, nightEnd)) {
    return nightSec;
  }
  if (batteryPct !== null && Number.isFinite(batteryPct) && batteryPct <= lowBatPct) {
    return lowSec;
  }
  return daySec;
}

// --- Universal Stale-While-Revalidate cache with 429 backoff ---
export class HttpRateLimitError extends Error {
  constructor(
    message: string,
    public readonly retryAfterSec?: number,
  ) {
    super(message);
    this.name = "HttpRateLimitError";
  }
}

export function parseRetryAfterSec(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;

  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && numeric > 0) {
    return Math.min(900, Math.max(30, Math.round(numeric)));
  }

  const parsedMs = Date.parse(trimmed);
  if (Number.isFinite(parsedMs)) {
    const deltaSec = Math.round((parsedMs - Date.now()) / 1000);
    if (deltaSec > 0) {
      return Math.min(900, Math.max(30, deltaSec));
    }
  }
  return undefined;
}

function assertOkOrRateLimit(res: Response, label: string): void {
  if (res.status === 429) {
    const retryAfterSec = parseRetryAfterSec(res.headers.get("retry-after"));
    throw new HttpRateLimitError(`${label} 429`, retryAfterSec);
  }
  if (!res.ok) {
    throw new Error(`${label} HTTP ${res.status}`);
  }
}

interface CacheSlot<T> {
  value?: T;
  fetchedAtMs: number;
  nextAllowedAtMs: number;
  consecutive429: number;
  lastError?: string;
  inFlight?: Promise<T>;
}

const cacheStore = new Map<string, CacheSlot<unknown>>();

async function withSwrCache<T extends { staleReason?: string }>(
  key: string,
  ttlMs: number,
  loader: () => Promise<T>,
  fallbackFactory: (reason: string) => T,
  lang: DashboardLanguage = resolveDashboardLanguage(),
): Promise<T> {
  const t = getUiStrings(lang);
  const nowMs = Date.now();
  const slot = (cacheStore.get(key) as CacheSlot<T> | undefined) ?? {
    fetchedAtMs: 0,
    nextAllowedAtMs: 0,
    consecutive429: 0,
  };
  cacheStore.set(key, slot);

  // Fresh cache or active backoff window (even on cold start)
  if (slot.value && nowMs < Math.max(slot.fetchedAtMs + ttlMs, slot.nextAllowedAtMs)) {
    if (nowMs < slot.nextAllowedAtMs && nowMs >= slot.fetchedAtMs + ttlMs) {
      const errSuffix = slot.lastError ? ` (${slot.lastError.slice(0, 22)})` : "";
      return { ...slot.value, staleReason: `${t.staleCache(formatKyivHHMM(slot.fetchedAtMs))}${errSuffix}` };
    }
    return slot.value;
  }

  if (!slot.value && nowMs < slot.nextAllowedAtMs) {
    return fallbackFactory(slot.lastError || "backoff");
  }

  if (slot.inFlight) return slot.inFlight;

  slot.inFlight = (async (): Promise<T> => {
    try {
      const fresh = await loader();
      slot.value = fresh;
      slot.fetchedAtMs = Date.now();
      slot.nextAllowedAtMs = 0;
      slot.consecutive429 = 0;
      slot.lastError = undefined;
      return fresh;
    } catch (err) {
      const failedAt = Date.now();
      if (err instanceof HttpRateLimitError) {
        slot.consecutive429 += 1;
        const expSec = Math.min(900, 180 * 2 ** (slot.consecutive429 - 1)); // 3m -> 6m -> 12m -> 15m
        const waitSec = err.retryAfterSec ?? expSec;
        slot.nextAllowedAtMs = failedAt + waitSec * 1000;
      } else {
        slot.nextAllowedAtMs = failedAt + 60_000;
      }

      const msg = err instanceof Error ? err.message : String(err);
      slot.lastError = msg;
      if (slot.value) {
        return {
          ...slot.value,
          staleReason: `${t.staleCache(formatKyivHHMM(slot.fetchedAtMs))} (${msg.slice(0, 22)})`,
        };
      }
      return fallbackFactory(msg);
    } finally {
      slot.inFlight = undefined;
    }
  })();

  return slot.inFlight;
}

export function getHolidaysForDate(
  date: Date,
  lang: DashboardLanguage = resolveDashboardLanguage(),
): string {
  const clk = getKyivClock(date);
  return getNotableDays(`${clk.month}-${clk.day}`, lang);
}

function parseOpenMeteoHHMM(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const m = raw.match(/T(\d{2}:\d{2})/);
  return m ? m[1] : undefined;
}

function asFiniteNumber(val: unknown): number | null {
  return typeof val === "number" && Number.isFinite(val) ? val : null;
}

export async function fetchWeather(
  lang: DashboardLanguage = resolveDashboardLanguage(),
): Promise<WeatherStatus> {
  const t = getUiStrings(lang);
  return withSwrCache<WeatherStatus>(
    `weather:${lang}`,
    10 * 60_000,
    async () => {
      const lat = process.env.WEATHER_LAT || "50.4501";
      const lon = process.env.WEATHER_LON || "30.5234";
      const url =
        `https://api.open-meteo.com/v1/forecast?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}` +
        `&current=temperature_2m,apparent_temperature,relative_humidity_2m,pressure_msl,wind_speed_10m,weather_code` +
        `&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,precipitation_probability_max` +
        `&wind_speed_unit=ms&forecast_days=3&timezone=Europe%2FKyiv`;
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      assertOkOrRateLimit(res, "weather");
      const data = (await res.json()) as {
        current?: {
          temperature_2m?: unknown;
          apparent_temperature?: unknown;
          relative_humidity_2m?: unknown;
          pressure_msl?: unknown;
          wind_speed_10m?: unknown;
          weather_code?: unknown;
        };
        daily?: {
          time?: unknown[];
          weather_code?: unknown[];
          temperature_2m_min?: unknown[];
          temperature_2m_max?: unknown[];
          precipitation_probability_max?: unknown[];
          sunrise?: unknown[];
          sunset?: unknown[];
        };
      };
      const rawTemp = asFiniteNumber(data.current?.temperature_2m);
      if (rawTemp === null) {
        throw new Error("weather missing temperature");
      }
      const rounded = Math.round(rawTemp);
      const code = asFiniteNumber(data.current?.weather_code) ?? 3;
      const rawApparent = asFiniteNumber(data.current?.apparent_temperature);
      const apparentTempC = rawApparent !== null ? (Math.round(rawApparent) || 0) : null;
      const rawHumidity = asFiniteNumber(data.current?.relative_humidity_2m);
      const humidityPct = rawHumidity !== null ? Math.round(Math.max(0, Math.min(100, rawHumidity))) : null;
      const rawPressure = asFiniteNumber(data.current?.pressure_msl);
      const pressureHpa = rawPressure !== null ? Math.round(rawPressure) : null;
      const rawWind = asFiniteNumber(data.current?.wind_speed_10m);
      const windSpeedMs = rawWind !== null ? Math.round(rawWind * 10) / 10 : null;

      const daily: ForecastDay[] = [];
      const times = Array.isArray(data.daily?.time) ? data.daily.time : [];
      for (let i = 0; i < Math.min(3, times.length); i++) {
        const dateIso = typeof times[i] === "string" ? (times[i] as string) : "";
        const minT = asFiniteNumber(data.daily?.temperature_2m_min?.[i]);
        const maxT = asFiniteNumber(data.daily?.temperature_2m_max?.[i]);
        if (!dateIso || minT === null || maxT === null) continue;
        const wCode = asFiniteNumber(data.daily?.weather_code?.[i]) ?? 3;
        const pProb = asFiniteNumber(data.daily?.precipitation_probability_max?.[i]);
        daily.push({
          dateIso,
          minTempC: Math.round(minT) || 0,
          maxTempC: Math.round(maxT) || 0,
          weatherCode: wCode,
          precipProbPct: pProb !== null ? Math.round(Math.max(0, Math.min(100, pProb))) : null,
        });
      }

      return {
        tempC: rounded === 0 ? 0 : rounded,
        apparentTempC,
        humidityPct,
        pressureHpa,
        windSpeedMs,
        sunriseHHMM: parseOpenMeteoHHMM(data.daily?.sunrise?.[0]),
        sunsetHHMM: parseOpenMeteoHHMM(data.daily?.sunset?.[0]),
        daily,
        description: mapWmoCodeLocalized(code, lang),
      };
    },
    (reason) => ({ tempC: null, description: t.weatherNoData, staleReason: reason }),
    lang,
  );
}

export async function fetchAirQuality(
  lang: DashboardLanguage = resolveDashboardLanguage(),
): Promise<AirQualityStatus> {
  return withSwrCache<AirQualityStatus>(
    `air-quality:${lang}`,
    15 * 60_000,
    async () => {
      const lat = process.env.WEATHER_LAT || "50.4501";
      const lon = process.env.WEATHER_LON || "30.5234";
      const url =
        `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lon)}` +
        `&current=european_aqi,pm2_5,pm10&timezone=Europe%2FKyiv`;
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      assertOkOrRateLimit(res, "air-quality");
      const data = (await res.json()) as {
        current?: {
          european_aqi?: unknown;
          pm2_5?: unknown;
          pm10?: unknown;
        };
      };
      const rawAqi = asFiniteNumber(data.current?.european_aqi);
      const rawPm25 = asFiniteNumber(data.current?.pm2_5);
      const rawPm10 = asFiniteNumber(data.current?.pm10);
      if (rawAqi === null && rawPm25 === null && rawPm10 === null) {
        throw new Error("AQI data missing");
      }
      return {
        europeanAqi: rawAqi !== null ? Math.round(Math.max(0, rawAqi)) : null,
        pm25: rawPm25 !== null ? Math.round(Math.max(0, rawPm25) * 10) / 10 : null,
        pm10: rawPm10 !== null ? Math.round(Math.max(0, rawPm10) * 10) / 10 : null,
      };
    },
    (reason) => ({ europeanAqi: null, pm25: null, pm10: null, staleReason: reason }),
    lang,
  );
}

function parseAlertSinceText(changed: unknown): string | undefined {
  if (typeof changed !== "string" || !changed.trim()) return undefined;
  const trimmed = changed.trim();
  // If an explicit timezone offset or Z is present, convert to Europe/Kyiv
  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(trimmed)) {
    const ms = Date.parse(trimmed);
    if (Number.isFinite(ms)) return formatKyivHHMM(ms);
  }
  const m = trimmed.match(/(\d{2}:\d{2})/);
  return m ? m[1] : undefined;
}

async function fetchAlertFromAlertsInUa(
  token: string,
  uid: string,
  regionName: string,
): Promise<AlertStatus> {
  const res = await fetch(
    `https://api.alerts.in.ua/v1/iot/active_air_raid_alerts/${encodeURIComponent(uid)}.json?token=${encodeURIComponent(token)}`,
    { signal: AbortSignal.timeout(6000) },
  );
  assertOkOrRateLimit(res, "alerts.in.ua");
  const flag = (await res.json()) as unknown;
  if (flag !== "A" && flag !== "P" && flag !== "N") {
    throw new Error(`alerts.in.ua невалідна відповідь`);
  }
  return { active: flag === "A" || flag === "P", regionName };
}

type UbillingStatesMap = Record<string, { alertnow?: unknown; changed?: unknown }>;

let ubillingFeedCache: {
  states?: UbillingStatesMap;
  fetchedAtMs: number;
  inFlight?: Promise<UbillingStatesMap>;
} = { fetchedAtMs: 0 };

async function fetchUbillingStatesShared(): Promise<UbillingStatesMap> {
  const nowMs = Date.now();
  if (ubillingFeedCache.states && nowMs - ubillingFeedCache.fetchedAtMs < 30_000) {
    return ubillingFeedCache.states;
  }
  if (ubillingFeedCache.inFlight) return ubillingFeedCache.inFlight;

  ubillingFeedCache.inFlight = (async (): Promise<UbillingStatesMap> => {
    try {
      const res = await fetch("https://ubilling.net.ua/aerialalerts/", {
        signal: AbortSignal.timeout(6000),
      });
      assertOkOrRateLimit(res, "ubilling");
      const body = (await res.json()) as { states?: UbillingStatesMap };
      if (!body.states || typeof body.states !== "object") {
        throw new Error("ubilling: відсутній states");
      }
      ubillingFeedCache.states = body.states;
      ubillingFeedCache.fetchedAtMs = Date.now();
      return body.states;
    } finally {
      ubillingFeedCache.inFlight = undefined;
    }
  })();

  return ubillingFeedCache.inFlight;
}

function lookupUbillingRegion(
  states: UbillingStatesMap,
  regionName: string,
): { alertnow?: unknown; changed?: unknown } | undefined {
  const ukKey = resolveUbillingRegionKey(regionName);
  if (states[ukKey]) return states[ukKey];
  if (states[regionName]) return states[regionName];
  // Only allow exact Kyiv city synonyms (never confuse with Kyiv Oblast)
  if (ukKey === "м. Київ" && states["Київ"]) return states["Київ"];
  if (ukKey === "Київ" && states["м. Київ"]) return states["м. Київ"];
  return undefined;
}

async function fetchAlertFromUbilling(regionName: string): Promise<AlertStatus> {
  const states = await fetchUbillingStatesShared();
  const state = lookupUbillingRegion(states, regionName);
  if (!state || typeof state.alertnow !== "boolean") {
    throw new Error(`region "${regionName}" not found`);
  }
  return {
    active: state.alertnow,
    regionName,
    sinceText: parseAlertSinceText(state.changed),
  };
}

async function fetchRegionAlertStatus(
  cacheKey: string,
  regionName: string,
  uid: string,
  lang: DashboardLanguage = resolveDashboardLanguage(),
): Promise<AlertStatus> {
  return withSwrCache<AlertStatus>(
    cacheKey,
    45_000,
    async () => {
      const token = process.env.ALERTS_TOKEN?.trim();
      if (token && uid) {
        try {
          return await fetchAlertFromAlertsInUa(token, uid, regionName);
        } catch (primaryErr) {
          // Fallback to public ubilling feed if alerts.in.ua fails
          try {
            return await fetchAlertFromUbilling(regionName);
          } catch (fallbackErr) {
            const pMsg = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
            const fMsg = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
            if (primaryErr instanceof HttpRateLimitError || fallbackErr instanceof HttpRateLimitError) {
              const retrySec =
                (primaryErr instanceof HttpRateLimitError ? primaryErr.retryAfterSec : undefined) ??
                (fallbackErr instanceof HttpRateLimitError ? fallbackErr.retryAfterSec : undefined);
              throw new HttpRateLimitError(`${pMsg}; ${fMsg}`, retrySec);
            }
            throw new Error(`${pMsg}; ${fMsg}`);
          }
        }
      }

      return await fetchAlertFromUbilling(regionName);
    },
    (reason) => ({ active: null, regionName, staleReason: reason }),
    lang,
  );
}

export async function fetchAlertStatus(
  lang: DashboardLanguage = resolveDashboardLanguage(),
): Promise<AlertStatus> {
  const regionName = process.env.ALERT_REGION_NAME?.trim() || "м. Київ";
  const uid = process.env.ALERT_REGION_UID?.trim() || "31";
  return fetchRegionAlertStatus(`alerts:primary:${lang}:${regionName}`, regionName, uid, lang);
}

export async function fetchSecondaryAlertStatus(
  lang: DashboardLanguage = resolveDashboardLanguage(),
): Promise<AlertStatus | null> {
  const trimmed = (process.env.ALERT_SECONDARY_REGION_NAME || "").trim();
  if (!trimmed || /^(none|off|false|-)$/i.test(trimmed)) {
    return null;
  }
  const primaryRegion = process.env.ALERT_REGION_NAME?.trim() || "м. Київ";
  if (resolveUbillingRegionKey(trimmed) === resolveUbillingRegionKey(primaryRegion)) {
    return null;
  }
  const uid = process.env.ALERT_SECONDARY_REGION_UID?.trim() || "";
  return fetchRegionAlertStatus(`alerts:secondary:${lang}:${trimmed}`, trimmed, uid, lang);
}

export function computeOutageSummary(
  halfHours: SlotState[],
  now: Date,
  lang: DashboardLanguage = resolveDashboardLanguage(),
): string {
  const t = getUiStrings(lang);
  const clk = getKyivClock(now);
  const curIdx = clk.hour * 2 + (clk.minute >= 30 ? 1 : 0);
  const current = halfHours[curIdx] ?? "on";

  const idxToTime = (idx: number): string => {
    const hh = String(Math.floor(idx / 2)).padStart(2, "0");
    const mm = idx % 2 === 0 ? "00" : "30";
    return `${hh}:${mm}`;
  };

  if (current === "off") {
    for (let i = curIdx + 1; i < 48; i++) {
      if (halfHours[i] === "on") return t.outagePowerOnAt(idxToTime(i));
    }
    return t.outageOffUntilEndOfDay;
  }

  for (let i = curIdx + 1; i < 48; i++) {
    if (halfHours[i] === "off") return t.outagePowerOffAt(idxToTime(i));
  }

  if (current === "maybe") {
    return t.outagePossibleNow;
  }
  if (halfHours.some((s) => s === "off")) {
    return t.outageNoMoreToday;
  }
  if (halfHours.some((s) => s === "maybe")) {
    return t.outagePossibleToday;
  }
  return t.outageNone;
}

let manualOutageOverride: {
  schedule: OutageSchedule;
  updatedAtMs: number;
  kyivDate: string;
} | null = null;

export function setManualOutageOverride(schedule: OutageSchedule, now = new Date()): void {
  manualOutageOverride = {
    schedule: { ...schedule, loadFailed: false },
    updatedAtMs: now.getTime(),
    kyivDate: getKyivDateKey(now),
  };
}

function parseClockMinutes(raw: string): number | null {
  if (typeof raw !== "string") return null;
  const m = raw.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const hh = Number(m[1]);
  const mm = Number(m[2]);
  if (!Number.isInteger(hh) || !Number.isInteger(mm)) return null;
  if (hh === 24 && mm === 0) return 1440;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null;
  return hh * 60 + mm;
}

export function parseOeIfIntervals(
  intervals: Array<{ from: string; to: string; status: number }>,
): SlotState[] {
  const halfHours: SlotState[] = Array(48).fill("on");
  for (const item of intervals) {
    const startMin = parseClockMinutes(item.from);
    const rawEndMin = parseClockMinutes(item.to);
    if (startMin === null || rawEndMin === null) continue;

    // If an interval ends at "00:00" after start (e.g. 22:00..00:00), treat it as end of day (1440)
    // If 00:00..00:00, skip empty interval (do not treat as a 24-hour blackout)
    const endMin = rawEndMin === 0 && startMin > 0 ? 1440 : rawEndMin;
    if (endMin <= startMin) continue;

    const startSlot = Math.floor(startMin / 30);
    const endSlot = Math.ceil(endMin / 30);
    const state: SlotState = item.status === 1 ? "off" : item.status === 2 ? "maybe" : "on";
    for (let s = Math.max(0, startSlot); s < Math.min(48, endSlot); s++) {
      halfHours[s] = state;
    }
  }
  return halfHours;
}

export function computePowerHours(halfHours: SlotState[]): {
  onHours: number;
  offHours: number;
  maybeHours: number;
} {
  let onSlots = 0;
  let offSlots = 0;
  let maybeSlots = 0;
  for (let i = 0; i < 48; i++) {
    const st = halfHours[i] ?? "on";
    if (st === "off") offSlots += 1;
    else if (st === "maybe") maybeSlots += 1;
    else onSlots += 1;
  }
  return {
    onHours: onSlots / 2,
    offHours: offSlots / 2,
    maybeHours: maybeSlots / 2,
  };
}

export function formatOutageHoursSummary(
  halfHours: SlotState[],
  lang: DashboardLanguage = resolveDashboardLanguage(),
): string {
  const t = getUiStrings(lang);
  const { onHours, offHours, maybeHours } = computePowerHours(halfHours);
  if (offHours === 0 && maybeHours === 0) {
    return t.outageHours24On;
  }
  const onStr = formatDecimalLocalized(onHours, lang);
  const offStr = formatDecimalLocalized(offHours, lang);
  const maybeStr = formatDecimalLocalized(maybeHours, lang);
  if (offHours > 0 && maybeHours > 0) {
    return t.outageHoursAll(onStr, offStr, maybeStr);
  }
  if (offHours > 0) {
    return t.outageHoursOnOff(onStr, offStr);
  }
  return t.outageHoursOnMaybe(onStr, maybeStr);
}

function parseYasnoSlots(slots: Array<{ start: number; end: number; type: string }>): SlotState[] {
  const halfHours: SlotState[] = Array(48).fill("on");
  for (const slot of slots) {
    if (!Number.isFinite(slot.start) || !Number.isFinite(slot.end)) continue;
    const sIdx = Math.floor(slot.start / 30);
    const eIdx = Math.ceil(slot.end / 30);
    const st: SlotState =
      slot.type === "DEFINITE_OUTAGE"
        ? "off"
        : slot.type === "POSSIBLE_OUTAGE"
          ? "maybe"
          : "on";
    for (let i = Math.max(0, sIdx); i < Math.min(48, eIdx); i++) halfHours[i] = st;
  }
  return halfHours;
}

export async function fetchOutages(
  now: Date,
  lang: DashboardLanguage = resolveDashboardLanguage(),
): Promise<OutageSchedule> {
  const t = getUiStrings(lang);
  const queue = process.env.OUTAGE_QUEUE || "1.1";
  const provider = (process.env.OUTAGE_PROVIDER || "yasno").toLowerCase();
  const todayKey = getKyivDateKey(now);
  const tomorrowInfo = getKyivDateOffset(now, 1);

  if (provider === "manual") {
    if (!manualOutageOverride) {
      return {
        queue,
        halfHours: Array(48).fill("maybe"),
        statusText: t.outageWaitingManual,
        loadFailed: true,
        staleReason: t.outageNoData,
      };
    }
    const isPrevDay = manualOutageOverride.kyivDate !== todayKey;
    return {
      ...manualOutageOverride.schedule,
      loadFailed: false,
      statusText: computeOutageSummary(manualOutageOverride.schedule.halfHours, now, lang),
      staleReason: isPrevDay
        ? t.staleManualDate(manualOutageOverride.kyivDate)
        : manualOutageOverride.schedule.staleReason,
    };
  }

  const cached = await withSwrCache<OutageSchedule>(
    `outages:${lang}:${provider}:${queue}:${todayKey}`,
    5 * 60_000,
    async () => {
      if (provider === "prykarpattia") {
        type OeIfDayRecord = {
          eventDate?: string;
          queues?: Record<string, Array<{ from: string; to: string; status: number }>>;
        };
        const buildOeIfScheduleResult = (
          records: OeIfDayRecord[],
          targetQueue: string,
          todayKyiv: string,
        ): OutageSchedule | null => {
          const dayRecord = records.find((d) => d.eventDate === todayKyiv);
          const queueIntervals = dayRecord?.queues?.[targetQueue];
          if (!Array.isArray(queueIntervals)) return null;
          const halfHours = parseOeIfIntervals(queueIntervals);
          const tomorrowRecord = records.find((d) => d.eventDate === tomorrowInfo.ddmmyyyy);
          const tomorrowIntervals = tomorrowRecord?.queues?.[targetQueue];
          let tomorrow: OutageTomorrow | null = null;
          if (Array.isArray(tomorrowIntervals)) {
            const tomorrowHalfHours = parseOeIfIntervals(tomorrowIntervals);
            tomorrow = {
              dateLabel: tomorrowInfo.ddmm,
              halfHours: tomorrowHalfHours,
              statusText: formatOutageHoursSummary(tomorrowHalfHours, lang),
            };
          }
          return {
            queue: targetQueue,
            halfHours,
            statusText: computeOutageSummary(halfHours, now, lang),
            tomorrow,
            loadFailed: false,
          };
        };
        const buildOeIfUnpublishedResult = (
          records: OeIfDayRecord[],
          targetQueue: string,
          todayKyiv: string,
        ): OutageSchedule => {
          if (manualOutageOverride && manualOutageOverride.kyivDate === todayKey) {
            return {
              ...manualOutageOverride.schedule,
              loadFailed: false,
              staleReason: t.staleManualCache(formatKyivHHMM(manualOutageOverride.updatedAtMs)),
            };
          }
          const tomorrowRecord = records.find((d) => d.eventDate === tomorrowInfo.ddmmyyyy);
          const tomorrowIntervals = tomorrowRecord?.queues?.[targetQueue];
          let tomorrow: OutageTomorrow | null = null;
          if (Array.isArray(tomorrowIntervals)) {
            const tomorrowHalfHours = parseOeIfIntervals(tomorrowIntervals);
            tomorrow = {
              dateLabel: tomorrowInfo.ddmm,
              halfHours: tomorrowHalfHours,
              statusText: formatOutageHoursSummary(tomorrowHalfHours, lang),
            };
          }
          return {
            queue: targetQueue,
            halfHours: Array(48).fill("maybe"),
            statusText: t.outageWaitingSchedule,
            tomorrow,
            loadFailed: true,
            staleReason: t.outageNoScheduleDate(todayKyiv),
          };
        };

        const oeHeaders = {
          Accept: "application/json",
          Origin: "https://svitlo.oe.if.ua",
          Referer: "https://svitlo.oe.if.ua/",
          "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36",
        };
        const clk = getKyivClock(now);
        const todayKyiv = `${clk.day}.${clk.month}.${clk.year}`;
        let directFailureReason = "";
        let directNoDataRecords: OeIfDayRecord[] | null = null;

        // Attempt 1: direct GET by queue
        const directRes = await fetch(
          `https://be-svitlo.oe.if.ua/schedule-by-queue?queue=${encodeURIComponent(queue)}`,
          { headers: oeHeaders, signal: AbortSignal.timeout(8000) },
        );

        if (directRes.status === 429) {
          throw new HttpRateLimitError(
            "OE IF 429",
            parseRetryAfterSec(directRes.headers.get("retry-after")),
          );
        }

        if (directRes.ok) {
          const payload = (await directRes.json()) as unknown;
          if (Array.isArray(payload)) {
            const records = payload as OeIfDayRecord[];
            const parsed = buildOeIfScheduleResult(records, queue, todayKyiv);
            if (parsed) return parsed;
            directNoDataRecords = records;
            directFailureReason = `OE IF: no data for ${todayKyiv}`;
          } else {
            directFailureReason = "OE IF: invalid payload";
          }
        } else {
          directFailureReason = `OE IF HTTP ${directRes.status}`;
        }

        // Attempt 2: fallback POST /schedule-by-search using account number (if OE_IF_ACCOUNT_NUMBER is set)
        const accountNumber = process.env.OE_IF_ACCOUNT_NUMBER?.trim();
        if (accountNumber) {
          const body = new URLSearchParams({ accountNumber, userSearchChoice: "pacc" });
          const searchRes = await fetch("https://be-svitlo.oe.if.ua/schedule-by-search", {
            method: "POST",
            headers: {
              ...oeHeaders,
              "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
            },
            body: body.toString(),
            signal: AbortSignal.timeout(8000),
          });
          assertOkOrRateLimit(searchRes, "OE IF search");
          const data = (await searchRes.json()) as {
            current?: { queue?: number | string; subQueue?: number | string };
            schedule?: OeIfDayRecord[];
            graphs?: {
              today?: { hoursList?: Array<{ from: string; to: string; status: number }> };
              tomorrow?: { hoursList?: Array<{ from: string; to: string; status: number }> };
            };
          };
          const detectedQueue =
            data.current?.queue !== undefined &&
            data.current?.subQueue !== undefined &&
            String(data.current.queue).trim() !== "" &&
            String(data.current.subQueue).trim() !== ""
              ? `${data.current.queue}.${data.current.subQueue}`
              : queue;

          // Current be-svitlo.oe.if.ua response shape: { current, schedule: [...] }
          if (Array.isArray(data.schedule)) {
            const parsed = buildOeIfScheduleResult(data.schedule, detectedQueue, todayKyiv);
            if (parsed) return parsed;
            return buildOeIfUnpublishedResult(data.schedule, detectedQueue, todayKyiv);
          }

          // Legacy fallback shape: { current, graphs: { today: { hoursList }, tomorrow } }
          const hoursList = data.graphs?.today?.hoursList;
          if (!Array.isArray(hoursList)) {
            throw new Error("OE IF search: missing schedule");
          }
          const halfHours = parseOeIfIntervals(hoursList);
          const tomorrowList = data.graphs?.tomorrow?.hoursList;
          let tomorrow: OutageTomorrow | null = null;
          if (Array.isArray(tomorrowList) && tomorrowList.length > 0) {
            const tomorrowHalfHours = parseOeIfIntervals(tomorrowList);
            tomorrow = {
              dateLabel: tomorrowInfo.ddmm,
              halfHours: tomorrowHalfHours,
              statusText: formatOutageHoursSummary(tomorrowHalfHours, lang),
            };
          }
          return {
            queue: detectedQueue,
            halfHours,
            statusText: computeOutageSummary(halfHours, now, lang),
            tomorrow,
            loadFailed: false,
          };
        }

        // HTTP 200 with a valid array that has no entry for today means no schedule is published (not a load failure)
        if (directNoDataRecords !== null) {
          return buildOeIfUnpublishedResult(directNoDataRecords, queue, todayKyiv);
        }

        throw new Error(directFailureReason || "OE IF error");
      }

      if (provider === "yasno") {
        const regionId = process.env.YASNO_REGION_ID || "25";
        const dsoId = process.env.YASNO_DSO_ID || "902";
        const url = `https://app.yasno.ua/api/blackout-service/public/shutdowns/regions/${encodeURIComponent(regionId)}/dsos/${encodeURIComponent(dsoId)}/planned-outages`;
        const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
        assertOkOrRateLimit(res, "YASNO");
        const json = (await res.json()) as Record<
          string,
          {
            today?: {
              status?: string;
              slots?: Array<{ start: number; end: number; type: string }>;
            };
            tomorrow?: {
              status?: string;
              slots?: Array<{ start: number; end: number; type: string }>;
            };
          }
        >;
        const today = json[queue]?.today;
        if (!today) throw new Error(`queue ${queue} not found`);

        if (today.status === "EmergencyShutdowns") {
          return {
            queue,
            halfHours: Array(48).fill("maybe"),
            statusText: t.outageEmergency,
            loadFailed: true,
            staleReason: t.outageEmergencyNoSchedule,
          };
        }
        if (today.status === "WaitingForSchedule") {
          return {
            queue,
            halfHours: Array(48).fill("maybe"),
            statusText: t.outageWaitingSchedule,
            loadFailed: true,
            staleReason: t.outageYasnoBuilding,
          };
        }
        if (!Array.isArray(today.slots)) {
          throw new Error(`queue ${queue}: missing slots`);
        }

        const halfHours = parseYasnoSlots(today.slots);
        const tomorrowRaw = json[queue]?.tomorrow;
        let tomorrow: OutageTomorrow | null = null;
        if (
          tomorrowRaw &&
          tomorrowRaw.status !== "WaitingForSchedule" &&
          tomorrowRaw.status !== "EmergencyShutdowns" &&
          Array.isArray(tomorrowRaw.slots)
        ) {
          const tomorrowHalfHours = parseYasnoSlots(tomorrowRaw.slots);
          tomorrow = {
            dateLabel: tomorrowInfo.ddmm,
            halfHours: tomorrowHalfHours,
            statusText: formatOutageHoursSummary(tomorrowHalfHours, lang),
          };
        }

        return {
          queue,
          halfHours,
          statusText: computeOutageSummary(halfHours, now, lang),
          tomorrow,
          loadFailed: false,
        };
      }

      throw new Error(`unknown OUTAGE_PROVIDER="${provider}"`);
    },
    (reason) => {
      if (manualOutageOverride && manualOutageOverride.kyivDate === todayKey) {
        return {
          ...manualOutageOverride.schedule,
          loadFailed: false,
          staleReason: t.staleManualCache(formatKyivHHMM(manualOutageOverride.updatedAtMs)),
        };
      }
      return {
        queue,
        halfHours: Array(48).fill("maybe"),
        statusText: t.outageLoadFailed,
        loadFailed: true,
        staleReason: reason,
      };
    },
    lang,
  );

  // Never overwrite an error status with "no outages"
  if (cached.loadFailed) {
    return cached;
  }

  // Always recompute the next power transition label relative to the current render time
  return {
    ...cached,
    statusText: computeOutageSummary(cached.halfHours, now, lang),
  };
}

// --- External quota push (from Mac / local agent) ---
let pushedQuotas: {
  left?: { quota: ProviderQuota; atMs: number };
  right?: { quota: ProviderQuota; atMs: number };
} = {};

export function updatePushedQuotas(payload: {
  left?: ProviderQuota;
  right?: ProviderQuota;
}): void {
  const nowMs = Date.now();
  if (payload.left) {
    const atMs =
      typeof payload.left.fetchedAtMs === "number" && Number.isFinite(payload.left.fetchedAtMs)
        ? Math.min(nowMs, payload.left.fetchedAtMs)
        : nowMs;
    pushedQuotas.left = { quota: payload.left, atMs };
  }
  if (payload.right) {
    const atMs =
      typeof payload.right.fetchedAtMs === "number" && Number.isFinite(payload.right.fetchedAtMs)
        ? Math.min(nowMs, payload.right.fetchedAtMs)
        : nowMs;
    pushedQuotas.right = { quota: payload.right, atMs };
  }
}

async function maybeRefreshClaudeToken(
  credPath: string,
  oauthObj: { accessToken?: string; refreshToken?: string; expiresAt?: number },
): Promise<string> {
  if (!oauthObj.accessToken) throw new Error("відсутній accessToken");
  const isExpired = oauthObj.expiresAt && Date.now() > oauthObj.expiresAt - 60_000;
  if (!isExpired || process.env.CLAUDE_AUTO_REFRESH !== "1" || !oauthObj.refreshToken) {
    return oauthObj.accessToken;
  }

  const res = await fetch("https://platform.claude.com/v1/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "claude-code/2.0.0" },
    body: JSON.stringify({
      grant_type: "refresh_token",
      refresh_token: oauthObj.refreshToken,
      client_id: "9d1c250a-e61b-44d9-88ed-5944d1962f5e",
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return oauthObj.accessToken;

  const refreshed = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };
  if (!refreshed.access_token) return oauthObj.accessToken;

  const fullRaw = JSON.parse(await readFile(credPath, "utf8")) as Record<string, unknown>;
  fullRaw.claudeAiOauth = {
    ...oauthObj,
    accessToken: refreshed.access_token,
    refreshToken: refreshed.refresh_token ?? oauthObj.refreshToken,
    expiresAt: Date.now() + (refreshed.expires_in ?? 3600) * 1000,
  };
  const tmpPath = `${credPath}.tmp.${process.pid}`;
  await writeFile(tmpPath, JSON.stringify(fullRaw, null, 2), { mode: 0o600 });
  await rename(tmpPath, credPath);
  return refreshed.access_token;
}

export async function fetchClaudeQuota(
  lang: DashboardLanguage = resolveDashboardLanguage(),
): Promise<ProviderQuota> {
  const t = getUiStrings(lang);
  if (pushedQuotas.left) {
    const ageMin = Math.max(0, Math.round((Date.now() - pushedQuotas.left.atMs) / 60_000));
    return {
      ...pushedQuotas.left.quota,
      staleReason: ageMin > 20 ? t.stalePushAgo(ageMin) : pushedQuotas.left.quota.staleReason,
    };
  }

  return withSwrCache<ProviderQuota>(
    `quota:claude:${lang}`,
    3 * 60_000,
    async () => {
      const credPath =
        process.env.CLAUDE_CREDENTIALS_PATH || join(homedir(), ".claude", ".credentials.json");
      const raw = await readFile(credPath, "utf8");
      const parsed = JSON.parse(raw) as {
        claudeAiOauth?: { accessToken?: string; refreshToken?: string; expiresAt?: number };
      };
      if (!parsed.claudeAiOauth) throw new Error("missing claudeAiOauth section");
      const token = await maybeRefreshClaudeToken(credPath, parsed.claudeAiOauth);

      const res = await fetch("https://api.anthropic.com/api/oauth/usage", {
        headers: {
          Authorization: `Bearer ${token}`,
          "anthropic-beta": "oauth-2025-04-20",
          "User-Agent": "claude-code/2.0.0",
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(8000),
      });

      assertOkOrRateLimit(res, "Anthropic");

      const usage = (await res.json()) as {
        five_hour?: { utilization: number; resets_at?: string | null };
        seven_day?: { utilization: number; resets_at?: string | null };
      };

      const windows: QuotaWindow[] = [];
      if (usage.five_hour && typeof usage.five_hour.utilization === "number") {
        windows.push({
          label: t.quotaWindow5h,
          usedPct: Math.round(usage.five_hour.utilization),
          resetsAtIso: typeof usage.five_hour.resets_at === "string" ? usage.five_hour.resets_at : "",
          windowMinutes: 300,
        });
      }
      if (usage.seven_day && typeof usage.seven_day.utilization === "number") {
        windows.push({
          label: t.quotaWindowWeekly,
          usedPct: Math.round(usage.seven_day.utilization),
          resetsAtIso: typeof usage.seven_day.resets_at === "string" ? usage.seven_day.resets_at : "",
          windowMinutes: 10080,
        });
      }
      if (windows.length === 0) {
        throw new Error("Anthropic: empty quota windows");
      }
      return { title: "Claude", icon: "claude", windows, fetchedAtMs: Date.now() };
    },
    (reason) => ({ title: "Claude", icon: "claude", windows: [], staleReason: reason }),
    lang,
  );
}

export async function fetchCodexQuota(
  lang: DashboardLanguage = resolveDashboardLanguage(),
): Promise<ProviderQuota> {
  const t = getUiStrings(lang);
  if (pushedQuotas.right) {
    const ageMin = Math.max(0, Math.round((Date.now() - pushedQuotas.right.atMs) / 60_000));
    return {
      ...pushedQuotas.right.quota,
      staleReason: ageMin > 20 ? t.stalePushAgo(ageMin) : pushedQuotas.right.quota.staleReason,
    };
  }

  return withSwrCache<ProviderQuota>(
    `quota:codex:${lang}`,
    3 * 60_000,
    async () => {
      const authPath = process.env.CODEX_AUTH_PATH || join(homedir(), ".codex", "auth.json");
      const raw = await readFile(authPath, "utf8");
      const parsed = JSON.parse(raw) as {
        tokens?: { access_token?: string; account_id?: string };
      };
      const token = parsed.tokens?.access_token;
      if (!token) throw new Error("missing tokens.access_token");

      const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        "User-Agent": "codex-cli/1.0",
      };
      if (parsed.tokens?.account_id) headers["ChatGPT-Account-Id"] = parsed.tokens.account_id;

      const res = await fetch("https://chatgpt.com/backend-api/wham/usage", {
        headers,
        signal: AbortSignal.timeout(8000),
      });
      assertOkOrRateLimit(res, "Codex");

      const data = (await res.json()) as {
        rate_limit?: {
          primary_window?: {
            used_percent: number;
            reset_at?: number;
            limit_window_seconds?: number;
          };
          secondary_window?: {
            used_percent: number;
            reset_at?: number;
            limit_window_seconds?: number;
          };
        };
      };

      const windows: QuotaWindow[] = [];
      const sec = data.rate_limit?.secondary_window;
      if (sec && typeof sec.used_percent === "number") {
        windows.push({
          label: t.quotaWindowWeekly,
          usedPct: Math.round(sec.used_percent),
          resetsAtIso:
            typeof sec.reset_at === "number" && Number.isFinite(sec.reset_at)
              ? new Date(sec.reset_at * 1000).toISOString()
              : "",
          windowMinutes: Math.max(1, Math.round((sec.limit_window_seconds || 604800) / 60)),
        });
      }
      const pri = data.rate_limit?.primary_window;
      if (pri && typeof pri.used_percent === "number" && (!sec || (pri.limit_window_seconds ?? 18000) < 86400)) {
        windows.push({
          label: t.quotaWindow5h,
          usedPct: Math.round(pri.used_percent),
          resetsAtIso:
            typeof pri.reset_at === "number" && Number.isFinite(pri.reset_at)
              ? new Date(pri.reset_at * 1000).toISOString()
              : "",
          windowMinutes: Math.max(1, Math.round((pri.limit_window_seconds || 18000) / 60)),
        });
      }
      if (windows.length === 0) {
        throw new Error("Codex: empty quota windows");
      }
      return { title: "Codex", icon: "codex", windows, fetchedAtMs: Date.now() };
    },
    (reason) => ({ title: "Codex", icon: "codex", windows: [], staleReason: reason }),
    lang,
  );
}

interface AntigravityBucket {
  bucketId?: string;
  bucket_id?: string;
  displayName?: string;
  display_name?: string;
  window?: string;
  disabled?: boolean;
  remainingFraction?: number;
  remaining_fraction?: number;
  remaining?: { remainingFraction?: number; remaining_fraction?: number };
  resetTime?: string | number;
  reset_time?: string | number;
}

interface AntigravityGroup {
  displayName?: string;
  display_name?: string;
  buckets?: AntigravityBucket[];
}

function normalizeResetIso(raw: unknown): string {
  if (typeof raw === "string" && raw.trim()) {
    return Number.isFinite(Date.parse(raw.trim())) ? raw.trim() : "";
  }
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    const ms = raw > 1e12 ? raw : raw * 1000;
    return new Date(ms).toISOString();
  }
  return "";
}

/**
 * Parses `agy -p /usage --output-format json` or TSV output from `agy -p "/usage"`
 * and returns the 5-hour + weekly Gemini Models windows (inverting remaining -> usedPct).
 */
export function parseAntigravityUsage(
  rawText: string,
  lang: DashboardLanguage = resolveDashboardLanguage(),
): QuotaWindow[] {
  const t = getUiStrings(lang);
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  let win5h: QuotaWindow | undefined;
  let winWeekly: QuotaWindow | undefined;

  // 1. Try JSON (`agy -p /usage --output-format json`)
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      const parsed = JSON.parse(trimmed) as {
        groups?: AntigravityGroup[];
        data?: { groups?: AntigravityGroup[] };
        command?: { data?: { groups?: AntigravityGroup[] } };
        windows?: QuotaWindow[];
      };

      // If the file already contains a normalized ProviderQuota ({ windows: [...] })
      if (Array.isArray(parsed.windows) && parsed.windows.length > 0) {
        return parsed.windows.slice(0, 2);
      }

      const groups =
        parsed.groups ?? parsed.data?.groups ?? parsed.command?.data?.groups ?? [];

      for (const group of groups) {
        const gName = (group.displayName || group.display_name || "").toLowerCase();
        const isArgonGroup = gName.includes("argon");
        const isThirdParty = gName.includes("claude") || gName.includes("gpt");
        if (isThirdParty) continue;

        for (const bucket of group.buckets ?? []) {
          if (bucket.disabled) continue;
          const bId = (bucket.bucketId || bucket.bucket_id || "").toLowerCase();
          const bName = (bucket.displayName || bucket.display_name || "").toLowerCase();
          const bWin = (bucket.window || "").toLowerCase();

          // Ignore 3p and standalone Argon buckets when the main Gemini Models group exists
          if (bId.startsWith("3p-") || bId.includes("argon") || isArgonGroup) continue;
          const isGemini = bId.startsWith("gemini-") || gName.includes("gemini");
          if (!isGemini) continue;

          const is5h =
            bId === "gemini-5h" ||
            bWin === "5h" ||
            bName.includes("five hour") ||
            bName.includes("5 hour") ||
            bName.includes("5-hour");
          const isWeekly =
            bId === "gemini-weekly" || bWin === "weekly" || bName.includes("week");
          if (!is5h && !isWeekly) continue;

          const resetIso = normalizeResetIso(bucket.resetTime ?? bucket.reset_time);
          const rawRem =
            bucket.remainingFraction ??
            bucket.remaining_fraction ??
            bucket.remaining?.remainingFraction ??
            bucket.remaining?.remaining_fraction;

          // proto3 JSON omits 0 (exhausted quota) when resetTime is present and !disabled
          const rem =
            typeof rawRem === "number" && Number.isFinite(rawRem)
              ? Math.max(0, Math.min(1, rawRem))
              : resetIso
                ? 0
                : null;
          if (rem === null) continue;

          const usedPct = Math.round((1 - rem) * 100);
          if (is5h && !win5h) {
            win5h = { label: t.quotaWindow5h, usedPct, resetsAtIso: resetIso, windowMinutes: 300 };
          } else if (isWeekly && !winWeekly) {
            winWeekly = { label: t.quotaWindowWeekly, usedPct, resetsAtIso: resetIso, windowMinutes: 10080 };
          }
        }
      }
    } catch {
      // Fall through to the TSV parser below
    }
  }

  // 2. Fallback: TSV output (`agy -p "/usage"`)
  if (!win5h && !winWeekly) {
    for (const rawLine of trimmed.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const cols = line.split("\t").map((c) => c.trim());
      if (cols.length < 3) continue;
      const [groupRaw, labelRaw, pctRaw, resetRaw] = cols;
      const g = groupRaw.toLowerCase();
      const l = labelRaw.toLowerCase();
      if (!g.includes("gemini") || g.includes("argon")) continue;

      const pctMatch = /(-?\d+(?:\.\d+)?)\s*%/.exec(pctRaw || "");
      if (!pctMatch) continue;
      const remPct = Math.max(0, Math.min(100, Number(pctMatch[1])));
      const usedPct = Math.round(100 - remPct);
      const resetIso = normalizeResetIso(resetRaw);

      const is5h = l.includes("five hour") || l.includes("5 hour") || l.includes("5-hour");
      const isWeekly = l.includes("week");
      if (is5h && !win5h) {
        win5h = { label: t.quotaWindow5h, usedPct, resetsAtIso: resetIso, windowMinutes: 300 };
      } else if (isWeekly && !winWeekly) {
        winWeekly = { label: t.quotaWindowWeekly, usedPct, resetsAtIso: resetIso, windowMinutes: 10080 };
      }
    }
  }

  const result: QuotaWindow[] = [];
  if (win5h) result.push(win5h);
  if (winWeekly) result.push(winWeekly);
  return result;
}

export async function fetchGeminiQuota(
  lang: DashboardLanguage = resolveDashboardLanguage(),
): Promise<ProviderQuota> {
  const t = getUiStrings(lang);
  if (pushedQuotas.right) {
    const ageMin = Math.max(0, Math.round((Date.now() - pushedQuotas.right.atMs) / 60_000));
    const snapshotTag =
      ageMin > 30 ? t.staleSnapshot(formatKyivHHMM(pushedQuotas.right.atMs)) : pushedQuotas.right.quota.staleReason;
    return {
      ...pushedQuotas.right.quota,
      staleReason: snapshotTag,
    };
  }

  // Read local snapshot file (updated manually by the user via `agy -p /usage` — no auto-polling)
  const filePath =
    process.env.GEMINI_USAGE_FILE?.trim() ||
    join(homedir(), ".cache", "kindle-dash", "gemini-usage.json");

  try {
    const [raw, st] = await Promise.all([readFile(filePath, "utf8"), stat(filePath)]);
    const windows = parseAntigravityUsage(raw, lang);
    if (windows.length === 0) {
      return {
        title: "Gemini",
        icon: "gemini",
        windows: [],
        staleReason: t.geminiInvalidSnapshot,
      };
    }
    const ageMin = Math.max(0, Math.round((Date.now() - st.mtimeMs) / 60_000));
    return {
      title: "Gemini",
      icon: "gemini",
      windows,
      fetchedAtMs: st.mtimeMs,
      staleReason: ageMin > 30 ? t.staleSnapshot(formatKyivHHMM(st.mtimeMs)) : undefined,
    };
  } catch {
    return {
      title: "Gemini",
      icon: "gemini",
      windows: [],
      staleReason: t.geminiUpdateHint,
    };
  }
}

export async function fetchRightQuota(
  lang: DashboardLanguage = resolveDashboardLanguage(),
): Promise<ProviderQuota> {
  const provider = (process.env.RIGHT_QUOTA_PROVIDER || "gemini").trim().toLowerCase();
  if (provider === "codex") {
    return fetchCodexQuota(lang);
  }
  return fetchGeminiQuota(lang);
}

export function resetCollectorsStateForTests(): void {
  cacheStore.clear();
  ubillingFeedCache = { fetchedAtMs: 0 };
  manualOutageOverride = null;
  pushedQuotas = {};
}
