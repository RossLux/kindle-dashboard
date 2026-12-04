import type { DashboardLanguage } from "./i18n";

export type { DashboardLanguage };

export type SlotState = "on" | "off" | "maybe";

export interface QuotaWindow {
  label: string;          // e.g. "5h" | "weekly" (or "5 год" | "тиждень")
  usedPct: number;        // 0..100
  resetsAtIso: string;    // ISO timestamp (may be "" if unknown)
  windowMinutes: number;  // 300 for 5h, 10080 for 7d
}

export interface ProviderQuota {
  title: string;          // "Claude" | "Gemini" | "Codex"
  icon: "claude" | "codex" | "gemini";
  windows: QuotaWindow[];
  fetchedAtMs?: number;   // Actual fetch timestamp (for honest push staleness)
  staleReason?: string;
}

export interface OutageTomorrow {
  dateLabel: string;       // e.g. "29.11"
  halfHours: SlotState[];  // Exactly 48 entries (00:00..24:00 in 30-min slots)
  statusText: string;      // Summary string, e.g. hours with/without power
}

export interface OutageSchedule {
  queue: string;          // e.g. "1.1" or "2.2"
  halfHours: SlotState[]; // Exactly 48 entries (00:00..24:00 in 30-min slots)
  statusText: string;     // Next transition or schedule status summary
  tomorrow?: OutageTomorrow | null; // null/undefined = tomorrow's schedule not published yet
  loadFailed?: boolean;   // true on cold fetch failure (never mask as "no outages")
  staleReason?: string;
}

export interface AlertStatus {
  active: boolean | null; // null = unknown status (cold start failure; never mask as false)
  regionName: string;
  sinceText?: string;
  staleReason?: string;
}

export interface ForecastDay {
  dateIso: string;              // "YYYY-MM-DD"
  minTempC: number;
  maxTempC: number;
  weatherCode: number;
  precipProbPct: number | null; // 0..100
}

export interface WeatherStatus {
  tempC: number | null;       // null = unknown (cold failure); cached state keeps last known value
  apparentTempC?: number | null;
  humidityPct?: number | null;
  pressureHpa?: number | null;
  windSpeedMs?: number | null;
  sunriseHHMM?: string;       // "07:42"
  sunsetHHMM?: string;        // "15:56"
  daily?: ForecastDay[];      // 3 days: today, tomorrow, day+2
  description: string;
  staleReason?: string;
}

export interface AirQualityStatus {
  europeanAqi: number | null; // EAQI 0..100+
  pm25: number | null;        // ug/m3
  pm10: number | null;        // ug/m3
  staleReason?: string;
}

export type DashboardBottomMode = "environment" | "quotas";

export interface DashboardData {
  now: Date;
  language?: DashboardLanguage;
  batteryPct: number | null;
  charging: boolean;
  refreshIntervalSec?: number | null;
  holidaysText: string;
  weather: WeatherStatus;
  airQuality?: AirQualityStatus;
  alert: AlertStatus;
  secondaryAlert?: AlertStatus | null;
  outages: OutageSchedule;
  bottomMode?: DashboardBottomMode;
  leftQuota?: ProviderQuota;
  rightQuota?: ProviderQuota;
}
