import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  AlertStatus,
  OutageSchedule,
  ProviderQuota,
  QuotaWindow,
  SlotState,
  WeatherStatus,
} from "./types";

const KYIV_TZ = "Europe/Kyiv";

// --- Детермінований розбір часу в Europe/Kyiv без toLocaleString-парсингу ---
export interface KyivClock {
  year: string;
  month: string;
  day: string;
  hour: number;
  minute: number;
  weekdayIdx: number; // 0 = нд .. 6 = сб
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

// --- Універсальний Stale-While-Revalidate кеш з Backoff для 429 ---
class HttpRateLimitError extends Error {
  constructor(
    message: string,
    public readonly retryAfterSec?: number,
  ) {
    super(message);
    this.name = "HttpRateLimitError";
  }
}

interface CacheSlot<T> {
  value?: T;
  fetchedAtMs: number;
  nextAllowedAtMs: number;
  consecutive429: number;
  inFlight?: Promise<T>;
}

const cacheStore = new Map<string, CacheSlot<unknown>>();

async function withSwrCache<T extends { staleReason?: string }>(
  key: string,
  ttlMs: number,
  loader: () => Promise<T>,
  fallbackFactory: (reason: string) => T,
): Promise<T> {
  const nowMs = Date.now();
  const slot = (cacheStore.get(key) as CacheSlot<T> | undefined) ?? {
    fetchedAtMs: 0,
    nextAllowedAtMs: 0,
    consecutive429: 0,
  };
  cacheStore.set(key, slot);

  // Свіжий кеш або активне вікно backoff
  if (slot.value && nowMs < Math.max(slot.fetchedAtMs + ttlMs, slot.nextAllowedAtMs)) {
    if (nowMs < slot.nextAllowedAtMs && nowMs >= slot.fetchedAtMs + ttlMs) {
      return { ...slot.value, staleReason: `кеш ${formatKyivHHMM(slot.fetchedAtMs)}` };
    }
    return slot.value;
  }

  if (slot.inFlight) return slot.inFlight;

  slot.inFlight = (async (): Promise<T> => {
    try {
      const fresh = await loader();
      slot.value = fresh;
      slot.fetchedAtMs = Date.now();
      slot.nextAllowedAtMs = 0;
      slot.consecutive429 = 0;
      return fresh;
    } catch (err) {
      const failedAt = Date.now();
      if (err instanceof HttpRateLimitError) {
        slot.consecutive429 += 1;
        const expSec = Math.min(900, 180 * 2 ** (slot.consecutive429 - 1)); // 3m -> 6m -> 12m -> 15m
        const waitSec =
          err.retryAfterSec && err.retryAfterSec > 30 ? err.retryAfterSec : expSec;
        slot.nextAllowedAtMs = failedAt + waitSec * 1000;
      } else {
        slot.nextAllowedAtMs = failedAt + 60_000;
      }

      const msg = err instanceof Error ? err.message : String(err);
      if (slot.value) {
        return {
          ...slot.value,
          staleReason: `кеш ${formatKyivHHMM(slot.fetchedAtMs)} (${msg.slice(0, 22)})`,
        };
      }
      return fallbackFactory(msg);
    } finally {
      slot.inFlight = undefined;
    }
  })();

  return slot.inFlight;
}

// --- Словник пам'ятних дат (MM-DD) ---
const UA_DAYS: Record<string, string[]> = {
  "01-22": ["День Соборності України"],
  "02-20": ["День Героїв Небесної Сотні"],
  "03-09": ["День народження Тараса Шевченка"],
  "05-08": ["День пам'яті та перемоги над нацизмом"],
  "05-15": ["Всесвітній день вишиванки", "Міжнародний день сім'ї"],
  "06-28": ["День Конституції України"],
  "07-15": ["День Української Державності"],
  "08-23": ["День Державного Прапора України"],
  "08-24": ["День Незалежності України"],
  "10-01": ["День захисників і захисниць України", "День українського козацтва"],
  "10-27": ["День української писемності та мови"],
  "11-09": ["Всеукраїнський день працівників культури"],
  "11-10": ["Всесвітній день науки", "Всесвітній день молоді"],
  "11-11": ["День пам'яті загиблих у Першій світовій війні"],
  "11-17": ["Міжнародний день студентів"],
  "11-21": ["День Гідності та Свободи"],
  "12-06": ["День Збройних Сил України", "День Святого Миколая"],
  "12-25": ["Різдво Христове"],
};

export function getHolidaysForDate(date: Date): string {
  const clk = getKyivClock(date);
  const items = UA_DAYS[`${clk.month}-${clk.day}`];
  return items ? items.join(" · ") : "";
}

function mapWmoCode(code: number): string {
  if (code === 0) return "ясно";
  if (code === 1) return "переважно ясно";
  if (code === 2) return "мінлива хмарність";
  if (code === 3) return "хмарно";
  if (code === 45 || code === 48) return "туман";
  if (code >= 51 && code <= 57) return "мряка";
  if (code >= 61 && code <= 67) return "дощ";
  if (code >= 71 && code <= 77) return "сніг";
  if (code >= 80 && code <= 82) return "злива";
  if (code >= 85 && code <= 86) return "снігопад";
  if (code >= 95) return "гроза";
  return "хмарно";
}

export async function fetchWeather(): Promise<WeatherStatus> {
  return withSwrCache<WeatherStatus>(
    "weather",
    10 * 60_000,
    async () => {
      const lat = process.env.WEATHER_LAT || "48.4483";
      const lon = process.env.WEATHER_LON || "24.5531";
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code&timezone=Europe%2FKyiv`;
      const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as {
        current?: { temperature_2m?: number; weather_code?: number };
      };
      return {
        tempC: Math.round(data.current?.temperature_2m ?? 0),
        description: mapWmoCode(data.current?.weather_code ?? 3),
      };
    },
    (reason) => ({ tempC: 0, description: "немає даних", staleReason: `погода: ${reason}` }),
  );
}

export async function fetchAlertStatus(): Promise<AlertStatus> {
  const regionName = process.env.ALERT_REGION_NAME || "Івано-Франківська область";
  return withSwrCache<AlertStatus>(
    "alerts",
    45_000,
    async () => {
      const token = process.env.ALERTS_TOKEN?.trim();
      if (token) {
        const uid = process.env.ALERT_REGION_UID || "13";
        const res = await fetch(
          `https://api.alerts.in.ua/v1/iot/active_air_raid_alerts/${uid}.json?token=${encodeURIComponent(token)}`,
          { signal: AbortSignal.timeout(6000) },
        );
        if (!res.ok) throw new Error(`alerts HTTP ${res.status}`);
        const flag = (await res.json()) as string;
        return { active: flag === "A" || flag === "P", regionName };
      }

      const res = await fetch("https://ubilling.net.ua/aerialalerts/", {
        signal: AbortSignal.timeout(6000),
      });
      if (!res.ok) throw new Error(`ubilling HTTP ${res.status}`);
      const body = (await res.json()) as {
        states?: Record<string, { alertnow?: boolean; changed?: string }>;
      };
      const state = body.states?.[regionName];
      if (!state) throw new Error(`регіон "${regionName}" не знайдено`);
      return {
        active: Boolean(state.alertnow),
        regionName,
        sinceText: state.changed ? state.changed.slice(11, 16) : undefined,
      };
    },
    (reason) => ({ active: false, regionName, staleReason: reason }),
  );
}

