import { existsSync, readdirSync } from "node:fs";
import { Resvg } from "@resvg/resvg-js";
import sharp from "sharp";
import { formatOutageHoursSummary, getKyivClock } from "./collectors";
import {
  CAP_SHORT_WEEKDAYS_BY_LANG,
  FULL_WEEKDAYS_BY_LANG,
  SHORT_WEEKDAYS_BY_LANG,
  formatOneDecimalLocalized,
  formatRegionDisplayName,
  getAqiLabel,
  getUiStrings,
  resolveDashboardLanguage,
  type DashboardLanguage,
} from "./i18n";
import type {
  AirQualityStatus,
  DashboardData,
  ForecastDay,
  ProviderQuota,
  QuotaWindow,
  SlotState,
  WeatherStatus,
} from "./types";

const KYIV_TZ = "Europe/Kyiv";
const FONT_STACK = "Inter, DejaVu Sans, Liberation Sans, Noto Sans, FreeSans, sans-serif";

function esc(str: string): string {
  return str
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function truncateText(str: string, maxChars: number): string {
  const cleaned = str.trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function compactStaleBadge(staleReason?: string): string {
  if (!staleReason) return "";
  const m = staleReason.match(
    /(кеш \d{2}:\d{2}|знімок \d{2}:\d{2}|пуш \d+ хв тому|ручний кеш \d{2}:\d{2}|ручний за \d{4}-\d{2}-\d{2}|cache \d{2}:\d{2}|snap \d{2}:\d{2}|push \d+m ago|manual \d{2}:\d{2}|manual \d{4}-\d{2}-\d{2})/,
  );
  if (m) return m[1];
  return truncateText(staleReason, 22);
}

function wrapLines(text: string, maxCharsPerLine: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxCharsPerLine) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      if (lines.length === maxLines - 1) {
        current = word;
        break;
      }
      current = word.length > maxCharsPerLine ? truncateText(word, maxCharsPerLine) : word;
    }
  }
  if (current) {
    if (lines.length >= maxLines) {
      lines[maxLines - 1] = truncateText(`${lines[maxLines - 1]} ${current}`, maxCharsPerLine);
    } else {
      lines.push(truncateText(current, maxCharsPerLine));
    }
  }
  return lines.slice(0, maxLines);
}

function formatHeaderTime(date: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: KYIV_TZ,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

function formatHeaderDate(date: Date, lang: DashboardLanguage): string {
  const wd = FULL_WEEKDAYS_BY_LANG[lang][getKyivClock(date).weekdayIdx] ?? "";
  const dayMonth = new Intl.DateTimeFormat(lang === "uk" ? "uk-UA" : "en-US", {
    timeZone: KYIV_TZ,
    day: "numeric",
    month: "long",
  }).format(date);
  return `${wd}, ${dayMonth}`;
}

function formatSignedTemp(tempC: number): string {
  const clean = Math.round(tempC) || 0;
  return clean > 0 ? `+${clean}°` : `${clean}°`;
}

function formatForecastDayLabel(day: ForecastDay, idx: number, lang: DashboardLanguage): string {
  const t = getUiStrings(lang);
  if (idx === 0) return t.todayLabel;
  if (idx === 1) return t.tomorrowLabel;
  const m = day.dateIso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return truncateText(day.dateIso, 10);
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  const wd = CAP_SHORT_WEEKDAYS_BY_LANG[lang][d.getUTCDay()] ?? "";
  return `${wd} ${m[3]}.${m[2]}`;
}

function renderMiniWeatherIcon(cx: number, cy: number, code: number): string {
  // Clear / mostly clear
  if (code === 0 || code === 1) {
    return `<g transform="translate(${cx}, ${cy})">
      <circle cx="0" cy="0" r="4.5" fill="none" stroke="#181818" stroke-width="1.8"/>
      <line x1="0" y1="-9" x2="0" y2="-6.8" stroke="#181818" stroke-width="1.6" stroke-linecap="round"/>
      <line x1="0" y1="6.8" x2="0" y2="9" stroke="#181818" stroke-width="1.6" stroke-linecap="round"/>
      <line x1="-9" y1="0" x2="-6.8" y2="0" stroke="#181818" stroke-width="1.6" stroke-linecap="round"/>
      <line x1="6.8" y1="0" x2="9" y2="0" stroke="#181818" stroke-width="1.6" stroke-linecap="round"/>
      <line x1="-6.3" y1="-6.3" x2="-4.8" y2="-4.8" stroke="#181818" stroke-width="1.5" stroke-linecap="round"/>
      <line x1="4.8" y1="4.8" x2="6.3" y2="6.3" stroke="#181818" stroke-width="1.5" stroke-linecap="round"/>
      <line x1="-6.3" y1="6.3" x2="-4.8" y2="4.8" stroke="#181818" stroke-width="1.5" stroke-linecap="round"/>
      <line x1="4.8" y1="-4.8" x2="6.3" y2="-6.3" stroke="#181818" stroke-width="1.5" stroke-linecap="round"/>
    </g>`;
  }
  // Partly cloudy
  if (code === 2) {
    return `<g transform="translate(${cx}, ${cy})">
      <circle cx="-3.5" cy="-3.5" r="3.4" fill="none" stroke="#181818" stroke-width="1.6"/>
      <path d="M -5,5.5 H 6.5 A 3.5,3.5 0 0 0 6.5,-1.5 A 4.5,4.5 0 0 0 -1.8,-2.2 A 3.4,3.4 0 0 0 -5,5.5 Z" fill="#C6C6C6" stroke="#181818" stroke-width="1.7" stroke-linejoin="round"/>
    </g>`;
  }
  // Fog
  if (code === 45 || code === 48) {
    return `<g transform="translate(${cx}, ${cy})">
      <line x1="-8" y1="-4" x2="8" y2="-4" stroke="#181818" stroke-width="1.9" stroke-linecap="round"/>
      <line x1="-6" y1="0.5" x2="8" y2="0.5" stroke="#181818" stroke-width="1.9" stroke-linecap="round"/>
      <line x1="-8" y1="5" x2="5" y2="5" stroke="#181818" stroke-width="1.9" stroke-linecap="round"/>
    </g>`;
  }
  // Snow / snow showers
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) {
    return `<g transform="translate(${cx}, ${cy})">
      <path d="M -6.5,1 H 6.5 A 3.2,3.2 0 0 0 6.5,-5.3 A 4.6,4.6 0 0 0 -2.3,-6.2 A 3.6,3.6 0 0 0 -6.5,1 Z" fill="none" stroke="#181818" stroke-width="1.7" stroke-linejoin="round"/>
      <circle cx="-4" cy="5.5" r="1.4" fill="#181818"/>
      <circle cx="0.5" cy="7.2" r="1.4" fill="#181818"/>
      <circle cx="4.8" cy="5.5" r="1.4" fill="#181818"/>
    </g>`;
  }
  // Thunderstorm
  if (code >= 95) {
    return `<g transform="translate(${cx}, ${cy})">
      <path d="M -6.5,0.5 H 6.5 A 3.2,3.2 0 0 0 6.5,-5.8 A 4.6,4.6 0 0 0 -2.3,-6.7 A 3.6,3.6 0 0 0 -6.5,0.5 Z" fill="none" stroke="#181818" stroke-width="1.7" stroke-linejoin="round"/>
      <polyline points="0.5,1 -2.2,5 1,5 -1.2,9.2" fill="none" stroke="#181818" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
    </g>`;
  }
  // Rain / drizzle / showers
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) {
    return `<g transform="translate(${cx}, ${cy})">
      <path d="M -6.5,0.8 H 6.5 A 3.2,3.2 0 0 0 6.5,-5.5 A 4.6,4.6 0 0 0 -2.3,-6.4 A 3.6,3.6 0 0 0 -6.5,0.8 Z" fill="none" stroke="#181818" stroke-width="1.7" stroke-linejoin="round"/>
      <line x1="-3.5" y1="3.8" x2="-4.8" y2="7.8" stroke="#181818" stroke-width="1.7" stroke-linecap="round"/>
      <line x1="0.8" y1="3.8" x2="-0.5" y2="7.8" stroke="#181818" stroke-width="1.7" stroke-linecap="round"/>
      <line x1="5" y1="3.8" x2="3.7" y2="7.8" stroke="#181818" stroke-width="1.7" stroke-linecap="round"/>
    </g>`;
  }
  // Overcast (default)
  return `<g transform="translate(${cx}, ${cy})">
    <path d="M -7,4.5 H 7 A 3.4,3.4 0 0 0 7,-2.2 A 4.8,4.8 0 0 0 -2.2,-3.2 A 3.9,3.9 0 0 0 -7,4.5 Z" fill="none" stroke="#181818" stroke-width="1.8" stroke-linejoin="round"/>
  </g>`;
}

