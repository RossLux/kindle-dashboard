export type DashboardLanguage = "en" | "uk";

export function resolveDashboardLanguage(raw?: string | null): DashboardLanguage {
  const value = (raw ?? process.env.DASHBOARD_LANGUAGE ?? "").trim().toLowerCase();
  if (
    value === "uk" ||
    value === "ua" ||
    value === "ukrainian" ||
    value === "uk_ua" ||
    value === "uk-ua"
  ) {
    return "uk";
  }
  return "en";
}

export const SHORT_WEEKDAYS_BY_LANG: Record<DashboardLanguage, readonly string[]> = {
  en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
  uk: ["нд", "пн", "вт", "ср", "чт", "пт", "сб"],
};

export const CAP_SHORT_WEEKDAYS_BY_LANG: Record<DashboardLanguage, readonly string[]> = {
  en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
  uk: ["Нд", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"],
};

export const FULL_WEEKDAYS_BY_LANG: Record<DashboardLanguage, readonly string[]> = {
  en: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
  uk: ["неділя", "понеділок", "вівторок", "середа", "четвер", "п'ятниця", "субота"],
};

const NOTABLE_DAYS: Record<DashboardLanguage, Record<string, string[]>> = {
  en: {
    "01-22": ["Day of Unity of Ukraine"],
    "02-20": ["Day of the Heavenly Hundred Heroes"],
    "03-09": ["Taras Shevchenko's Birthday"],
    "05-08": ["Day of Remembrance and Victory over Nazism"],
    "05-15": ["World Vyshyvanka Day", "International Day of Families"],
    "06-28": ["Constitution Day of Ukraine"],
    "07-15": ["Ukrainian Statehood Day"],
    "08-23": ["Day of the National Flag of Ukraine"],
    "08-24": ["Independence Day of Ukraine"],
    "10-01": ["Defenders of Ukraine Day", "Ukrainian Cossacks Day"],
    "10-27": ["Day of Ukrainian Writing and Language"],
    "11-09": ["All-Ukrainian Day of Cultural Workers"],
    "11-10": ["World Science Day", "World Youth Day"],
    "11-11": ["World War I Remembrance Day"],
    "11-17": ["International Students' Day"],
    "11-21": ["Day of Dignity and Freedom"],
    "12-06": ["Armed Forces Day of Ukraine", "St. Nicholas Day"],
    "12-25": ["Christmas Day"],
  },
  uk: {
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
  },
};

export function getNotableDays(mmdd: string, lang: DashboardLanguage): string {
  const items = NOTABLE_DAYS[lang][mmdd];
  return items ? items.join(" · ") : "";
}

export function mapWmoCodeLocalized(code: number, lang: DashboardLanguage): string {
  if (lang === "uk") {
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

  if (code === 0) return "clear";
  if (code === 1) return "mostly clear";
  if (code === 2) return "partly cloudy";
  if (code === 3) return "overcast";
  if (code === 45 || code === 48) return "fog";
  if (code >= 51 && code <= 57) return "drizzle";
  if (code >= 61 && code <= 67) return "rain";
  if (code >= 71 && code <= 77) return "snow";
  if (code >= 80 && code <= 82) return "showers";
  if (code >= 85 && code <= 86) return "snow showers";
  if (code >= 95) return "thunderstorm";
  return "overcast";
}

export function formatDecimalLocalized(value: number, lang: DashboardLanguage): string {
  const fixed = Number.isInteger(value) ? String(value) : value.toFixed(1);
  return lang === "uk" ? fixed.replace(".", ",") : fixed;
}

export function formatOneDecimalLocalized(value: number, lang: DashboardLanguage): string {
  const fixed = value.toFixed(1);
  return lang === "uk" ? fixed.replace(".", ",") : fixed;
}

export function getAqiLabel(aqi: number | null, lang: DashboardLanguage): string {
  if (lang === "uk") {
    if (aqi === null || !Number.isFinite(aqi)) return "Немає даних";
    if (aqi <= 20) return "Добре";
    if (aqi <= 40) return "Задовільно";
    if (aqi <= 60) return "Помірно";
    if (aqi <= 80) return "Погано";
    if (aqi <= 100) return "Дуже погано";
    return "Небезпечно";
  }

  if (aqi === null || !Number.isFinite(aqi)) return "No data";
  if (aqi <= 20) return "Good";
  if (aqi <= 40) return "Fair";
  if (aqi <= 60) return "Moderate";
  if (aqi <= 80) return "Poor";
  if (aqi <= 100) return "Very poor";
  return "Hazardous";
}

interface RegionEntry {
  ukKey: string;
  enFull: string;
  enShort: string;
}

const UA_REGIONS: RegionEntry[] = [
  { ukKey: "м. Київ", enFull: "Kyiv", enShort: "Kyiv" },
  { ukKey: "Київська область", enFull: "Kyiv Oblast", enShort: "Kyiv Obl." },
  { ukKey: "Львівська область", enFull: "Lviv Oblast", enShort: "Lviv" },
  { ukKey: "Івано-Франківська область", enFull: "Ivano-Frankivsk Oblast", enShort: "Ivano-Frankivsk" },
  { ukKey: "Вінницька область", enFull: "Vinnytsia Oblast", enShort: "Vinnytsia" },
  { ukKey: "Волинська область", enFull: "Volyn Oblast", enShort: "Volyn" },
  { ukKey: "Дніпропетровська область", enFull: "Dnipropetrovsk Oblast", enShort: "Dnipro" },
  { ukKey: "Донецька область", enFull: "Donetsk Oblast", enShort: "Donetsk" },
  { ukKey: "Житомирська область", enFull: "Zhytomyr Oblast", enShort: "Zhytomyr" },
  { ukKey: "Закарпатська область", enFull: "Zakarpattia Oblast", enShort: "Zakarpattia" },
  { ukKey: "Запорізька область", enFull: "Zaporizhzhia Oblast", enShort: "Zaporizhzhia" },
  { ukKey: "Кіровоградська область", enFull: "Kirovohrad Oblast", enShort: "Kirovohrad" },
  { ukKey: "Луганська область", enFull: "Luhansk Oblast", enShort: "Luhansk" },
  { ukKey: "Миколаївська область", enFull: "Mykolaiv Oblast", enShort: "Mykolaiv" },
  { ukKey: "Одеська область", enFull: "Odesa Oblast", enShort: "Odesa" },
  { ukKey: "Полтавська область", enFull: "Poltava Oblast", enShort: "Poltava" },
  { ukKey: "Рівненська область", enFull: "Rivne Oblast", enShort: "Rivne" },
  { ukKey: "Сумська область", enFull: "Sumy Oblast", enShort: "Sumy" },
  { ukKey: "Тернопільська область", enFull: "Ternopil Oblast", enShort: "Ternopil" },
  { ukKey: "Харківська область", enFull: "Kharkiv Oblast", enShort: "Kharkiv" },
  { ukKey: "Херсонська область", enFull: "Kherson Oblast", enShort: "Kherson" },
  { ukKey: "Хмельницька область", enFull: "Khmelnytskyi Oblast", enShort: "Khmelnytskyi" },
  { ukKey: "Черкаська область", enFull: "Cherkasy Oblast", enShort: "Cherkasy" },
  { ukKey: "Чернівецька область", enFull: "Chernivtsi Oblast", enShort: "Chernivtsi" },
  { ukKey: "Чернігівська область", enFull: "Chernihiv Oblast", enShort: "Chernihiv" },
  { ukKey: "Автономна Республіка Крим", enFull: "Crimea", enShort: "Crimea" },
];

const UK_TO_REGION = new Map<string, RegionEntry>();
const EN_TO_UK_KEY = new Map<string, string>();

for (const entry of UA_REGIONS) {
  UK_TO_REGION.set(entry.ukKey.toLowerCase(), entry);
  EN_TO_UK_KEY.set(entry.enFull.toLowerCase(), entry.ukKey);
  EN_TO_UK_KEY.set(entry.enShort.toLowerCase(), entry.ukKey);
}
UK_TO_REGION.set("київ", UA_REGIONS[0]);
EN_TO_UK_KEY.set("kyiv city", "м. Київ");
EN_TO_UK_KEY.set("kiev", "м. Київ");
EN_TO_UK_KEY.set("odessa", "Одеська область");
EN_TO_UK_KEY.set("odessa oblast", "Одеська область");

/**
 * Resolves either a Ukrainian ubilling key or an English region name
 * to the canonical Ukrainian key expected by ubilling.net.ua.
 */
export function resolveUbillingRegionKey(regionName: string): string {
  const trimmed = regionName.trim();
  const mapped = EN_TO_UK_KEY.get(trimmed.toLowerCase());
  return mapped ?? trimmed;
}

/**
 * Formats a region name for display in the target language (full or compact form).
 */
export function formatRegionDisplayName(
  regionName: string,
  lang: DashboardLanguage,
  compact: boolean,
): string {
  const trimmed = regionName.trim();
  if (lang === "uk") {
    const ukKey = resolveUbillingRegionKey(trimmed);
    if (!compact) return ukKey;
    return ukKey.replace(/^м\.\s*/i, "").replace(/\s+область$/i, " обл.");
  }

  const entry =
    UK_TO_REGION.get(trimmed.toLowerCase()) ??
    UK_TO_REGION.get(resolveUbillingRegionKey(trimmed).toLowerCase());
  if (entry) {
    return compact ? entry.enShort : entry.enFull;
  }

  if (!compact) return trimmed;
  return trimmed.replace(/^м\.\s*/i, "").replace(/\s+(область|oblast)$/i, "");
}

export interface UiStrings {
  usbPower: string;
  feelsLike: (temp: string) => string;
  defaultDayBanner: string;
  refreshHourly: string;
  refreshEveryHours: (h: number) => string;
  refreshEveryMinutes: (m: number) => string;

  alertActiveTitle: string;
  alertUnknownTitle: string;
  alertClearTitle: string;
  alertSince: (time: string) => string;
  secondaryAlertActiveTitle: (regionUpper: string) => string;
  secondaryAlertActiveFallback: string;
  secondaryAlertUnknown: string;
  secondaryAlertClear: string;

  queueLabel: (queue: string) => string;
  todayLabel: string;
  tomorrowLabel: string;
  tomorrowWithDate: (dateLabel: string) => string;
  tomorrowNotPublished: string;
  tomorrowWaitingGrid: string;
  outageNoResponse: string;
  legendNoPower: string;
  legendPossibleOutage: string;
  legendPowerOn: string;

  outagePowerOnAt: (time: string) => string;
  outageOffUntilEndOfDay: string;
  outagePowerOffAt: (time: string) => string;
  outagePossibleNow: string;
  outageNoMoreToday: string;
  outagePossibleToday: string;
  outageNone: string;
  outageHours24On: string;
  outageHoursAll: (on: string, off: string, maybe: string) => string;
  outageHoursOnOff: (on: string, off: string) => string;
  outageHoursOnMaybe: (on: string, maybe: string) => string;
  outageWaitingManual: string;
  outageManualDefault: string;
  outageNoData: string;
  outageEmergency: string;
  outageEmergencyNoSchedule: string;
  outageWaitingSchedule: string;
  outageYasnoBuilding: string;
  outageNoScheduleDate: (dateLabel: string) => string;
  outageLoadFailed: string;

  forecastTitle: string;
  forecastBadgeDefault: string;
  forecastStatusHeader: string;
  forecastUnavailable: string;
  sunriseLabel: (time: string) => string;
  sunsetLabel: (time: string) => string;
  windLabel: string;
  windSpeed: (val: string) => string;

  airQualityTitle: string;
  airQualitySubline: string;
  airQualityNoApi: string;
  microgramValue: (val: string) => string;
  pressureValue: (mmHg: number) => string;
  humidityLabel: string;
  pressureLabel: string;

  quotaWindow5h: string;
  quotaWindowWeekly: string;
  quotaSourceStatus: string;
  quotaNoActiveData: string;
  quotaResetUnknown: string;
  quotaResetAwaiting: string;
  quotaUntil: (time: string) => string;
  quotaUntilWeekday: (wd: string, time: string) => string;
  quotaPaceSpare: (pct: number) => string;
  quotaPaceOver: (pct: number) => string;

  staleCache: (hhmm: string) => string;
  staleSnapshot: (hhmm: string) => string;
  stalePushAgo: (mins: number) => string;
  staleManualCache: (hhmm: string) => string;
  staleManualDate: (dateKey: string) => string;
  weatherNoData: string;
  geminiInvalidSnapshot: string;
  geminiUpdateHint: string;
}

const STRINGS_EN: UiStrings = {
  usbPower: "USB power",
  feelsLike: (temp) => `feels like ${temp}`,
  defaultDayBanner: "Have a calm and productive day",
  refreshHourly: "updates hourly",
  refreshEveryHours: (h) => `updates every ${h}h`,
  refreshEveryMinutes: (m) => `updates every ${m} min`,

  alertActiveTitle: "AIR RAID ALERT",
  alertUnknownTitle: "ALERT STATUS UNKNOWN",
  alertClearTitle: "No air raid alert",
  alertSince: (time) => `since ${time}`,
  secondaryAlertActiveTitle: (regionUpper) => `${regionUpper} · ALERT`,
  secondaryAlertActiveFallback: "air raid alert",
  secondaryAlertUnknown: "unknown",
  secondaryAlertClear: "no alert",

  queueLabel: (queue) => `Queue ${queue}`,
  todayLabel: "Today",
  tomorrowLabel: "Tomorrow",
  tomorrowWithDate: (dateLabel) => `Tomorrow · ${dateLabel}`,
  tomorrowNotPublished: "schedule not published yet",
  tomorrowWaitingGrid: "Waiting for grid operator schedule",
  outageNoResponse: "no response from source",
  legendNoPower: "no power",
  legendPossibleOutage: "possible outage",
  legendPowerOn: "power on",

  outagePowerOnAt: (time) => `power on at ${time}`,
  outageOffUntilEndOfDay: "off until end of day",
  outagePowerOffAt: (time) => `power off at ${time}`,
  outagePossibleNow: "possible outage",
  outageNoMoreToday: "no more outages today",
  outagePossibleToday: "possible outages",
  outageNone: "no outages",
  outageHours24On: "24h with power",
  outageHoursAll: (on, off, maybe) => `power ${on}h · off ${off}h · poss. ${maybe}h`,
  outageHoursOnOff: (on, off) => `power ${on}h · off ${off}h`,
  outageHoursOnMaybe: (on, maybe) => `power ${on}h · poss. ${maybe}h`,
  outageWaitingManual: "waiting for manual schedule",
  outageManualDefault: "manual schedule",
  outageNoData: "no data",
  outageEmergency: "emergency outages",
  outageEmergencyNoSchedule: "Emergency outages (no schedule)",
  outageWaitingSchedule: "waiting for schedule",
  outageYasnoBuilding: "YASNO building schedule",
  outageNoScheduleDate: (dateLabel) => `No schedule published for ${dateLabel}`,
  outageLoadFailed: "schedule load failed",

  forecastTitle: "Forecast",
  forecastBadgeDefault: "3 days",
  forecastStatusHeader: "Forecast status:",
  forecastUnavailable: "Forecast temporarily unavailable",
  sunriseLabel: (time) => `Sunrise ${time}`,
  sunsetLabel: (time) => `Sunset ${time}`,
  windLabel: "Wind",
  windSpeed: (val) => `${val} m/s`,

  airQualityTitle: "Air Quality",
  airQualitySubline: "air quality index",
  airQualityNoApi: "no API response",
  microgramValue: (val) => `${val} µg`,
  pressureValue: (mmHg) => `${mmHg} mmHg`,
  humidityLabel: "Humidity",
  pressureLabel: "Pressure",

  quotaWindow5h: "5h",
  quotaWindowWeekly: "weekly",
  quotaSourceStatus: "Source status:",
  quotaNoActiveData: "no active data",
  quotaResetUnknown: "reset time unknown",
  quotaResetAwaiting: "reset · awaiting refresh",
  quotaUntil: (time) => `until ${time}`,
  quotaUntilWeekday: (wd, time) => `until ${wd} ${time}`,
  quotaPaceSpare: (pct) => `${pct}% spare`,
  quotaPaceOver: (pct) => `${pct}% ahead`,

  staleCache: (hhmm) => `cache ${hhmm}`,
  staleSnapshot: (hhmm) => `snap ${hhmm}`,
  stalePushAgo: (mins) => `push ${mins}m ago`,
  staleManualCache: (hhmm) => `manual ${hhmm}`,
  staleManualDate: (dateKey) => `manual ${dateKey}`,
  weatherNoData: "no data",
  geminiInvalidSnapshot: "invalid /usage snapshot",
  geminiUpdateHint: "run: agy -p /usage",
};

const STRINGS_UK: UiStrings = {
  usbPower: "USB живлення",
  feelsLike: (temp) => `відчувається ${temp}`,
  defaultDayBanner: "Спокійного та продуктивного дня",
  refreshHourly: "оновлення щогодини",
  refreshEveryHours: (h) => `оновлення кожні ${h} год`,
  refreshEveryMinutes: (m) => `оновлення кожні ${m} хв`,

  alertActiveTitle: "ПОВІТРЯНА ТРИВОГА",
  alertUnknownTitle: "СТАТУС ТРИВОГИ НЕВІДОМИЙ",
  alertClearTitle: "Тривоги немає",
  alertSince: (time) => `з ${time}`,
  secondaryAlertActiveTitle: (regionUpper) => `${regionUpper} · ТРИВОГА`,
  secondaryAlertActiveFallback: "повітряна тривога",
  secondaryAlertUnknown: "невідомо",
  secondaryAlertClear: "тривоги немає",

  queueLabel: (queue) => `Черга ${queue}`,
  todayLabel: "Сьогодні",
  tomorrowLabel: "Завтра",
  tomorrowWithDate: (dateLabel) => `Завтра · ${dateLabel}`,
  tomorrowNotPublished: "графік ще не опубліковано",
  tomorrowWaitingGrid: "Очікуємо графік від обленерго",
  outageNoResponse: "немає відповіді від джерела",
  legendNoPower: "немає світла",
  legendPossibleOutage: "можливе відключення",
  legendPowerOn: "є світло",

  outagePowerOnAt: (time) => `увімкнуть о ${time}`,
  outageOffUntilEndOfDay: "вимкнено до кінця доби",
  outagePowerOffAt: (time) => `вимкнуть о ${time}`,
  outagePossibleNow: "можливе відключення",
  outageNoMoreToday: "відключень більше немає",
  outagePossibleToday: "можливі відключення",
  outageNone: "без відключень",
  outageHours24On: "24 год зі світлом",
  outageHoursAll: (on, off, maybe) => `світло ${on} год · без ${off} · можл. ${maybe}`,
  outageHoursOnOff: (on, off) => `світло ${on} год · без ${off} год`,
  outageHoursOnMaybe: (on, maybe) => `світло ${on} год · можл. ${maybe} год`,
  outageWaitingManual: "очікує ручний графік",
  outageManualDefault: "ручний графік",
  outageNoData: "немає даних",
  outageEmergency: "екстрені відключення",
  outageEmergencyNoSchedule: "Екстрені відключення (без графіка)",
  outageWaitingSchedule: "очікує графік",
  outageYasnoBuilding: "YASNO формує графік",
  outageNoScheduleDate: (dateLabel) => `Графік на ${dateLabel} ще не опубліковано`,
  outageLoadFailed: "збій завантаження графіка",

  forecastTitle: "Прогноз",
  forecastBadgeDefault: "3 дні",
  forecastStatusHeader: "Статус прогнозу:",
  forecastUnavailable: "Прогноз тимчасово недоступний",
  sunriseLabel: (time) => `Схід ${time}`,
  sunsetLabel: (time) => `Захід ${time}`,
  windLabel: "Вітер",
  windSpeed: (val) => `${val} м/с`,

  airQualityTitle: "Повітря",
  airQualitySubline: "індекс якості повітря",
  airQualityNoApi: "немає відповіді API",
  microgramValue: (val) => `${val} мкг`,
  pressureValue: (mmHg) => `${mmHg} мм`,
  humidityLabel: "Вологість",
  pressureLabel: "Тиск",

  quotaWindow5h: "5 год",
  quotaWindowWeekly: "тиждень",
  quotaSourceStatus: "Статус джерела:",
  quotaNoActiveData: "немає активних даних",
  quotaResetUnknown: "час скидання невідомий",
  quotaResetAwaiting: "скинуто · очікує оновлення",
  quotaUntil: (time) => `до ${time}`,
  quotaUntilWeekday: (wd, time) => `до ${wd} ${time}`,
  quotaPaceSpare: (pct) => `запас ${pct}%`,
  quotaPaceOver: (pct) => `перебір ${pct}%`,

  staleCache: (hhmm) => `кеш ${hhmm}`,
  staleSnapshot: (hhmm) => `знімок ${hhmm}`,
  stalePushAgo: (mins) => `пуш ${mins} хв тому`,
  staleManualCache: (hhmm) => `ручний кеш ${hhmm}`,
  staleManualDate: (dateKey) => `ручний за ${dateKey}`,
  weatherNoData: "немає даних",
  geminiInvalidSnapshot: "невалідний знімок /usage",
  geminiUpdateHint: "оновіть: agy -p /usage",
};

export function getUiStrings(lang: DashboardLanguage): UiStrings {
  return lang === "uk" ? STRINGS_UK : STRINGS_EN;
}
