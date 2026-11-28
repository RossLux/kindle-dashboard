export type SlotState = "on" | "off" | "maybe";

export interface QuotaWindow {
  label: string;          // "5 год" | "тиждень"
  usedPct: number;        // 0..100
  resetsAtIso: string;    // ISO timestamp (може бути "" якщо невідомо)
  windowMinutes: number;  // 300 для 5 год, 10080 для 7 днів
}

export interface ProviderQuota {
  title: string;          // "Claude" | "Gemini" | "Codex"
  icon: "claude" | "codex" | "gemini";
  windows: QuotaWindow[];
  fetchedAtMs?: number;   // реальний час збору (для чесного staleness при push)
  staleReason?: string;
}

export interface OutageSchedule {
  queue: string;          // напр. "2.2"
  halfHours: SlotState[]; // рівно 48 елементів (00:00..24:00 по 30 хв)
  statusText: string;     // "вимкнуть о 12:00" | "увімкнуть о 14:00" | "без відключень"
  loadFailed?: boolean;   // true при холодному збої завантаження (ніколи не маскувати як "без відключень")
  staleReason?: string;
}

export interface AlertStatus {
  active: boolean | null; // null = статус невідомий (збій на старті, ніколи не маскувати як false)
  regionName: string;
  sinceText?: string;
  staleReason?: string;
}

export interface WeatherStatus {
  tempC: number | null;   // null = невідомо (холодний збій); при кеші зберігає останню температуру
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