function renderForecastCard(
  x: number,
  y: number,
  w: number,
  h: number,
  weather: WeatherStatus,
  lang: DashboardLanguage,
): string {
  const t = getUiStrings(lang);
  const badge = compactStaleBadge(weather.staleReason) || t.forecastBadgeDefault;
  let content = `
    <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="16" fill="#C6C6C6"/>
    <g transform="translate(${x + 27}, ${y + 28})">
      <circle cx="-3" cy="-3" r="4.2" fill="none" stroke="#181818" stroke-width="2"/>
      <path d="M -5.5,7 H 7.5 A 4,4 0 0 0 7.5,-1 A 5.3,5.3 0 0 0 -2.2,-2 A 4,4 0 0 0 -5.5,7 Z" fill="#C6C6C6" stroke="#181818" stroke-width="2" stroke-linejoin="round"/>
    </g>
    <text x="${x + 48}" y="${y + 36}" font-family="${FONT_STACK}" font-size="22" font-weight="700" fill="#181818">${esc(t.forecastTitle)}</text>
    <text x="${x + w - 16}" y="${y + 34}" text-anchor="end" font-family="${FONT_STACK}" font-size="12" font-weight="600" fill="#464646">${esc(truncateText(badge, 15))}</text>
  `;

  const days = Array.isArray(weather.daily) ? weather.daily.slice(0, 3) : [];
  if (days.length === 0) {
    const wrapped = wrapLines(weather.staleReason || t.forecastUnavailable, 26, 3);
    content += `
      <text x="${x + 16}" y="${y + 84}" font-family="${FONT_STACK}" font-size="14" font-weight="600" fill="#444444">${esc(t.forecastStatusHeader)}</text>
      ${wrapped
        .map(
          (line, idx) =>
            `<text x="${x + 16}" y="${y + 106 + idx * 19}" font-family="${FONT_STACK}" font-size="13.5" fill="#1E1E1E">${esc(line)}</text>`,
        )
        .join("\n")}
    `;
  } else {
    const rowStart = y + 76;
    const rowStep = h < 252 ? 38 : 44;
    days.forEach((day, idx) => {
      const ry = rowStart + idx * rowStep;
      const dayLabel = formatForecastDayLabel(day, idx, lang);
      const maxStr = formatSignedTemp(day.maxTempC);
      const minStr = formatSignedTemp(day.minTempC);
      const showPrecip = day.precipProbPct !== null && Number.isFinite(day.precipProbPct) && day.precipProbPct >= 10;

      content += `
        <text x="${x + 16}" y="${ry}" font-family="${FONT_STACK}" font-size="15.5" font-weight="600" fill="#1C1C1C">${esc(dayLabel)}</text>
        ${renderMiniWeatherIcon(x + 120, ry - 5, day.weatherCode)}
        ${
          showPrecip
            ? `<text x="${x + 137}" y="${ry - 1}" font-family="${FONT_STACK}" font-size="12" font-weight="600" fill="#3C3C3C">${day.precipProbPct}%</text>`
            : ""
        }
        <text x="${x + w - 16}" y="${ry}" text-anchor="end" font-family="${FONT_STACK}" font-size="15.5">
          <tspan font-weight="700" fill="#141414">${esc(maxStr)}</tspan><tspan fill="#555555"> / </tspan><tspan font-weight="600" fill="#3D3D3D">${esc(minStr)}</tspan>
        </text>
      `;
      if (idx < days.length - 1) {
        content += `<line x1="${x + 16}" y1="${ry + 15}" x2="${x + w - 16}" y2="${ry + 15}" stroke="#B0B0B0" stroke-width="1"/>`;
      }
    });
  }

  const footerTop = y + h - 62;
  const sunriseStr = weather.sunriseHHMM || "--:--";
  const sunsetStr = weather.sunsetHHMM || "--:--";
  const windStr =
    weather.windSpeedMs !== null && weather.windSpeedMs !== undefined && Number.isFinite(weather.windSpeedMs)
      ? t.windSpeed(formatOneDecimalLocalized(weather.windSpeedMs, lang))
      : "--";

  content += `
    <line x1="${x + 16}" y1="${footerTop - 4}" x2="${x + w - 16}" y2="${footerTop - 4}" stroke="#A4A4A4" stroke-width="1.2"/>
    <text x="${x + 16}" y="${footerTop + 18}" font-family="${FONT_STACK}" font-size="14" font-weight="600" fill="#222222">${esc(t.sunriseLabel(sunriseStr))}</text>
    <text x="${x + w - 16}" y="${footerTop + 18}" text-anchor="end" font-family="${FONT_STACK}" font-size="14" font-weight="600" fill="#222222">${esc(t.sunsetLabel(sunsetStr))}</text>
    <text x="${x + 16}" y="${footerTop + 44}" font-family="${FONT_STACK}" font-size="14" font-weight="500" fill="#3C3C3C">${esc(t.windLabel)}</text>
    <text x="${x + w - 16}" y="${footerTop + 44}" text-anchor="end" font-family="${FONT_STACK}" font-size="15.5" font-weight="700" fill="#161616">${esc(windStr)}</text>
  `;

  return content;
}

