export type SlotState = "on" | "off" | "maybe";

export interface QuotaWindow {
  label: string;          // "5 год" | "тиждень"
  usedPct: number;        // 0..100
  resetsAtIso: string;    // ISO timestamp
  windowMinutes: number;  // 300 для 5 год, 10080 для 7 днів
}

export interface ProviderQuota {
  title: string;          // "Claude" | "Codex"
  icon: "claude" | "codex";
  windows: QuotaWindow[];
  staleReason?: string;
}

export interface OutageSchedule {
  queue: string;          // напр. "2.2"
  halfHours: SlotState[]; // рівно 48 елементів (00:00..24:00 по 30 хв)
  statusText: string;     // "вимкнуть о 12:00" | "увімкнуть о 14:00" | "без відключень"
  staleReason?: string;
}

export interface AlertStatus {
  active: boolean;
  regionName: string;
  sinceText?: string;
  staleReason?: string;
}

export interface WeatherStatus {
  tempC: number;
  description: string;
  staleReason?: string;
}

export interface DashboardData {
  now: Date;
  batteryPct: number | null;
  charging: boolean;
  holidaysText: string;
  weather: WeatherStatus;
  alert: AlertStatus;
  outages: OutageSchedule;
  leftQuota: ProviderQuota;
  rightQuota: ProviderQuota;
}