export function computeOutageSummary(halfHours: SlotState[], now: Date): string {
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
      if (halfHours[i] === "on") return `увімкнуть о ${idxToTime(i)}`;
    }
    return "вимкнено до кінця доби";
  }
  for (let i = curIdx + 1; i < 48; i++) {
    if (halfHours[i] === "off") return `вимкнуть о ${idxToTime(i)}`;
  }
  return halfHours.some((s) => s === "off") ? "відключень більше немає" : "без відключень";
}

let manualOutageOverride: { schedule: OutageSchedule; updatedAtMs: number } | null = null;

export function setManualOutageOverride(schedule: OutageSchedule): void {
  manualOutageOverride = { schedule, updatedAtMs: Date.now() };
}

function parseOeIfIntervals(
  intervals: Array<{ from: string; to: string; status: number }>,
): SlotState[] {
  const halfHours: SlotState[] = Array(48).fill("on");
  for (const item of intervals) {
    const [fh, fm] = item.from.split(":").map(Number);
    const [th, tm] = item.to.split(":").map(Number);
    const startSlot = fh * 2 + (fm >= 30 ? 1 : 0);
    const endSlot = th === 0 && tm === 0 ? 48 : th * 2 + (tm >= 30 ? 1 : 0);
    const state: SlotState = item.status === 1 ? "off" : item.status === 2 ? "maybe" : "on";
    for (let s = Math.max(0, startSlot); s < Math.min(48, endSlot); s++) {
      halfHours[s] = state;
    }
  }
  return halfHours;
}

