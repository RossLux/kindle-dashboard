import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ProviderQuota, QuotaWindow } from "./types";

export class HttpRateLimitError extends Error {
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

export async function withSwrCache<T extends { staleReason?: string }>(
  key: string,
  ttlMs: number,
  formatHHMM: (ms: number) => string,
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

  if (slot.value && nowMs < Math.max(slot.fetchedAtMs + ttlMs, slot.nextAllowedAtMs)) {
    if (nowMs < slot.nextAllowedAtMs && nowMs >= slot.fetchedAtMs + ttlMs) {
      return { ...slot.value, staleReason: `кеш ${formatHHMM(slot.fetchedAtMs)}` };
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
        const expSec = Math.min(900, 180 * 2 ** (slot.consecutive429 - 1));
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
          staleReason: `кеш ${formatHHMM(slot.fetchedAtMs)} (${msg.slice(0, 22)})`,
        };
      }
      return fallbackFactory(msg);
    } finally {
      slot.inFlight = undefined;
    }
  })();

  return slot.inFlight;
}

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

export async function fetchClaudeQuota(formatHHMM: (ms: number) => string): Promise<ProviderQuota> {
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
    formatHHMM,
    async () => {
      const credPath =
        process.env.CLAUDE_CREDENTIALS_PATH || join(homedir(), ".claude", ".credentials.json");
      const raw = await readFile(credPath, "utf8");
      const parsed = JSON.parse(raw) as {
        claudeAiOauth?: { accessToken?: string };
      };
      const token = parsed.claudeAiOauth?.accessToken;
      if (!token) throw new Error("відсутній claudeAiOauth.accessToken");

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

export async function fetchCodexQuota(formatHHMM: (ms: number) => string): Promise<ProviderQuota> {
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
    formatHHMM,
    async () => {
      const authPath = process.env.CODEX_AUTH_PATH || join(homedir(), ".codex", "auth.json");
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
