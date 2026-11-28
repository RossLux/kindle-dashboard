import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ProviderQuota, QuotaWindow } from "../src/types";

const DASH_SERVER_URL = (process.env.DASH_SERVER_URL || "https://your-server.example.com").replace(
  /\/+$/,
  "",
);
const DASHBOARD_KEY = process.env.DASHBOARD_KEY || "";
const STATE_PATH = join(homedir(), ".cache", "kindle-dash", "mac-push-state.json");

interface LocalState {
  claudeBackoffUntilMs?: number;
  claudeLast?: ProviderQuota;
  codexBackoffUntilMs?: number;
  codexLast?: ProviderQuota;
}

async function loadState(): Promise<LocalState> {
  try {
    return JSON.parse(await readFile(STATE_PATH, "utf8")) as LocalState;
  } catch {
    return {};
  }
}

async function saveState(state: LocalState): Promise<void> {
  await mkdir(dirname(STATE_PATH), { recursive: true });
  await writeFile(STATE_PATH, JSON.stringify(state, null, 2), { mode: 0o600 });
}

async function readClaudeAccessToken(): Promise<string> {
  if (process.env.CLAUDE_OAUTH_TOKEN?.trim()) {
    return process.env.CLAUDE_OAUTH_TOKEN.trim();
  }

  const filePath =
    process.env.CLAUDE_CREDENTIALS_PATH || join(homedir(), ".claude", ".credentials.json");
  const raw = JSON.parse(await readFile(filePath, "utf8")) as {
    claudeAiOauth?: { accessToken?: string };
  };
  if (!raw.claudeAiOauth?.accessToken) {
    throw new Error(
      "Claude OAuth accessToken не знайдено у CLAUDE_OAUTH_TOKEN або ~/.claude/.credentials.json",
    );
  }
  return raw.claudeAiOauth.accessToken;
}

async function pollClaude(state: LocalState): Promise<ProviderQuota | undefined> {
  if (state.claudeBackoffUntilMs && Date.now() < state.claudeBackoffUntilMs) {
    return state.claudeLast;
  }

  try {
    const token = await readClaudeAccessToken();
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
      const retrySec = Math.max(300, Number(res.headers.get("retry-after") || "300"));
      state.claudeBackoffUntilMs = Date.now() + retrySec * 1000;
      return state.claudeLast;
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

    const quota: ProviderQuota = { title: "Claude", icon: "claude", windows };
    state.claudeLast = quota;
    state.claudeBackoffUntilMs = undefined;
    return quota;
  } catch (err) {
    console.error("[push-from-mac] Claude error:", err instanceof Error ? err.message : err);
    return state.claudeLast;
  }
}

async function pollCodex(state: LocalState): Promise<ProviderQuota | undefined> {
  if (state.codexBackoffUntilMs && Date.now() < state.codexBackoffUntilMs) {
    return state.codexLast;
  }

  try {
    const authPath = process.env.CODEX_AUTH_PATH || join(homedir(), ".codex", "auth.json");
    const parsed = JSON.parse(await readFile(authPath, "utf8")) as {
      tokens?: { access_token?: string; account_id?: string };
    };
    const token = parsed.tokens?.access_token;
    if (!token) return state.codexLast;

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
      const retrySec = Math.max(300, Number(res.headers.get("retry-after") || "300"));
      state.codexBackoffUntilMs = Date.now() + retrySec * 1000;
      return state.codexLast;
    }
    if (!res.ok) throw new Error(`Codex HTTP ${res.status}`);

    const data = (await res.json()) as {
      rate_limit?: {
        primary_window?: { used_percent: number; reset_at: number; limit_window_seconds: number };
        secondary_window?: { used_percent: number; reset_at: number; limit_window_seconds: number };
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

    const quota: ProviderQuota = { title: "Codex", icon: "codex", windows };
    state.codexLast = quota;
    state.codexBackoffUntilMs = undefined;
    return quota;
  } catch (err) {
    console.error("[push-from-mac] Codex error:", err instanceof Error ? err.message : err);
    return state.codexLast;
  }
}

async function main(): Promise<void> {
  if (!DASHBOARD_KEY) {
    throw new Error("Задайте змінну середовища DASHBOARD_KEY");
  }

  const state = await loadState();
  const [left, right] = await Promise.all([pollClaude(state), pollCodex(state)]);
  await saveState(state);

  if (!left && !right) {
    console.warn("[push-from-mac] Немає даних для відправки");
    return;
  }

  const res = await fetch(`${DASH_SERVER_URL}/api/push-quotas`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${DASHBOARD_KEY}`,
    },
    body: JSON.stringify({ left, right }),
    signal: AbortSignal.timeout(8000),
  });

  if (!res.ok) {
    throw new Error(`Помилка пушу на сервер: HTTP ${res.status}`);
  }
  console.log("[push-from-mac] Квоти успішно оновлено");
}

main().catch((err) => {
  console.error("[push-from-mac] Fatal:", err instanceof Error ? err.message : err);
  process.exit(1);
});