export async function fetchOutages(now: Date): Promise<OutageSchedule> {
  const queue = process.env.OUTAGE_QUEUE || "2.2";
  const provider = (process.env.OUTAGE_PROVIDER || "prykarpattia").toLowerCase();

  if (provider === "manual" && manualOutageOverride) {
    return {
      ...manualOutageOverride.schedule,
      statusText: computeOutageSummary(manualOutageOverride.schedule.halfHours, now),
    };
  }

  const cached = await withSwrCache<OutageSchedule>(
    `outages:${provider}:${queue}`,
    5 * 60_000,
    async () => {
      if (provider === "prykarpattia") {
        const oeHeaders = {
          Accept: "application/json",
          Origin: "https://svitlo.oe.if.ua",
          Referer: "https://svitlo.oe.if.ua/",
          "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36",
        };
        const clk = getKyivClock(now);
        const todayKyiv = `${clk.day}.${clk.month}.${clk.year}`;

        // Спроба 1: прямий GET за чергою
        const directRes = await fetch(
          `https://be-svitlo.oe.if.ua/schedule-by-queue?queue=${encodeURIComponent(queue)}`,
          { headers: oeHeaders, signal: AbortSignal.timeout(8000) },
        );

        if (directRes.ok) {
          const payload = (await directRes.json()) as Array<{
            eventDate?: string;
            queues?: Record<string, Array<{ from: string; to: string; status: number }>>;
          }>;
          const dayRecord = payload.find((d) => d.eventDate === todayKyiv) ?? payload[0];
          const halfHours = parseOeIfIntervals(dayRecord?.queues?.[queue] ?? []);
          return { queue, halfHours, statusText: computeOutageSummary(halfHours, now) };
        }

        // Спроба 2: резервний POST /schedule-by-search за особовим рахунком (якщо задано OE_IF_ACCOUNT_NUMBER)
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
          if (!searchRes.ok) throw new Error(`OE IF search HTTP ${searchRes.status}`);
          const data = (await searchRes.json()) as {
            current?: { queue?: number; subQueue?: number };
            graphs?: {
              today?: { hoursList?: Array<{ from: string; to: string; status: number }> };
            };
          };
          const detectedQueue =
            data.current?.queue && data.current?.subQueue
              ? `${data.current.queue}.${data.current.subQueue}`
              : queue;
          const halfHours = parseOeIfIntervals(data.graphs?.today?.hoursList ?? []);
          return {
            queue: detectedQueue,
            halfHours,
            statusText: computeOutageSummary(halfHours, now),
          };
        }

        throw new Error(`OE IF HTTP ${directRes.status}`);
      }

      if (provider === "yasno") {
        const regionId = process.env.YASNO_REGION_ID || "25";
        const dsoId = process.env.YASNO_DSO_ID || "902";
        const url = `https://app.yasno.ua/api/blackout-service/public/shutdowns/regions/${regionId}/dsos/${dsoId}/planned-outages`;
        const res = await fetch(url, { signal: AbortSignal.timeout(8000) });
        if (!res.ok) throw new Error(`YASNO HTTP ${res.status}`);
        const json = (await res.json()) as Record<
          string,
          { today?: { slots?: Array<{ start: number; end: number; type: string }> } }
        >;
        const slots = json[queue]?.today?.slots;
        if (!slots) throw new Error(`чергу ${queue} не знайдено`);
        const halfHours: SlotState[] = Array(48).fill("on");
        for (const slot of slots) {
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
        return { queue, halfHours, statusText: computeOutageSummary(halfHours, now) };
      }

      throw new Error(`невідомий OUTAGE_PROVIDER="${provider}"`);
    },
    (reason) => {
      if (manualOutageOverride) {
        return {
          ...manualOutageOverride.schedule,
          staleReason: `ручний кеш ${formatKyivHHMM(manualOutageOverride.updatedAtMs)}`,
        };
      }
      return {
        queue,
        halfHours: Array(48).fill("maybe"),
        statusText: "збій завантаження графіка",
        staleReason: reason,
      };
    },
  );

  // Завжди перераховуємо підпис "вимкнуть / увімкнуть" відносно поточного часу рендеру
  return {
    ...cached,
    statusText: cached.staleReason?.startsWith("збій")
      ? cached.statusText
      : computeOutageSummary(cached.halfHours, now),
  };
}

// --- Зовнішній пуш квот (з Mac / локального агента) ---
let pushedQuotas: {
  left?: { quota: ProviderQuota; atMs: number };
  right?: { quota: ProviderQuota; atMs: number };
} = {};

export function updatePushedQuotas(payload: {
  left?: ProviderQuota;
  right?: ProviderQuota;
}): void {
  const nowMs = Date.now();
  if (payload.left) pushedQuotas.left = { quota: payload.left, atMs: nowMs };
  if (payload.right) pushedQuotas.right = { quota: payload.right, atMs: nowMs };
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
  await writeFile(credPath, JSON.stringify(fullRaw, null, 2), { mode: 0o600 });
  return refreshed.access_token;
}

