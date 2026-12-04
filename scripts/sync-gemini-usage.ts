import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { parseAntigravityUsage } from "../src/collectors";
import type { ProviderQuota } from "../src/types";

/**
 * Manual helper to update the Gemini quota card from the official Antigravity CLI output:
 *
 *   agy -p /usage --output-format json | bun run scripts/sync-gemini-usage.ts
 *   # or:
 *   agy -p "/usage" | bun run scripts/sync-gemini-usage.ts
 *
 * Designed strictly for manual user invocation (no background polling of Antigravity).
 * If DASH_SERVER_URL and PUSH_API_KEY are set, pushes the snapshot to the dashboard server;
 * otherwise saves a local snapshot to ~/.cache/kindle-dash/gemini-usage.json.
 */
async function main(): Promise<void> {
  const stdinText = await new Response(Bun.stdin.stream()).text();
  const windows = parseAntigravityUsage(stdinText);

  if (windows.length === 0) {
    console.error(
      "[sync-gemini] Не знайдено вікон Gemini Models у вхідному тексті. Передайте вивід: agy -p /usage --output-format json | bun run scripts/sync-gemini-usage.ts",
    );
    process.exit(1);
  }

  const quota: ProviderQuota = {
    title: "Gemini",
    icon: "gemini",
    windows,
    fetchedAtMs: Date.now(),
  };

  const serverUrl = (process.env.DASH_SERVER_URL || "").trim().replace(/\/+$/, "");
  const pushKey = (process.env.PUSH_API_KEY || process.env.DASHBOARD_KEY || "").trim();

  if (serverUrl && pushKey) {
    const res = await fetch(`${serverUrl}/api/push-quotas`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${pushKey}`,
      },
      body: JSON.stringify({ right: quota }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      throw new Error(`Push failed: HTTP ${res.status} ${await res.text()}`);
    }
    console.log(
      `[sync-gemini] OK -> ${serverUrl} (${windows.map((w) => `${w.label}: ${w.usedPct}%`).join(", ")})`,
    );
    return;
  }

  const outPath =
    process.env.GEMINI_USAGE_FILE?.trim() ||
    join(homedir(), ".cache", "kindle-dash", "gemini-usage.json");
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(quota, null, 2), { mode: 0o600 });
  console.log(
    `[sync-gemini] Збережено ${outPath} (${windows.map((w) => `${w.label}: ${w.usedPct}%`).join(", ")})`,
  );
}

main().catch((err) => {
  console.error("[sync-gemini] Fatal:", err instanceof Error ? err.message : err);
  process.exit(1);
});
