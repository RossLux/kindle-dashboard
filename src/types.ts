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

export interface OutageTomorrow {
  dateLabel: string;       // напр. "29.11"
  halfHours: SlotState[];  // рівно 48 елементів (00:00..24:00 по 30 хв)
  statusText: string;      // напр. "16 год світла · 8 год без" або "24 год світла"
}

export interface OutageSchedule {
  queue: string;          // напр. "2.2"
  halfHours: SlotState[]; // рівно 48 елементів (00:00..24:00 по 30 хв)
  statusText: string;     // "вимкнуть о 12:00" | "увімкнуть о 14:00" | "без відключень"
  tomorrow?: OutageTomorrow | null; // null/undefined = завтрашній графік ще не опубліковано
  loadFailed?: boolean;   // true при холодному збої завантаження (ніколи не маскувати як "без відключень")
  staleReason?: string;
}

export interface AlertStatus {
  active: boolean | null; // null = статус невідомий (збій на старті, ніколи не маскувати як false)
  regionName: string;
  sinceText?: string;
  staleReason?: string;
}

export interface ForecastDay {
  dateIso: string;            // "YYYY-MM-DD"
  minTempC: number;
  maxTempC: number;
  weatherCode: number;
  precipProbPct: number | null; // 0..100
}

export interface WeatherStatus {
  tempC: number | null;       // null = невідомо (холодний збій); при кеші зберігає останню температуру
  apparentTempC?: number | null;
  humidityPct?: number | null;
  pressureHpa?: number | null;
  windSpeedMs?: number | null;
  sunriseHHMM?: string;       // "07:51"
  sunsetHHMM?: string;        // "16:23"
  daily?: ForecastDay[];      // 3 дні: сьогодні, завтра, післязавтра
  description: string;
  staleReason?: string;
}

export interface AirQualityStatus {
  europeanAqi: number | null; // EAQI 0..100+
  pm25: number | null;        // мкг/м³
  pm10: number | null;        // мкг/м³
  staleReason?: string;
}

export type DashboardBottomMode = "environment" | "quotas";

export interface DashboardData {
  now: Date;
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