export async function fetchClaudeQuota(): Promise<ProviderQuota> {
  if (pushedQuotas.left) {
    const ageMin = Math.round((Date.now() - pushedQuotas.left.atMs) / 60_000);
    return {
      ...pushedQuotas.left.quota,
      staleReason: ageMin > 20 ? `пуш ${ageMin} хв тому` : pushedQuotas.left.quota.staleReason,
    };
  }

  return withSwrCache<ProviderQuota>(
    "quota:claude",
    3 * 60_000,
    async () => {
      const home = process.env.HOME || "/root";
      const credPath =
        process.env.CLAUDE_CREDENTIALS_PATH || join(home, ".claude", ".credentials.json");
      const raw = await readFile(credPath, "utf8");
      const parsed = JSON.parse(raw) as {
        claudeAiOauth?: { accessToken?: string; refreshToken?: string; expiresAt?: number };
      };
      if (!parsed.claudeAiOauth) throw new Error("немає секції claudeAiOauth");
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

      if (res.status === 429) {
        const retryHeader = Number(res.headers.get("retry-after") || "0");
        throw new HttpRateLimitError("429 rate limit", retryHeader || undefined);
      }
      if (!res.ok) throw new Error(`Anthropic HTTP ${res.status}`);

      const usage = (await res.json()) as {
        five_hour?: { utilization: number; resets_at: string };
        seven_day?: { utilization: number; resets_at: string };
      };

      const windows: QuotaWindow[] = [];
      if (usage.five_hour) {
        windows.push({
          label: "5 год",
          usedPct: Math.round(usage.five_hour.utilization),
          resetsAtIso: usage.five_hour.resets_at,
          windowMinutes: 300,
        });
      }
      if (usage.seven_day) {
        windows.push({
          label: "тиждень",
          usedPct: Math.round(usage.seven_day.utilization),
          resetsAtIso: usage.seven_day.resets_at,
          windowMinutes: 10080,
        });
      }
      return { title: "Claude", icon: "claude", windows };
    },
    (reason) => ({ title: "Claude", icon: "claude", windows: [], staleReason: reason }),
  );
}

export async function fetchCodexQuota(): Promise<ProviderQuota> {
  if (pushedQuotas.right) {
    const ageMin = Math.round((Date.now() - pushedQuotas.right.atMs) / 60_000);
    return {
      ...pushedQuotas.right.quota,
      staleReason: ageMin > 20 ? `пуш ${ageMin} хв тому` : pushedQuotas.right.quota.staleReason,
    };
  }

  return withSwrCache<ProviderQuota>(
    "quota:codex",
    3 * 60_000,
    async () => {
      const home = process.env.HOME || "/root";
      const authPath = process.env.CODEX_AUTH_PATH || join(home, ".codex", "auth.json");
      const raw = await readFile(authPath, "utf8");
      const parsed = JSON.parse(raw) as {
        tokens?: { access_token?: string; account_id?: string };
      };
      const token = parsed.tokens?.access_token;
      if (!token) throw new Error("відсутній tokens.access_token");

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
      if (res.status === 429) {
        const retryHeader = Number(res.headers.get("retry-after") || "0");
        throw new HttpRateLimitError("429 rate limit", retryHeader || undefined);
      }
      if (!res.ok) throw new Error(`Codex HTTP ${res.status}`);

      const data = (await res.json()) as {
        rate_limit?: {
          primary_window?: {
            used_percent: number;
            reset_at: number;
            limit_window_seconds: number;
          };
          secondary_window?: {
            used_percent: number;
            reset_at: number;
            limit_window_seconds: number;
          };
        };
      };

      const windows: QuotaWindow[] = [];
      const sec = data.rate_limit?.secondary_window;
      if (sec) {
        windows.push({
          label: "тиждень",
          usedPct: Math.round(sec.used_percent),
          resetsAtIso: new Date(sec.reset_at * 1000).toISOString(),
          windowMinutes: Math.round((sec.limit_window_seconds || 604800) / 60),
        });
      }
      const pri = data.rate_limit?.primary_window;
      if (pri && (!sec || pri.limit_window_seconds < 86400)) {
        windows.push({
          label: "5 год",
          usedPct: Math.round(pri.used_percent),
          resetsAtIso: new Date(pri.reset_at * 1000).toISOString(),
          windowMinutes: Math.round((pri.limit_window_seconds || 18000) / 60),
        });
      }
      return { title: "Codex", icon: "codex", windows };
    },
    (reason) => ({ title: "Codex", icon: "codex", windows: [], staleReason: reason }),
  );
}
