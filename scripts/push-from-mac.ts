import { mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { getUiStrings, resolveDashboardLanguage } from "../src/i18n";
import type { ProviderQuota, QuotaWindow } from "../src/types";

const UI = getUiStrings(resolveDashboardLanguage());
const DASH_SERVER_URL = (process.env.DASH_SERVER_URL || "https://your-server.example.com").replace(
  /\/+$/,
  "",
);
const PUSH_TOKEN = (process.env.PUSH_API_KEY || process.env.DASHBOARD_KEY || "").trim();
const STATE_PATH = join(homedir(), ".cache", "kindle-dash", "mac-push-state.json");

interface LocalState {
  claudeBackoffUntilMs?: number;
  codexBackoffUntilMs?: number;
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

function decodeKeychainSecret(raw: string): string {
  const trimmed = raw.trim();
  // macOS `security -w` sometimes returns a hex string (for non-ASCII or multiline secrets)
  if (/^[0-9a-fA-F]+$/.test(trimmed) && trimmed.length >= 4 && trimmed.length % 2 === 0) {
    try {
      const decoded = Buffer.from(trimmed, "hex").toString("utf8");
      if (decoded.trim().startsWith("{")) return decoded.trim();
    } catch {
      // ignore
    }
  }
  return trimmed;
}

async function readMacKeychainPassword(service: string): Promise<string | null> {
  if (process.platform !== "darwin") return null;
  try {
    const proc = Bun.spawn(["/usr/bin/security", "find-generic-password", "-s", service, "-w"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      proc.exited,
    ]);
    if (exitCode !== 0 || !stdout.trim()) return null;
    return decodeKeychainSecret(stdout);
  } catch {
    return null;
  }
}

function extractClaudeTokenFromJson(rawJson: string): string | null {
  try {
    const parsed = JSON.parse(rawJson) as {
      claudeAiOauth?: { accessToken?: string };
      accessToken?: string;
    };
    return parsed.claudeAiOauth?.accessToken || parsed.accessToken || null;
  } catch {
    return null;
  }
}

async function readClaudeAccessToken(): Promise<string> {
  if (process.env.CLAUDE_OAUTH_TOKEN?.trim()) {
    return process.env.CLAUDE_OAUTH_TOKEN.trim();
  }

  // 1. macOS Keychain (primary storage for Claude Code on macOS — tokens never leave this machine)
  const keychainRaw = await readMacKeychainPassword("Claude Code-credentials");
  if (keychainRaw) {
    const token = extractClaudeTokenFromJson(keychainRaw) ?? (keychainRaw.startsWith("{") ? null : keychainRaw);
    if (token) return token;
  }

  // 2. Fallback: local ~/.claude/.credentials.json file (Linux or older clients)
  const filePath =
    process.env.CLAUDE_CREDENTIALS_PATH || join(homedir(), ".claude", ".credentials.json");
  const raw = await readFile(filePath, "utf8");
  const token = extractClaudeTokenFromJson(raw);
  if (!token) {
    throw new Error(
      "Claude OAuth accessToken not found in macOS Keychain ('Claude Code-credentials'), CLAUDE_OAUTH_TOKEN, or ~/.claude/.credentials.json",
    );
  }
  return token;
}

async function readCodexCredentials(): Promise<{ accessToken: string; accountId?: string } | null> {
  const parsePayload = (rawText: string): { accessToken: string; accountId?: string } | null => {
    try {
      const parsed = JSON.parse(rawText) as {
        tokens?: { access_token?: string; account_id?: string };
        access_token?: string;
        account_id?: string;
      };
      const accessToken = parsed.tokens?.access_token || parsed.access_token;
      if (!accessToken) return null;
      return {
        accessToken,
        accountId: parsed.tokens?.account_id || parsed.account_id,
      };
    } catch {
      return null;
    }
  };

  // 1. Local ~/.codex/auth.json file (default Codex CLI path)
  const authPath = process.env.CODEX_AUTH_PATH || join(homedir(), ".codex", "auth.json");
  try {
    const fileText = await readFile(authPath, "utf8");
    const creds = parsePayload(fileText);
    if (creds) return creds;
  } catch {
    // Fall back to Keychain below
  }

  // 2. Fallback: macOS Keychain (when Codex CLI has cli_auth_credentials_store = "keyring")
  const keychainRaw = await readMacKeychainPassword("Codex Auth");
  if (keychainRaw) {
    return parsePayload(keychainRaw);
  }

  return null;
}

async function pollClaude(state: LocalState): Promise<ProviderQuota | undefined> {
  if (state.claudeBackoffUntilMs && Date.now() < state.claudeBackoffUntilMs) {
    console.warn("[push-from-mac] Claude in backoff, skipping push so server staleness stays accurate");
    return undefined;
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
      const retrySec = Math.min(900, Math.max(300, Number(res.headers.get("retry-after") || "300") || 300));
      state.claudeBackoffUntilMs = Date.now() + retrySec * 1000;
      console.warn(`[push-from-mac] Claude HTTP 429, backoff ${retrySec}s`);
      return undefined;
    }
    if (res.status === 401 || res.status === 403) {
      state.claudeBackoffUntilMs = Date.now() + 10 * 60_000;
      throw new Error(`Anthropic HTTP ${res.status} (refresh Claude Code session)`);
    }
    if (!res.ok) throw new Error(`Anthropic HTTP ${res.status}`);

    const usage = (await res.json()) as {
      five_hour?: { utilization: number; resets_at?: string | null };
      seven_day?: { utilization: number; resets_at?: string | null };
    };

    const windows: QuotaWindow[] = [];
    if (usage.five_hour && typeof usage.five_hour.utilization === "number") {
      windows.push({
        label: UI.quotaWindow5h,
        usedPct: Math.round(usage.five_hour.utilization),
        resetsAtIso: typeof usage.five_hour.resets_at === "string" ? usage.five_hour.resets_at : "",
        windowMinutes: 300,
      });
    }
    if (usage.seven_day && typeof usage.seven_day.utilization === "number") {
      windows.push({
        label: UI.quotaWindowWeekly,
        usedPct: Math.round(usage.seven_day.utilization),
        resetsAtIso: typeof usage.seven_day.resets_at === "string" ? usage.seven_day.resets_at : "",
        windowMinutes: 10080,
      });
    }
    if (windows.length === 0) {
      throw new Error("Anthropic returned empty quota windows");
    }

    state.claudeBackoffUntilMs = undefined;
    return { title: "Claude", icon: "claude", windows, fetchedAtMs: Date.now() };
  } catch (err) {
    console.error("[push-from-mac] Claude error:", err instanceof Error ? err.message : err);
    return undefined;
  }
}

async function pollCodex(state: LocalState): Promise<ProviderQuota | undefined> {
  if (state.codexBackoffUntilMs && Date.now() < state.codexBackoffUntilMs) {
    console.warn("[push-from-mac] Codex in backoff, skipping push so server staleness stays accurate");
    return undefined;
  }

  try {
    const creds = await readCodexCredentials();
    if (!creds) return undefined;

    const headers: Record<string, string> = {
      Authorization: `Bearer ${creds.accessToken}`,
      Accept: "application/json",
      "User-Agent": "codex-cli/1.0",
    };
    if (creds.accountId) headers["ChatGPT-Account-Id"] = creds.accountId;

    const res = await fetch("https://chatgpt.com/backend-api/wham/usage", {
      headers,
      signal: AbortSignal.timeout(8000),
    });

    if (res.status === 429) {
      const retrySec = Math.min(900, Math.max(300, Number(res.headers.get("retry-after") || "300") || 300));
      state.codexBackoffUntilMs = Date.now() + retrySec * 1000;
      console.warn(`[push-from-mac] Codex HTTP 429, backoff ${retrySec}s`);
      return undefined;
    }
    if (res.status === 401 || res.status === 403) {
      state.codexBackoffUntilMs = Date.now() + 10 * 60_000;
      throw new Error(`Codex HTTP ${res.status} (refresh Codex CLI session)`);
    }
    if (!res.ok) throw new Error(`Codex HTTP ${res.status}`);

    const data = (await res.json()) as {
      rate_limit?: {
        primary_window?: { used_percent: number; reset_at?: number; limit_window_seconds?: number };
        secondary_window?: { used_percent: number; reset_at?: number; limit_window_seconds?: number };
      };
    };

    const windows: QuotaWindow[] = [];
    const sec = data.rate_limit?.secondary_window;
    if (sec && typeof sec.used_percent === "number") {
      windows.push({
        label: UI.quotaWindowWeekly,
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
        label: UI.quotaWindow5h,
        usedPct: Math.round(pri.used_percent),
        resetsAtIso:
          typeof pri.reset_at === "number" && Number.isFinite(pri.reset_at)
            ? new Date(pri.reset_at * 1000).toISOString()
            : "",
        windowMinutes: Math.max(1, Math.round((pri.limit_window_seconds || 18000) / 60)),
      });
    }
    if (windows.length === 0) {
      throw new Error("Codex returned empty quota windows");
    }

    state.codexBackoffUntilMs = undefined;
    return { title: "Codex", icon: "codex", windows, fetchedAtMs: Date.now() };
  } catch (err) {
    console.error("[push-from-mac] Codex error:", err instanceof Error ? err.message : err);
    return undefined;
  }
}

async function main(): Promise<void> {
  if (!PUSH_TOKEN) {
    throw new Error("Set PUSH_API_KEY (or DASHBOARD_KEY) environment variable");
  }

  const state = await loadState();
  const [left, right] = await Promise.all([pollClaude(state), pollCodex(state)]);
  await saveState(state);

  // Send ONLY fresh data so the server accurately reflects the age of the last push on failure
  const body: { left?: ProviderQuota; right?: ProviderQuota } = {};
  if (left) body.left = left;
  if (right) body.right = right;

  if (!body.left && !body.right) {
    console.warn("[push-from-mac] No fresh data to send");
    return;
  }

  const res = await fetch(`${DASH_SERVER_URL}/api/push-quotas`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${PUSH_TOKEN}`,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });

  if (!res.ok) {
    throw new Error(`Push failed: HTTP ${res.status} ${await res.text()}`);
  }
  console.log(`[push-from-mac] OK (${Object.keys(body).join(", ")})`);
}

main().catch((err) => {
  console.error("[push-from-mac] Fatal:", err);
  process.exit(1);
});