function renderAirQualityCard(
  x: number,
  y: number,
  w: number,
  h: number,
  airQuality: AirQualityStatus | undefined,
  weather: WeatherStatus,
  lang: DashboardLanguage,
): string {
  const t = getUiStrings(lang);
  const aqiVal =
    airQuality && airQuality.europeanAqi !== null && Number.isFinite(airQuality.europeanAqi)
      ? Math.round(Math.max(0, airQuality.europeanAqi))
      : null;
  const badge = compactStaleBadge(airQuality?.staleReason) || "EAQI";
  const aqiStatus = getAqiLabel(aqiVal, lang);
  const aqiSubline =
    aqiVal !== null
      ? t.airQualitySubline
      : truncateText(airQuality?.staleReason || t.airQualityNoApi, 24);

  const scaleX = x + 16;
  const scaleY = y + 109;
  const scaleW = w - 32;
  const scaleH = 11;
  const segW = scaleW / 5;
  const markerX =
    aqiVal !== null
      ? Math.round(scaleX + (Math.min(100, Math.max(0, aqiVal)) / 100) * scaleW)
      : null;

  const pm25Str =
    airQuality && airQuality.pm25 !== null && Number.isFinite(airQuality.pm25)
      ? t.microgramValue(formatOneDecimalLocalized(airQuality.pm25, lang))
      : "--";
  const pm10Str =
    airQuality && airQuality.pm10 !== null && Number.isFinite(airQuality.pm10)
      ? t.microgramValue(formatOneDecimalLocalized(airQuality.pm10, lang))
      : "--";
  const humidityStr =
    weather.humidityPct !== null && weather.humidityPct !== undefined && Number.isFinite(weather.humidityPct)
      ? `${Math.round(weather.humidityPct)}%`
      : "--";
  const pressureStr =
    weather.pressureHpa !== null && weather.pressureHpa !== undefined && Number.isFinite(weather.pressureHpa)
      ? t.pressureValue(Math.round(weather.pressureHpa * 0.750062))
      : "--";

  const gridTop = y + h - 108;
  const tileW = 117;
  const tileH = 44;
  const gap = 8;
  const col1X = x + 16;
  const col2X = col1X + tileW + gap;
  const row1Y = gridTop;
  const row2Y = gridTop + tileH + gap;

  const renderTile = (tx: number, ty: number, label: string, value: string): string => `
    <rect x="${tx}" y="${ty}" width="${tileW}" height="${tileH}" rx="10" fill="#D8D8D8"/>
    <text x="${tx + 10}" y="${ty + 16}" font-family="${FONT_STACK}" font-size="11.5" font-weight="600" fill="#464646">${esc(label)}</text>
    <text x="${tx + 10}" y="${ty + 36}" font-family="${FONT_STACK}" font-size="${value.length > 8 ? 15 : 16.5}" font-weight="700" fill="#141414">${esc(value)}</text>
  `;

  return `
    <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="16" fill="#C6C6C6"/>
    <g transform="translate(${x + 26}, ${y + 28})">
      <path d="M -9,-4 H 3 A 3,3 0 1 0 3,-10" fill="none" stroke="#181818" stroke-width="2" stroke-linecap="round"/>
      <path d="M -9,1 H 8 A 3,3 0 1 0 8,-5" fill="none" stroke="#181818" stroke-width="2" stroke-linecap="round"/>
      <path d="M -9,6 H 4 A 2.6,2.6 0 1 1 4,11.2" fill="none" stroke="#181818" stroke-width="2" stroke-linecap="round"/>
    </g>
    <text x="${x + 48}" y="${y + 36}" font-family="${FONT_STACK}" font-size="22" font-weight="700" fill="#181818">${esc(t.airQualityTitle)}</text>
    <text x="${x + w - 16}" y="${y + 34}" text-anchor="end" font-family="${FONT_STACK}" font-size="12" font-weight="600" fill="#464646">${esc(truncateText(badge, 15))}</text>

    <text x="${x + 16}" y="${y + 92}" font-family="${FONT_STACK}" font-size="40" font-weight="800" fill="#141414">${aqiVal !== null ? String(aqiVal) : "--"}</text>
    <text x="${x + w - 16}" y="${y + 78}" text-anchor="end" font-family="${FONT_STACK}" font-size="${aqiStatus.length > 10 ? 16 : 18.5}" font-weight="700" fill="#181818">${esc(aqiStatus)}</text>
    <text x="${x + w - 16}" y="${y + 96}" text-anchor="end" font-family="${FONT_STACK}" font-size="11.5" font-weight="500" fill="#444444">${esc(aqiSubline)}</text>

    <defs>
      <clipPath id="aqiScaleClip">
        <rect x="${scaleX}" y="${scaleY}" width="${scaleW}" height="${scaleH}" rx="5.5"/>
      </clipPath>
    </defs>
    <g clip-path="url(#aqiScaleClip)">
      <rect x="${scaleX}" y="${scaleY}" width="${segW}" height="${scaleH}" fill="#EAEAEA"/>
      <rect x="${scaleX + segW}" y="${scaleY}" width="${segW}" height="${scaleH}" fill="#CFCFCF"/>
      <rect x="${scaleX + segW * 2}" y="${scaleY}" width="${segW}" height="${scaleH}" fill="#A4A4A4"/>
      <rect x="${scaleX + segW * 3}" y="${scaleY}" width="${segW}" height="${scaleH}" fill="#686868"/>
      <rect x="${scaleX + segW * 4}" y="${scaleY}" width="${segW + 1}" height="${scaleH}" fill="#222222"/>
    </g>
    <rect x="${scaleX}" y="${scaleY}" width="${scaleW}" height="${scaleH}" rx="5.5" fill="none" stroke="#222222" stroke-width="1.5"/>
    ${
      markerX !== null
        ? `<line x1="${markerX}" y1="${scaleY - 4}" x2="${markerX}" y2="${scaleY + scaleH + 4}" stroke="#141414" stroke-width="3" stroke-linecap="round"/>`
        : ""
    }

    ${renderTile(col1X, row1Y, "PM2.5", pm25Str)}
    ${renderTile(col2X, row1Y, "PM10", pm10Str)}
    ${renderTile(col1X, row2Y, t.humidityLabel, humidityStr)}
    ${renderTile(col2X, row2Y, t.pressureLabel, pressureStr)}
  `;
}

