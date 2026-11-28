import { existsSync, readdirSync } from "node:fs";
import { Resvg } from "@resvg/resvg-js";
import sharp from "sharp";
import { getKyivClock } from "./collectors";
import type { DashboardData, ProviderQuota, QuotaWindow } from "./types";

const KYIV_TZ = "Europe/Kyiv";
const SHORT_WEEKDAYS = ["нд", "пн", "вт", "ср", "чт", "пт", "сб"];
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
    /(кеш \d{2}:\d{2}|знімок \d{2}:\d{2}|пуш \d+ хв тому|ручний кеш \d{2}:\d{2}|ручний за \d{4}-\d{2}-\d{2})/,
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

function formatResetSubtitle(
  win: QuotaWindow,
  clampedPct: number,
  now: Date,
): {
  subtitle: string;
  elapsedPct: number | null;
} {
  if (!win.resetsAtIso || !Number.isFinite(win.windowMinutes) || win.windowMinutes <= 0) {
    return {
      subtitle: "час скидання невідомий",
      elapsedPct: null,
    };
  }

  const resetDate = new Date(win.resetsAtIso);
  if (!Number.isFinite(resetDate.getTime())) {
    return {
      subtitle: "час скидання невідомий",
      elapsedPct: null,
    };
  }

  const remainingMin = (resetDate.getTime() - now.getTime()) / 60000;
  if (remainingMin <= 0) {
    return {
      subtitle: "скинуто · очікує оновлення",
      elapsedPct: null,
    };
  }

  const elapsedPct = Math.max(
    0,
    Math.min(100, ((win.windowMinutes - remainingMin) / win.windowMinutes) * 100),
  );
  const delta = Math.round(elapsedPct - clampedPct);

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
    const rawReason = quota.staleReason || "немає активних даних";
    const wrapped = wrapLines(rawReason, 26, 3);
    content += `
      <text x="${x + 16}" y="${y + 88}" font-family="${FONT_STACK}" font-size="14" font-weight="600" fill="#444444">Статус джерела:</text>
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
  const rowStep = h < 252 ? 92 : 100;

  quota.windows.slice(0, 2).forEach((win, idx) => {
    const blockY = y + 76 + idx * rowStep;
    const rawPct = Number.isFinite(win.usedPct) ? win.usedPct : 0;
    const clampedPct = Math.round(Math.max(0, Math.min(100, rawPct)));
    const { subtitle, elapsedPct } = formatResetSubtitle(win, clampedPct, now);
    const innerMaxW = barW - 8;
    const fillW = clampedPct === 0 ? 0 : Math.max(10, Math.round((clampedPct / 100) * innerMaxW));
    const tickSvg =
      elapsedPct !== null
        ? `<line x1="${Math.round(barX + 4 + (elapsedPct / 100) * innerMaxW)}" y1="${blockY + 6}" x2="${Math.round(barX + 4 + (elapsedPct / 100) * innerMaxW)}" y2="${blockY + barH + 18}" stroke="#141414" stroke-width="2.4"/>`
        : "";

    content += `
      <text x="${barX}" y="${blockY}" font-family="${FONT_STACK}" font-size="19" font-weight="500" fill="#2B2B2B">${esc(truncateText(win.label, 12))}</text>
      <text x="${barX + barW}" y="${blockY}" text-anchor="end" font-family="${FONT_STACK}" font-size="26" font-weight="700" fill="#141414">${clampedPct}%</text>

      <rect x="${barX}" y="${blockY + 12}" width="${barW}" height="${barH}" rx="9" fill="#DEDEDE" stroke="#222222" stroke-width="2"/>
      ${
        fillW > 0
          ? `<rect x="${barX + 4}" y="${blockY + 15}" width="${fillW}" height="${barH - 6}" rx="6" fill="#181818"/>`
          : ""
      }
      ${tickSvg}

      <text x="${barX}" y="${blockY + 50}" font-family="${FONT_STACK}" font-size="13.5" font-weight="500" fill="#3E3E3E">${esc(truncateText(subtitle, 30))}</text>
    `;
  });

  return content;
}

function renderAlertBanner(alert: DashboardData["alert"]): string {
  const staleBadge = compactStaleBadge(alert.staleReason);

  if (alert.active === true) {
    const subParts = [alert.regionName];
    if (alert.sinceText) subParts.push(`з ${alert.sinceText}`);
    if (staleBadge) subParts.push(staleBadge);
    const subline = truncateText(subParts.join(" · "), 56);
    return `
      <rect x="18" y="242" width="564" height="58" rx="14" fill="#141414"/>
      <text x="300" y="268" text-anchor="middle" font-family="${FONT_STACK}" font-size="21" font-weight="800" fill="#FFFFFF">ПОВІТРЯНА ТРИВОГА</text>
      <text x="300" y="289" text-anchor="middle" font-family="${FONT_STACK}" font-size="13.5" font-weight="500" fill="#E0E0E0">${esc(subline)}</text>
    `;
  }

  if (alert.active === null) {
    const reasonLine = truncateText(
      alert.staleReason ? `${alert.regionName} · ${alert.staleReason}` : alert.regionName,
      58,
    );
    return `
      <rect x="18" y="242" width="564" height="58" rx="14" fill="#E6E6E6" stroke="#141414" stroke-width="2.5" stroke-dasharray="8 5"/>
      <text x="300" y="268" text-anchor="middle" font-family="${FONT_STACK}" font-size="19" font-weight="700" fill="#141414">СТАТУС ТРИВОГИ НЕВІДОМИЙ</text>
      <text x="300" y="289" text-anchor="middle" font-family="${FONT_STACK}" font-size="13" font-weight="500" fill="#383838">${esc(reasonLine)}</text>
    `;
  }

  if (staleBadge) {
    return `
      <rect x="18" y="242" width="564" height="58" rx="14" fill="#C6C6C6" stroke="#303030" stroke-width="2" stroke-dasharray="6 4"/>
      <text x="300" y="268" text-anchor="middle" font-family="${FONT_STACK}" font-size="20" font-weight="700" fill="#1C1C1C">Тривоги немає</text>
      <text x="300" y="289" text-anchor="middle" font-family="${FONT_STACK}" font-size="13" font-weight="500" fill="#383838">${esc(truncateText(`${alert.regionName} · ${staleBadge}`, 56))}</text>
    `;
  }

  return `
    <rect x="18" y="242" width="564" height="58" rx="14" fill="#B5B5B5"/>
    <text x="300" y="279" text-anchor="middle" font-family="${FONT_STACK}" font-size="23" font-weight="700" fill="#1E1E1E">Тривоги немає</text>
  `;
}

export function buildDashboardSvg(
  data: DashboardData,
  targetWidth = 600,
  targetHeight = 800,
): string {
  const safeW = Number.isFinite(targetWidth) && targetWidth > 0 ? targetWidth : 600;
  const safeH = Number.isFinite(targetHeight) && targetHeight > 0 ? targetHeight : 800;
  // Точна (не округлена до цілого) віртуальна висота усуває 1px blur при resvg -> sharp на 758x1024 / 1072x1448 / 1264x1680
  const virtualHeight = Number(Math.max(760, Math.min(900, 600 * (safeH / safeW))).toFixed(4));
  const quotaCardH = Number((virtualHeight - 512).toFixed(2));

  const timeStr = formatHeaderTime(data.now);
  const dateStr = formatHeaderDate(data.now);

  const hasValidTemp = data.weather.tempC !== null && Number.isFinite(data.weather.tempC);
  const cleanTemp = hasValidTemp ? (Math.round(data.weather.tempC as number) || 0) : null;
  const tempSign = cleanTemp !== null && cleanTemp > 0 ? "+" : "";
  const tempStr = cleanTemp === null ? "--°" : `${tempSign}${cleanTemp}°`;
  const weatherStale = compactStaleBadge(data.weather.staleReason);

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
            ? `<polygon points="${463 + boltShift},149 ${456 + boltShift},159 ${461 + boltShift},159 ${458 + boltShift},168 ${467 + boltShift},157 ${462 + boltShift},157" fill="#F5F5F5"/>`
            : ""
        }
        <text x="518" y="166" text-anchor="end" font-family="${FONT_STACK}" font-size="21" font-weight="600" fill="#CFCFCF">${batPct}%</text>
        <rect x="526" y="149" width="30" height="17" rx="3.5" fill="none" stroke="#CFCFCF" stroke-width="2"/>
        <rect x="556" y="154" width="3.5" height="7" rx="1" fill="#CFCFCF"/>
        ${
          batFillW > 0
            ? `<rect x="529" y="152" width="${batFillW}" height="11" rx="1.5" fill="#CFCFCF"/>`
            : ""
        }`
      : `
        <text x="560" y="166" text-anchor="end" font-family="${FONT_STACK}" font-size="19" font-weight="600" fill="#CFCFCF">USB живлення</text>`;

  const holidaysLabel = truncateText(
    data.holidaysText || "Спокійного та продуктивного дня",
    68,
  );
  const holidaysFontSize =
    holidaysLabel.length > 52 ? 12.5 : holidaysLabel.length > 38 ? 14.5 : 16.5;

  const clk = getKyivClock(data.now);
  const dayFraction = (clk.hour * 60 + clk.minute) / 1440;

  const barX = 36;
  const barY = 398;
  const barW = 528;
  const barH = 38;
  const pointerX = Math.round(barX + dayFraction * barW);

  const outageStale = compactStaleBadge(data.outages.staleReason);
  const outageStatusLabel = truncateText(data.outages.statusText, 30);
  const outageStatusFontSize =
    outageStatusLabel.length > 22 ? 17.5 : outageStatusLabel.length > 17 ? 19.5 : 22;

  let outageTimelineSvg = "";
  if (data.outages.loadFailed) {
    const errDetail = truncateText(data.outages.staleReason || "немає відповіді від джерела", 52);
    outageTimelineSvg = `
      <rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" rx="7" fill="#E4E4E4" stroke="#1E1E1E" stroke-width="2" stroke-dasharray="7 4"/>
      <text x="300" y="${barY + 24}" text-anchor="middle" font-family="${FONT_STACK}" font-size="14" font-weight="600" fill="#1E1E1E">${esc(errDetail)}</text>
    `;
  } else {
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

    outageTimelineSvg = `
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
    `;
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 ${virtualHeight}" width="600" height="${virtualHeight}">
    <rect x="0" y="0" width="600" height="${virtualHeight}" fill="#DCDCDC"/>

    <!-- 1. Темний хедер -->
    <rect x="18" y="18" width="564" height="172" rx="18" fill="#1F1F1F"/>
    <text x="38" y="108" font-family="${FONT_STACK}" font-size="84" font-weight="800" letter-spacing="-2" fill="#F5F5F5">${esc(timeStr)}</text>

    <text x="560" y="76" text-anchor="end" font-family="${FONT_STACK}" font-size="44" font-weight="700" fill="#F5F5F5">${esc(tempStr)}</text>
    <text x="560" y="104" text-anchor="end" font-family="${FONT_STACK}" font-size="16" font-weight="500" fill="#BDBDBD">${esc(truncateText(data.weather.description, 24))}</text>
    ${
      cleanTemp !== null && weatherStale
        ? `<text x="560" y="123" text-anchor="end" font-family="${FONT_STACK}" font-size="12.5" font-weight="500" fill="#9E9E9E">${esc(truncateText(weatherStale, 24))}</text>`
        : ""
    }

    <text x="38" y="166" font-family="${FONT_STACK}" font-size="21" font-weight="500" fill="#CFCFCF">${esc(truncateText(dateStr, 28))}</text>
    ${batteryWidgetSvg}

    <!-- 2. Рядок свят / подій дня -->
    <text x="300" y="222" text-anchor="middle" font-family="${FONT_STACK}" font-size="${holidaysFontSize}" font-weight="600" fill="#363636">${esc(holidaysLabel)}</text>

    <!-- 3. Плашка повітряної тривоги -->
    ${renderAlertBanner(data.alert)}

    <!-- 4. Картка графіка відключень -->
    <rect x="18" y="316" width="564" height="162" rx="16" fill="#C6C6C6"/>
    <text x="36" y="356" font-family="${FONT_STACK}" font-size="22" font-weight="700" fill="#181818">Черга ${esc(truncateText(data.outages.queue, 8))}</text>
    ${
      outageStale && !data.outages.loadFailed
        ? `<text x="36" y="375" font-family="${FONT_STACK}" font-size="12" font-weight="500" fill="#444444">${esc(truncateText(outageStale, 24))}</text>`
        : ""
    }
    <text x="564" y="356" text-anchor="end" font-family="${FONT_STACK}" font-size="${outageStatusFontSize}" font-weight="700" fill="#262626">${esc(outageStatusLabel)}</text>

    ${outageTimelineSvg}

    <text x="${barX}" y="${barY + 60}" font-family="${FONT_STACK}" font-size="16" font-weight="600" fill="#424242">00</text>
    <text x="${barX + 132}" y="${barY + 60}" text-anchor="middle" font-family="${FONT_STACK}" font-size="16" font-weight="600" fill="#424242">06</text>
    <text x="${barX + 264}" y="${barY + 60}" text-anchor="middle" font-family="${FONT_STACK}" font-size="16" font-weight="600" fill="#424242">12</text>
    <text x="${barX + 396}" y="${barY + 60}" text-anchor="middle" font-family="${FONT_STACK}" font-size="16" font-weight="600" fill="#424242">18</text>
    <text x="${barX + 528}" y="${barY + 60}" text-anchor="end" font-family="${FONT_STACK}" font-size="16" font-weight="600" fill="#424242">24</text>

    <!-- 5. Дві нижні картки квот AI -->
    ${renderQuotaCard(18, 494, 274, quotaCardH, data.leftQuota, data.now)}
    ${renderQuotaCard(308, 494, 274, quotaCardH, data.rightQuota, data.now)}
  </svg>`;
}

function resolveFontConfig(): { fontDirs: string[]; defaultFontFamily: string } {
  const customDir = process.env.FONT_DIR || "./fonts";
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

  return {
    fontDirs,
    defaultFontFamily: hasCustomInter ? "Inter" : "DejaVu Sans",
  };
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

  // Строгий 8-bit 1-channel Grayscale (colorType=0) non-interlaced PNG для Kindle FBInk / eips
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
