import { Resvg } from "@resvg/resvg-js";
import sharp from "sharp";
import { getKyivClock } from "./collectors";
import type { DashboardData, ProviderQuota, QuotaWindow } from "./types";

const KYIV_TZ = "Europe/Kyiv";
const SHORT_WEEKDAYS = ["нд", "пн", "вт", "ср", "чт", "пт", "сб"];

function esc(str: string): string {
  return str
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatHeaderTime(date: Date): string {
  return new Intl.DateTimeFormat("uk-UA", {
    timeZone: KYIV_TZ,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

function formatHeaderDate(date: Date): string {
  return new Intl.DateTimeFormat("uk-UA", {
    timeZone: KYIV_TZ,
    weekday: "long",
    day: "numeric",
    month: "long",
  }).format(date);
}

function formatResetSubtitle(win: QuotaWindow, now: Date): {
  subtitle: string;
  elapsedPct: number;
} {
  const resetDate = new Date(win.resetsAtIso);
  const remainingMin = Math.max(0, (resetDate.getTime() - now.getTime()) / 60000);
  const elapsedPct = Math.max(
    0,
    Math.min(100, ((win.windowMinutes - remainingMin) / win.windowMinutes) * 100),
  );
  const delta = Math.round(elapsedPct - win.usedPct);

  const hm = new Intl.DateTimeFormat("uk-UA", {
    timeZone: KYIV_TZ,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(resetDate);

  let resetLabel = `до ${hm}`;
  if (win.windowMinutes > 1440) {
    const wd = SHORT_WEEKDAYS[getKyivClock(resetDate).weekdayIdx];
    resetLabel = `до ${wd} ${hm}`;
  }

  const paceText = delta >= 0 ? `запас ${delta}%` : `перебір ${Math.abs(delta)}%`;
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
): string {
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
      : `<g transform="translate(${x + 15}, ${y + 18})">
           <rect x="0" y="0" width="24" height="24" rx="6" fill="#181818"/>
           <text x="4" y="16" font-family="Inter, DejaVu Sans, sans-serif" font-size="11" font-weight="700" fill="#FFFFFF">&gt;_</text>
         </g>`;

  let content = `
    <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="16" fill="#C6C6C6"/>
    ${iconSvg}
    <text x="${x + 48}" y="${y + 38}" font-family="Inter, DejaVu Sans, sans-serif" font-size="24" font-weight="700" fill="#181818">${esc(quota.title)}</text>
  `;

  if (quota.staleReason && quota.windows.length > 0) {
    content += `
      <text x="${x + w - 14}" y="${y + 36}" text-anchor="end" font-family="Inter, DejaVu Sans, sans-serif" font-size="12" font-weight="500" fill="#505050">${esc(quota.staleReason.slice(0, 15))}</text>
    `;
  }

  if (quota.windows.length === 0) {
    const reason = quota.staleReason ? esc(quota.staleReason.slice(0, 34)) : "немає активних даних";
    content += `
      <text x="${x + 16}" y="${y + 92}" font-family="Inter, DejaVu Sans, sans-serif" font-size="15" fill="#444444">Статус джерела:</text>
      <text x="${x + 16}" y="${y + 116}" font-family="Inter, DejaVu Sans, sans-serif" font-size="14" fill="#222222">${reason}</text>
    `;
    return content;
  }

  const barX = x + 16;
  const barW = w - 32;
  const barH = 18;

  quota.windows.slice(0, 2).forEach((win, idx) => {
    const blockY = y + 78 + idx * 102;
    const { subtitle, elapsedPct } = formatResetSubtitle(win, now);
    const clampedPct = Math.max(0, Math.min(100, win.usedPct));
    const innerMaxW = barW - 8;
    const fillW = clampedPct === 0 ? 0 : Math.max(10, Math.round((clampedPct / 100) * innerMaxW));
    const tickX = Math.round(barX + 4 + (elapsedPct / 100) * innerMaxW);

    content += `
      <text x="${barX}" y="${blockY}" font-family="Inter, DejaVu Sans, sans-serif" font-size="20" font-weight="500" fill="#2B2B2B">${esc(win.label)}</text>
      <text x="${barX + barW}" y="${blockY}" text-anchor="end" font-family="Inter, DejaVu Sans, sans-serif" font-size="28" font-weight="700" fill="#141414">${clampedPct}%</text>

      <rect x="${barX}" y="${blockY + 12}" width="${barW}" height="${barH}" rx="9" fill="#DEDEDE" stroke="#222222" stroke-width="2"/>
      ${
        fillW > 0
          ? `<rect x="${barX + 4}" y="${blockY + 15}" width="${fillW}" height="${barH - 6}" rx="6" fill="#181818"/>`
          : ""
      }
      <line x1="${tickX}" y1="${blockY + 6}" x2="${tickX}" y2="${blockY + barH + 18}" stroke="#141414" stroke-width="2.4"/>

      <text x="${barX}" y="${blockY + 52}" font-family="Inter, DejaVu Sans, sans-serif" font-size="15" font-weight="500" fill="#4A4A4A">${esc(subtitle)}</text>
    `;
  });

  return content;
}

export function buildDashboardSvg(
  data: DashboardData,
  targetWidth = 600,
  targetHeight = 800,
): string {
  const virtualHeight = Math.max(
    750,
    Math.min(900, Math.round(600 * (targetHeight / targetWidth))),
  );
  const quotaCardH = virtualHeight - 512;

  const timeStr = formatHeaderTime(data.now);
  const dateStr = formatHeaderDate(data.now);
  const tempSign = data.weather.tempC > 0 ? "+" : "";
  const tempStr = data.weather.staleReason ? "--°" : `${tempSign}${data.weather.tempC}°`;

  const batPct = data.batteryPct !== null ? Math.max(0, Math.min(100, data.batteryPct)) : null;
  const batFillW = batPct !== null ? Math.round((batPct / 100) * 24) : 0;
  const batText = batPct !== null ? `${batPct}%${data.charging ? " ⚡" : ""}` : "USB";

  const clk = getKyivClock(data.now);
  const dayFraction = (clk.hour * 60 + clk.minute) / 1440;

  const barX = 36;
  const barY = 398;
  const barW = 528;
  const barH = 38;
  const pointerX = Math.round(barX + dayFraction * barW);

  let slotsSvg = "";
  for (let i = 0; i < 48; i++) {
    const st = data.outages.halfHours[i] ?? "on";
    const fill = st === "off" ? "#1A1A1A" : st === "maybe" ? "#8E8E8E" : "#E8E8E8";
    slotsSvg += `<rect x="${barX + i * 11}" y="${barY}" width="11" height="${barH}" fill="${fill}"/>`;
  }

  let hourGridSvg = "";
  for (let h = 1; h < 24; h++) {
    const gx = barX + h * 22;
    const strokeW = h % 6 === 0 ? "2" : "1";
    hourGridSvg += `<line x1="${gx}" y1="${barY}" x2="${gx}" y2="${barY + barH}" stroke="#2A2A2A" stroke-width="${strokeW}"/>`;
  }

  const alertBg = data.alert.active ? "#141414" : "#B5B5B5";
  const alertFg = data.alert.active ? "#FFFFFF" : "#1E1E1E";
  const alertLabel = data.alert.staleReason
    ? `Статус тривоги недоступний (${data.alert.staleReason.slice(0, 26)})`
    : data.alert.active
      ? `ПОВІТРЯНА ТРИВОГА · ${data.alert.regionName}${data.alert.sinceText ? ` (з ${data.alert.sinceText})` : ""}`
      : "Тривоги немає";

  const outageHeaderLeft = data.outages.staleReason && !data.outages.staleReason.startsWith("збій")
    ? `Черга ${data.outages.queue} (${data.outages.staleReason.slice(0, 12)})`
    : `Черга ${data.outages.queue}`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 ${virtualHeight}" width="600" height="${virtualHeight}">
    <rect x="0" y="0" width="600" height="${virtualHeight}" fill="#DCDCDC"/>

    <!-- 1. Темний хедер -->
    <rect x="18" y="18" width="564" height="172" rx="18" fill="#1F1F1F"/>
    <text x="38" y="108" font-family="Inter, DejaVu Sans, sans-serif" font-size="84" font-weight="800" letter-spacing="-2" fill="#F5F5F5">${esc(timeStr)}</text>

    <text x="560" y="76" text-anchor="end" font-family="Inter, DejaVu Sans, sans-serif" font-size="44" font-weight="700" fill="#F5F5F5">${esc(tempStr)}</text>
    <text x="560" y="104" text-anchor="end" font-family="Inter, DejaVu Sans, sans-serif" font-size="18" font-weight="500" fill="#BDBDBD">${esc(data.weather.description)}</text>

    <text x="38" y="166" font-family="Inter, DejaVu Sans, sans-serif" font-size="22" font-weight="500" fill="#CFCFCF">${esc(dateStr)}</text>

    <text x="516" y="166" text-anchor="end" font-family="Inter, DejaVu Sans, sans-serif" font-size="21" font-weight="600" fill="#CFCFCF">${esc(batText)}</text>
    <rect x="526" y="149" width="30" height="17" rx="3.5" fill="none" stroke="#CFCFCF" stroke-width="2"/>
    <rect x="556" y="154" width="3.5" height="7" rx="1" fill="#CFCFCF"/>
    ${
      batFillW > 0
        ? `<rect x="529" y="152" width="${batFillW}" height="11" rx="1.5" fill="#CFCFCF"/>`
        : ""
    }

    <!-- 2. Рядок свят / подій дня -->
    <text x="300" y="222" text-anchor="middle" font-family="Inter, DejaVu Sans, sans-serif" font-size="17" font-weight="600" fill="#363636">${esc(data.holidaysText || "Спокійного та продуктивного дня")}</text>

    <!-- 3. Плашка повітряної тривоги -->
    <rect x="18" y="242" width="564" height="58" rx="14" fill="${alertBg}"/>
    <text x="300" y="279" text-anchor="middle" font-family="Inter, DejaVu Sans, sans-serif" font-size="24" font-weight="700" fill="${alertFg}">${esc(alertLabel)}</text>

    <!-- 4. Картка графіка відключень -->
    <rect x="18" y="316" width="564" height="162" rx="16" fill="#C6C6C6"/>
    <text x="36" y="358" font-family="Inter, DejaVu Sans, sans-serif" font-size="23" font-weight="700" fill="#181818">${esc(outageHeaderLeft)}</text>
    <text x="564" y="358" text-anchor="end" font-family="Inter, DejaVu Sans, sans-serif" font-size="23" font-weight="700" fill="#262626">${esc(data.outages.statusText)}</text>

    <polygon points="${pointerX - 8},${barY - 14} ${pointerX + 8},${barY - 14} ${pointerX},${barY - 3}" fill="#141414"/>

    <defs>
      <clipPath id="outageClip">
        <rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" rx="7"/>
      </clipPath>
    </defs>
    <g clip-path="url(#outageClip)">
      ${slotsSvg}
      ${hourGridSvg}
    </g>
    <rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" rx="7" fill="none" stroke="#1E1E1E" stroke-width="2"/>

    <text x="${barX}" y="${barY + 60}" font-family="Inter, DejaVu Sans, sans-serif" font-size="16" font-weight="600" fill="#424242">00</text>
    <text x="${barX + 132}" y="${barY + 60}" text-anchor="middle" font-family="Inter, DejaVu Sans, sans-serif" font-size="16" font-weight="600" fill="#424242">06</text>
    <text x="${barX + 264}" y="${barY + 60}" text-anchor="middle" font-family="Inter, DejaVu Sans, sans-serif" font-size="16" font-weight="600" fill="#424242">12</text>
    <text x="${barX + 396}" y="${barY + 60}" text-anchor="middle" font-family="Inter, DejaVu Sans, sans-serif" font-size="16" font-weight="600" fill="#424242">18</text>
    <text x="${barX + 528}" y="${barY + 60}" text-anchor="end" font-family="Inter, DejaVu Sans, sans-serif" font-size="16" font-weight="600" fill="#424242">24</text>

    <!-- 5. Дві нижні картки квот AI -->
    ${renderQuotaCard(18, 494, 274, quotaCardH, data.leftQuota, data.now)}
    ${renderQuotaCard(308, 494, 274, quotaCardH, data.rightQuota, data.now)}
  </svg>`;
}

export async function renderKindlePng(
  data: DashboardData,
  targetWidth: number,
  targetHeight: number,
): Promise<Buffer> {
  const svg = buildDashboardSvg(data, targetWidth, targetHeight);

  const resvg = new Resvg(svg, {
    fitTo: { mode: "width", value: targetWidth },
    font: {
      loadSystemFonts: true,
      fontDirs: [process.env.FONT_DIR || "./fonts", "/usr/share/fonts"],
      defaultFontFamily: "Inter",
    },
  });

  const rgbaPng = resvg.render().asPng();

  return sharp(rgbaPng)
    .resize(targetWidth, targetHeight, {
      fit: "contain",
      background: "#DCDCDC",
    })
    .grayscale()
    .removeAlpha()
    .png({
      compressionLevel: 9,
      progressive: false,
      palette: false,
    })
    .toBuffer();
}