function formatResetSubtitle(
  win: QuotaWindow,
  clampedPct: number,
  now: Date,
  lang: DashboardLanguage,
): {
  subtitle: string;
  elapsedPct: number | null;
} {
  const t = getUiStrings(lang);
  if (!win.resetsAtIso || !Number.isFinite(win.windowMinutes) || win.windowMinutes <= 0) {
    return {
      subtitle: t.quotaResetUnknown,
      elapsedPct: null,
    };
  }

  const resetDate = new Date(win.resetsAtIso);
  if (!Number.isFinite(resetDate.getTime())) {
    return {
      subtitle: t.quotaResetUnknown,
      elapsedPct: null,
    };
  }

  const remainingMin = (resetDate.getTime() - now.getTime()) / 60000;
  if (remainingMin <= 0) {
    return {
      subtitle: t.quotaResetAwaiting,
      elapsedPct: null,
    };
  }

  const elapsedPct = Math.max(
    0,
    Math.min(100, ((win.windowMinutes - remainingMin) / win.windowMinutes) * 100),
  );
  const delta = Math.round(elapsedPct - clampedPct);

  const hm = new Intl.DateTimeFormat("en-GB", {
    timeZone: KYIV_TZ,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(resetDate);

  let resetLabel = t.quotaUntil(hm);
  if (win.windowMinutes > 1440) {
    const wd = SHORT_WEEKDAYS_BY_LANG[lang][getKyivClock(resetDate).weekdayIdx] ?? "";
    resetLabel = t.quotaUntilWeekday(wd, hm);
  }

  const paceText = delta >= 0 ? t.quotaPaceSpare(delta) : t.quotaPaceOver(Math.abs(delta));
  return {
    subtitle: `${resetLabel} · ${paceText}`,
    elapsedPct,
  };
}

function renderQuotaCard(
  x: number,
  y: number,
  w: number,
  h: number,
  quota: ProviderQuota,
  now: Date,
  lang: DashboardLanguage,
): string {
  const t = getUiStrings(lang);
  const iconSvg =
    quota.icon === "claude"
      ? `<g transform="translate(${x + 26}, ${y + 30})">
           <line x1="-10" y1="0" x2="10" y2="0" stroke="#181818" stroke-width="2.6" stroke-linecap="round"/>
           <line x1="0" y1="-10" x2="0" y2="10" stroke="#181818" stroke-width="2.6" stroke-linecap="round"/>
           <line x1="-7.5" y1="-7.5" x2="7.5" y2="7.5" stroke="#181818" stroke-width="2.4" stroke-linecap="round"/>
           <line x1="-7.5" y1="7.5" x2="7.5" y2="-7.5" stroke="#181818" stroke-width="2.4" stroke-linecap="round"/>
           <line x1="-9.2" y1="-3.8" x2="9.2" y2="3.8" stroke="#181818" stroke-width="2" stroke-linecap="round"/>
           <line x1="-3.8" y1="9.2" x2="3.8" y2="-9.2" stroke="#181818" stroke-width="2" stroke-linecap="round"/>
         </g>`
      : quota.icon === "gemini"
        ? `<g transform="translate(${x + 27}, ${y + 30})">
             <path d="M 0,-12 C 1,-4 4,-1 12,0 C 4,1 1,4 0,12 C -1,4 -4,1 -12,0 C -4,-1 -1,-4 0,-12 Z" fill="#181818"/>
           </g>`
        : `<g transform="translate(${x + 15}, ${y + 18})">
             <rect x="0" y="0" width="24" height="24" rx="6" fill="#181818"/>
             <text x="4" y="16" font-family="${FONT_STACK}" font-size="11" font-weight="700" fill="#FFFFFF">&gt;_</text>
           </g>`;

  let content = `
    <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="16" fill="#C6C6C6"/>
    ${iconSvg}
    <text x="${x + 48}" y="${y + 38}" font-family="${FONT_STACK}" font-size="23" font-weight="700" fill="#181818">${esc(quota.title)}</text>
  `;

  if (quota.staleReason && quota.windows.length > 0) {
    const badge = compactStaleBadge(quota.staleReason);
    content += `
      <text x="${x + w - 14}" y="${y + 35}" text-anchor="end" font-family="${FONT_STACK}" font-size="11.5" font-weight="600" fill="#444444">${esc(truncateText(badge, 16))}</text>
    `;
  }

  if (quota.windows.length === 0) {
    const rawReason = quota.staleReason || t.quotaNoActiveData;
    const wrapped = wrapLines(rawReason, 26, 3);
    content += `
      <text x="${x + 16}" y="${y + 88}" font-family="${FONT_STACK}" font-size="14" font-weight="600" fill="#444444">${esc(t.quotaSourceStatus)}</text>
      ${wrapped
        .map(
          (line, idx) =>
            `<text x="${x + 16}" y="${y + 112 + idx * 20}" font-family="${FONT_STACK}" font-size="13.5" fill="#1E1E1E">${esc(line)}</text>`,
        )
        .join("\n")}
    `;
    return content;
  }

  const barX = x + 16;
  const barW = w - 32;
  const barH = 18;
  const rowStep = h < 252 ? 84 : 92;

  quota.windows.slice(0, 2).forEach((win, idx) => {
    const blockY = y + 72 + idx * rowStep;
    const rawPct = Number.isFinite(win.usedPct) ? win.usedPct : 0;
    const clampedPct = Math.round(Math.max(0, Math.min(100, rawPct)));
    const { subtitle, elapsedPct } = formatResetSubtitle(win, clampedPct, now, lang);
    const innerMaxW = barW - 8;
    const fillW = clampedPct === 0 ? 0 : Math.max(10, Math.round((clampedPct / 100) * innerMaxW));
    const tickSvg =
      elapsedPct !== null
        ? `<line x1="${Math.round(barX + 4 + (elapsedPct / 100) * innerMaxW)}" y1="${blockY + 6}" x2="${Math.round(barX + 4 + (elapsedPct / 100) * innerMaxW)}" y2="${blockY + barH + 18}" stroke="#141414" stroke-width="2.4"/>`
        : "";

    content += `
      <text x="${barX}" y="${blockY}" font-family="${FONT_STACK}" font-size="19" font-weight="500" fill="#2B2B2B">${esc(truncateText(win.label, 12))}</text>
      <text x="${barX + barW}" y="${blockY}" text-anchor="end" font-family="${FONT_STACK}" font-size="25" font-weight="700" fill="#141414">${clampedPct}%</text>

      <rect x="${barX}" y="${blockY + 11}" width="${barW}" height="${barH}" rx="9" fill="#DEDEDE" stroke="#222222" stroke-width="2"/>
      ${
        fillW > 0
          ? `<rect x="${barX + 4}" y="${blockY + 14}" width="${fillW}" height="${barH - 6}" rx="6" fill="#181818"/>`
          : ""
      }
      ${tickSvg}

      <text x="${barX}" y="${blockY + 48}" font-family="${FONT_STACK}" font-size="13" font-weight="500" fill="#3E3E3E">${esc(truncateText(subtitle, 30))}</text>
    `;
  });

  return content;
}

function renderSecondaryAlertPill(
  alert: DashboardData["alert"],
  x: number,
  y: number,
  w: number,
  h: number,
  lang: DashboardLanguage,
): string {
  const t = getUiStrings(lang);
  const cx = x + w / 2;
  const label = truncateText(formatRegionDisplayName(alert.regionName, lang, true), 14);
  const staleBadge = compactStaleBadge(alert.staleReason);

  if (alert.active === true) {
    const title = truncateText(t.secondaryAlertActiveTitle(label.toUpperCase()), 18);
    const subParts: string[] = [];
    if (alert.sinceText) subParts.push(t.alertSince(alert.sinceText));
    else subParts.push(t.secondaryAlertActiveFallback);
    if (staleBadge) subParts.push(staleBadge);
    return `
      <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="#1F1F1F"/>
      <text x="${cx}" y="${y + 24}" text-anchor="middle" font-family="${FONT_STACK}" font-size="${title.length > 15 ? 13 : 14}" font-weight="800" fill="#FFFFFF">${esc(title)}</text>
      <text x="${cx}" y="${y + 42}" text-anchor="middle" font-family="${FONT_STACK}" font-size="11.5" font-weight="500" fill="#E0E0E0">${esc(truncateText(subParts.join(" · "), 22))}</text>
    `;
  }

  if (alert.active === null) {
    return `
      <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="#E6E6E6" stroke="#303030" stroke-width="1.8" stroke-dasharray="6 4"/>
      <text x="${cx}" y="${y + 24}" text-anchor="middle" font-family="${FONT_STACK}" font-size="14" font-weight="700" fill="#1E1E1E">${esc(label)}</text>
      <text x="${cx}" y="${y + 42}" text-anchor="middle" font-family="${FONT_STACK}" font-size="11.5" font-weight="500" fill="#444444">${esc(t.secondaryAlertUnknown)}</text>
    `;
  }

  if (staleBadge) {
    return `
      <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="#CACACA" stroke="#4A4A4A" stroke-width="1.5" stroke-dasharray="5 3"/>
      <text x="${cx}" y="${y + 24}" text-anchor="middle" font-family="${FONT_STACK}" font-size="14" font-weight="700" fill="#222222">${esc(label)}</text>
      <text x="${cx}" y="${y + 42}" text-anchor="middle" font-family="${FONT_STACK}" font-size="11.5" font-weight="500" fill="#444444">${esc(truncateText(staleBadge, 20))}</text>
    `;
  }

  return `
    <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="#CBCBCB" stroke="#9A9A9A" stroke-width="1.4"/>
    <text x="${cx}" y="${y + 24}" text-anchor="middle" font-family="${FONT_STACK}" font-size="14.5" font-weight="700" fill="#222222">${esc(label)}</text>
    <text x="${cx}" y="${y + 42}" text-anchor="middle" font-family="${FONT_STACK}" font-size="11.5" font-weight="500" fill="#464646">${esc(t.secondaryAlertClear)}</text>
  `;
}

function renderAlertBanner(
  alert: DashboardData["alert"],
  secondaryAlert: DashboardData["secondaryAlert"],
  lang: DashboardLanguage,
): string {
  const t = getUiStrings(lang);
  const staleBadge = compactStaleBadge(alert.staleReason);
  const y = 220;
  const h = 54;
  const hasSecondary = Boolean(secondaryAlert);
  const x = 18;
  const w = hasSecondary ? 374 : 564;
  const cx = x + w / 2;
  const fullPrimary = formatRegionDisplayName(alert.regionName, lang, false);
  const shortPrimary = formatRegionDisplayName(alert.regionName, lang, true);
  const maxSubChars = hasSecondary ? 38 : 56;

  let primarySvg = "";
  if (alert.active === true) {
    const subParts = [hasSecondary ? shortPrimary : fullPrimary];
    if (alert.sinceText) subParts.push(t.alertSince(alert.sinceText));
    if (staleBadge) subParts.push(staleBadge);
    const subline = truncateText(subParts.join(" · "), maxSubChars);
    primarySvg = `
      <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="#141414"/>
      <text x="${cx}" y="${y + 25}" text-anchor="middle" font-family="${FONT_STACK}" font-size="${hasSecondary ? 19.5 : 20.5}" font-weight="800" fill="#FFFFFF">${esc(t.alertActiveTitle)}</text>
      <text x="${cx}" y="${y + 44}" text-anchor="middle" font-family="${FONT_STACK}" font-size="12.5" font-weight="500" fill="#E0E0E0">${esc(subline)}</text>
    `;
  } else if (alert.active === null) {
    const reasonLine = truncateText(
      alert.staleReason
        ? `${hasSecondary ? shortPrimary : fullPrimary} · ${alert.staleReason}`
        : hasSecondary
          ? shortPrimary
          : fullPrimary,
      maxSubChars,
    );
    primarySvg = `
      <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="#E6E6E6" stroke="#141414" stroke-width="2.5" stroke-dasharray="8 5"/>
      <text x="${cx}" y="${y + 25}" text-anchor="middle" font-family="${FONT_STACK}" font-size="${hasSecondary ? 16.5 : 18.5}" font-weight="700" fill="#141414">${esc(t.alertUnknownTitle)}</text>
      <text x="${cx}" y="${y + 44}" text-anchor="middle" font-family="${FONT_STACK}" font-size="12" font-weight="500" fill="#383838">${esc(reasonLine)}</text>
    `;
  } else if (staleBadge) {
    primarySvg = `
      <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="#C6C6C6" stroke="#303030" stroke-width="2" stroke-dasharray="6 4"/>
      <text x="${cx}" y="${y + 25}" text-anchor="middle" font-family="${FONT_STACK}" font-size="19" font-weight="700" fill="#1C1C1C">${esc(t.alertClearTitle)}</text>
      <text x="${cx}" y="${y + 44}" text-anchor="middle" font-family="${FONT_STACK}" font-size="12" font-weight="500" fill="#383838">${esc(truncateText(`${hasSecondary ? shortPrimary : fullPrimary} · ${staleBadge}`, maxSubChars))}</text>
    `;
  } else if (hasSecondary) {
    primarySvg = `
      <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="#B5B5B5"/>
      <text x="${cx}" y="${y + 25}" text-anchor="middle" font-family="${FONT_STACK}" font-size="20" font-weight="700" fill="#181818">${esc(t.alertClearTitle)}</text>
      <text x="${cx}" y="${y + 44}" text-anchor="middle" font-family="${FONT_STACK}" font-size="12.5" font-weight="500" fill="#383838">${esc(truncateText(shortPrimary, maxSubChars))}</text>
    `;
  } else {
    primarySvg = `
      <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="#B5B5B5"/>
      <text x="${cx}" y="${y + 35}" text-anchor="middle" font-family="${FONT_STACK}" font-size="22.5" font-weight="700" fill="#1E1E1E">${esc(t.alertClearTitle)}</text>
    `;
  }

  if (!secondaryAlert) {
    return primarySvg;
  }

  return `${primarySvg}\n${renderSecondaryAlertPill(secondaryAlert, 402, y, 180, h, lang)}`;
}

function renderSlotsBar(
  halfHours: SlotState[],
  barX: number,
  barY: number,
  barW: number,
  barH: number,
  clipId: string,
  rx: number,
  strokeWidth: number,
): string {
  let slotsSvg = "";
  for (let i = 0; i < 48; i++) {
    const st = halfHours[i] ?? "on";
    const fill = st === "off" ? "#1A1A1A" : st === "maybe" ? "#8E8E8E" : "#E8E8E8";
    slotsSvg += `<rect x="${barX + i * 11}" y="${barY}" width="11" height="${barH}" fill="${fill}"/>`;
  }

  let hourGridSvg = "";
  for (let h = 1; h < 24; h++) {
    const gx = barX + h * 22;
    const sw = h % 6 === 0 ? "2" : "1";
    hourGridSvg += `<line x1="${gx}" y1="${barY}" x2="${gx}" y2="${barY + barH}" stroke="#2A2A2A" stroke-width="${sw}"/>`;
  }

  return `
    <defs>
      <clipPath id="${clipId}">
        <rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" rx="${rx}"/>
      </clipPath>
    </defs>
    <g clip-path="url(#${clipId})">
      ${slotsSvg}
      ${hourGridSvg}
    </g>
    <rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" rx="${rx}" fill="none" stroke="#1E1E1E" stroke-width="${strokeWidth}"/>
  `;
}

export function buildDashboardSvg(
  data: DashboardData,
  targetWidth = 600,
  targetHeight = 800,
): string {
  const lang = data.language ?? resolveDashboardLanguage();
  const t = getUiStrings(lang);

  const safeW = Number.isFinite(targetWidth) && targetWidth > 0 ? targetWidth : 600;
  const safeH = Number.isFinite(targetHeight) && targetHeight > 0 ? targetHeight : 800;
  // Exact (non-rounded) virtual height avoids 1px blur during resvg -> sharp scaling on 758x1024 / 1072x1448 / 1264x1680
  const virtualHeight = Number(Math.max(760, Math.min(900, 600 * (safeH / safeW))).toFixed(4));
  const bottomCardY = 528;
  const bottomCardH = Number((virtualHeight - bottomCardY - 16).toFixed(2));

  const timeStr = formatHeaderTime(data.now);
  const dateStr = formatHeaderDate(data.now, lang);

  const hasValidTemp = data.weather.tempC !== null && Number.isFinite(data.weather.tempC);
  const cleanTemp = hasValidTemp ? (Math.round(data.weather.tempC as number) || 0) : null;
  const tempSign = cleanTemp !== null && cleanTemp > 0 ? "+" : "";
  const tempStr = cleanTemp === null ? "--°" : `${tempSign}${cleanTemp}°`;
  const weatherStale = compactStaleBadge(data.weather.staleReason);
  const hasApparent =
    data.weather.apparentTempC !== null &&
    data.weather.apparentTempC !== undefined &&
    Number.isFinite(data.weather.apparentTempC);
  const cleanApparent = hasApparent ? (Math.round(data.weather.apparentTempC as number) || 0) : null;
  const headerWeatherSubline =
    cleanTemp !== null && weatherStale
      ? weatherStale
      : cleanTemp !== null && cleanApparent !== null && cleanApparent !== cleanTemp
        ? t.feelsLike(formatSignedTemp(cleanApparent))
        : "";

  const batPct =
    data.batteryPct !== null && Number.isFinite(data.batteryPct)
      ? Math.round(Math.max(0, Math.min(100, data.batteryPct)))
      : null;
  const batFillW = batPct !== null ? Math.round((batPct / 100) * 24) : 0;

  const boltShift = batPct !== null && batPct >= 100 ? -14 : 0;
  const batteryWidgetSvg =
    batPct !== null
      ? `
        ${
          data.charging
            ? `<polygon points="${463 + boltShift},141 ${456 + boltShift},151 ${461 + boltShift},151 ${458 + boltShift},160 ${467 + boltShift},149 ${462 + boltShift},149" fill="#F5F5F5"/>`
            : ""
        }
        <text x="518" y="158" text-anchor="end" font-family="${FONT_STACK}" font-size="20.5" font-weight="600" fill="#CFCFCF">${batPct}%</text>
        <rect x="526" y="141" width="30" height="17" rx="3.5" fill="none" stroke="#CFCFCF" stroke-width="2"/>
        <rect x="556" y="146" width="3.5" height="7" rx="1" fill="#CFCFCF"/>
        ${
          batFillW > 0
            ? `<rect x="529" y="144" width="${batFillW}" height="11" rx="1.5" fill="#CFCFCF"/>`
            : ""
        }`
      : `
        <text x="560" y="158" text-anchor="end" font-family="${FONT_STACK}" font-size="18.5" font-weight="600" fill="#CFCFCF">${esc(t.usbPower)}</text>`;

  const holidaysLabel = truncateText(
    data.holidaysText || t.defaultDayBanner,
    68,
  );
  const holidaysFontSize =
    holidaysLabel.length > 52 ? 12.5 : holidaysLabel.length > 38 ? 14.5 : 16;

  const clk = getKyivClock(data.now);
  const dayFraction = (clk.hour * 60 + clk.minute) / 1440;

  const barX = 36;
  const barY = 364;
  const barW = 528;
  const barH = 34;
  const pointerX = Math.round(barX + dayFraction * barW);

  const outageStale = compactStaleBadge(data.outages.staleReason);
  const outageStatusLabel = truncateText(data.outages.statusText, 30);
  const outageStatusFontSize =
    outageStatusLabel.length > 22 ? 17 : outageStatusLabel.length > 17 ? 19 : 21.5;
  const todayHoursLabel = !data.outages.loadFailed
    ? `${t.todayLabel} · ${formatOutageHoursSummary(data.outages.halfHours, lang)}`
    : "";

  let outageTimelineSvg = "";
  if (data.outages.loadFailed) {
    const errDetail = truncateText(data.outages.staleReason || t.outageNoResponse, 52);
    outageTimelineSvg = `
      <rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" rx="7" fill="#E4E4E4" stroke="#1E1E1E" stroke-width="2" stroke-dasharray="7 4"/>
      <text x="300" y="${barY + 22}" text-anchor="middle" font-family="${FONT_STACK}" font-size="13.5" font-weight="600" fill="#1E1E1E">${esc(errDetail)}</text>
    `;
  } else {
    outageTimelineSvg = `
      <polygon points="${pointerX - 7},${barY - 12} ${pointerX + 7},${barY - 12} ${pointerX},${barY - 2}" fill="#141414"/>
      ${renderSlotsBar(data.outages.halfHours, barX, barY, barW, barH, "outageClip", 7, 2)}
    `;
  }

  const tomorrow = data.outages.tomorrow;
  const tomorrowBarY = 456;
  const tomorrowBarH = 24;
  const tomorrowTitle = tomorrow ? t.tomorrowWithDate(tomorrow.dateLabel) : t.tomorrowLabel;
  const tomorrowStatus = tomorrow ? truncateText(tomorrow.statusText, 36) : t.tomorrowNotPublished;
  const tomorrowBarSvg = tomorrow
    ? renderSlotsBar(tomorrow.halfHours, barX, tomorrowBarY, barW, tomorrowBarH, "outageTomorrowClip", 6, 1.5)
    : `
      <rect x="${barX}" y="${tomorrowBarY}" width="${barW}" height="${tomorrowBarH}" rx="6" fill="#DCDCDC" stroke="#555555" stroke-width="1.4" stroke-dasharray="6 4"/>
      <text x="300" y="${tomorrowBarY + 16}" text-anchor="middle" font-family="${FONT_STACK}" font-size="12" font-weight="500" fill="#464646">${esc(t.tomorrowWaitingGrid)}</text>
    `;

  const useQuotas =
    data.bottomMode === "quotas" ||
    (data.bottomMode === undefined &&
      Boolean(data.leftQuota || data.rightQuota) &&
      !data.airQuality &&
      !data.weather.daily?.length);

  const bottomCardsSvg =
    useQuotas && data.leftQuota && data.rightQuota
      ? `
        ${renderQuotaCard(18, bottomCardY, 274, bottomCardH, data.leftQuota, data.now, lang)}
        ${renderQuotaCard(308, bottomCardY, 274, bottomCardH, data.rightQuota, data.now, lang)}
      `
      : `
        ${renderForecastCard(18, bottomCardY, 274, bottomCardH, data.weather, lang)}
        ${renderAirQualityCard(308, bottomCardY, 274, bottomCardH, data.airQuality, data.weather, lang)}
      `;

  const refreshBadgeSvg = (() => {
    const sec = data.refreshIntervalSec;
    if (data.charging || !sec || !Number.isFinite(sec) || sec <= 60) return "";
    const mins = Math.max(1, Math.round(sec / 60));
    const label = mins >= 60 && mins % 60 === 0
      ? mins === 60
        ? t.refreshHourly
        : t.refreshEveryHours(mins / 60)
      : t.refreshEveryMinutes(mins);
    const pillW = Math.min(260, Math.max(144, Math.round(label.length * 7.8 + 36)));
    return `
      <rect x="38" y="113" width="${pillW}" height="21" rx="10.5" fill="#323232" stroke="#585858" stroke-width="1"/>
      <g transform="translate(50, 123.5)">
        <path d="M 3.2,-2.2 A 3.8,3.8 0 1 0 3.7,1.4" fill="none" stroke="#D4D4D4" stroke-width="1.35" stroke-linecap="round"/>
        <polyline points="1.4,-2.3 3.7,-2.4 3.4,-0.2" fill="none" stroke="#D4D4D4" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>
      </g>
      <text x="60" y="127.5" font-family="${FONT_STACK}" font-size="11.5" font-weight="600" fill="#DCDCDC">${esc(label)}</text>
    `;
  })();

  const legendX2 = lang === "uk" ? 150 : 126;
  const legendX3 = lang === "uk" ? 316 : 254;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 ${virtualHeight}" width="600" height="${virtualHeight}">
    <rect x="0" y="0" width="600" height="${virtualHeight}" fill="#DCDCDC"/>

    <!-- 1. Dark header -->
    <rect x="18" y="16" width="564" height="166" rx="18" fill="#1F1F1F"/>
    <text x="38" y="102" font-family="${FONT_STACK}" font-size="82" font-weight="800" letter-spacing="-2" fill="#F5F5F5">${esc(timeStr)}</text>
    ${refreshBadgeSvg}

    <text x="560" y="72" text-anchor="end" font-family="${FONT_STACK}" font-size="44" font-weight="700" fill="#F5F5F5">${esc(tempStr)}</text>
    <text x="560" y="99" text-anchor="end" font-family="${FONT_STACK}" font-size="15.5" font-weight="500" fill="#BDBDBD">${esc(truncateText(data.weather.description, 24))}</text>
    ${
      headerWeatherSubline
        ? `<text x="560" y="118" text-anchor="end" font-family="${FONT_STACK}" font-size="12.5" font-weight="500" fill="#A0A0A0">${esc(truncateText(headerWeatherSubline, 24))}</text>`
        : ""
    }

    <text x="38" y="158" font-family="${FONT_STACK}" font-size="20.5" font-weight="500" fill="#CFCFCF">${esc(truncateText(dateStr, 28))}</text>
    ${batteryWidgetSvg}

    <!-- 2. Holidays / day events line -->
    <text x="300" y="206" text-anchor="middle" font-family="${FONT_STACK}" font-size="${holidaysFontSize}" font-weight="600" fill="#363636">${esc(holidaysLabel)}</text>

    <!-- 3. Air-raid alert banner -->
    ${renderAlertBanner(data.alert, data.secondaryAlert, lang)}

    <!-- 4. Power outage schedule card (Today + Tomorrow + hours summary) -->
    <rect x="18" y="288" width="564" height="226" rx="16" fill="#C6C6C6"/>
    <text x="36" y="320" font-family="${FONT_STACK}" font-size="22" font-weight="700" fill="#181818">${esc(t.queueLabel(truncateText(data.outages.queue, 8)))}</text>
    <text x="564" y="320" text-anchor="end" font-family="${FONT_STACK}" font-size="${outageStatusFontSize}" font-weight="700" fill="#262626">${esc(outageStatusLabel)}</text>

    ${
      todayHoursLabel
        ? `<text x="36" y="340" font-family="${FONT_STACK}" font-size="13" font-weight="600" fill="#363636">${esc(truncateText(todayHoursLabel, 44))}</text>`
        : ""
    }
    ${
      outageStale && !data.outages.loadFailed
        ? `<text x="564" y="340" text-anchor="end" font-family="${FONT_STACK}" font-size="12" font-weight="500" fill="#444444">${esc(truncateText(outageStale, 20))}</text>`
        : ""
    }

    ${outageTimelineSvg}

    <text x="${barX}" y="${barY + 50}" font-family="${FONT_STACK}" font-size="14" font-weight="600" fill="#424242">00</text>
    <text x="${barX + 132}" y="${barY + 50}" text-anchor="middle" font-family="${FONT_STACK}" font-size="14" font-weight="600" fill="#424242">06</text>
    <text x="${barX + 264}" y="${barY + 50}" text-anchor="middle" font-family="${FONT_STACK}" font-size="14" font-weight="600" fill="#424242">12</text>
    <text x="${barX + 396}" y="${barY + 50}" text-anchor="middle" font-family="${FONT_STACK}" font-size="14" font-weight="600" fill="#424242">18</text>
    <text x="${barX + 528}" y="${barY + 50}" text-anchor="end" font-family="${FONT_STACK}" font-size="14" font-weight="600" fill="#424242">24</text>

    <line x1="36" y1="424" x2="564" y2="424" stroke="#A6A6A6" stroke-width="1"/>

    <text x="36" y="445" font-family="${FONT_STACK}" font-size="14.5" font-weight="700" fill="#222222">${esc(tomorrowTitle)}</text>
    <text x="564" y="445" text-anchor="end" font-family="${FONT_STACK}" font-size="13.5" font-weight="600" fill="${tomorrow ? "#2C2C2C" : "#4A4A4A"}">${esc(tomorrowStatus)}</text>
    ${tomorrowBarSvg}

    <!-- Schedule legend -->
    <rect x="36" y="492" width="10" height="10" rx="2" fill="#1A1A1A"/>
    <text x="51" y="501" font-family="${FONT_STACK}" font-size="11.5" font-weight="500" fill="#3C3C3C">${esc(t.legendNoPower)}</text>
    <rect x="${legendX2}" y="492" width="10" height="10" rx="2" fill="#8E8E8E"/>
    <text x="${legendX2 + 15}" y="501" font-family="${FONT_STACK}" font-size="11.5" font-weight="500" fill="#3C3C3C">${esc(t.legendPossibleOutage)}</text>
    <rect x="${legendX3}" y="492" width="10" height="10" rx="2" fill="#E8E8E8" stroke="#303030" stroke-width="1"/>
    <text x="${legendX3 + 15}" y="501" font-family="${FONT_STACK}" font-size="11.5" font-weight="500" fill="#3C3C3C">${esc(t.legendPowerOn)}</text>

    <!-- 5. Two bottom cards -->
    ${bottomCardsSvg}
  </svg>`;
}

// Cap native libvips/sharp cache so server RSS on Raspberry Pi stays flat over weeks
sharp.cache({ memory: 32, files: 0, items: 10 });

let cachedFontConfig: { customDir: string; fontDirs: string[]; defaultFontFamily: string } | null = null;

function resolveFontConfig(): { fontDirs: string[]; defaultFontFamily: string } {
  const customDir = process.env.FONT_DIR || "./fonts";
  if (cachedFontConfig && cachedFontConfig.customDir === customDir) {
    return cachedFontConfig;
  }

  const candidateDirs = [customDir, "/usr/share/fonts"];
  const fontDirs = candidateDirs.filter((dir) => existsSync(dir));

  let hasCustomInter = false;
  if (existsSync(customDir)) {
    try {
      hasCustomInter = readdirSync(customDir).some((f) => /inter.*\.(ttf|otf|woff2?)$/i.test(f));
    } catch {
      hasCustomInter = false;
    }
  }

  cachedFontConfig = {
    customDir,
    fontDirs,
    defaultFontFamily: hasCustomInter ? "Inter" : "DejaVu Sans",
  };
  return cachedFontConfig;
}

export async function renderKindlePng(
  data: DashboardData,
  targetWidth: number,
  targetHeight: number,
): Promise<Buffer> {
  const safeW = Math.round(Math.min(2400, Math.max(300, Number.isFinite(targetWidth) ? targetWidth : 600)));
  const safeH = Math.round(Math.min(3200, Math.max(400, Number.isFinite(targetHeight) ? targetHeight : 800)));

  const svg = buildDashboardSvg(data, safeW, safeH);
  const { fontDirs, defaultFontFamily } = resolveFontConfig();

  const resvg = new Resvg(svg, {
    fitTo: { mode: "width", value: safeW },
    font: {
      loadSystemFonts: true,
      fontDirs,
      defaultFontFamily,
    },
  });

  const rendered = resvg.render();
  const rgbaPng = rendered.asPng();

  let pipeline = sharp(rgbaPng);
  if (rendered.width !== safeW || rendered.height !== safeH) {
    pipeline = pipeline.resize(safeW, safeH, {
      fit: "contain",
      background: "#DCDCDC",
    });
  }

  // Strict 8-bit 1-channel Grayscale (colorType=0) non-interlaced PNG for Kindle FBInk / eips
  return pipeline
    .flatten({ background: "#DCDCDC" })
    .toColourspace("b-w")
    .png({
      compressionLevel: 9,
      progressive: false,
      palette: false,
    })
    .toBuffer();
}
