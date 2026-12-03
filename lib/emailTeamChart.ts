// Renders one team's donut chart (the report's actual interactive element — see
// app/report/InteractivePie.tsx) as a small animated GIF: slices sweep in, then hold on the full
// chart. This is the email's stand-in for the live site's hover-driven interactivity, which (like
// any interactivity) cannot exist in an email — see lib/emailBanner.ts's header comment. Embedded
// above each team's existing plain-text row list in the email, which stays as the always-reliable
// fallback if images are blocked.

import { createCanvas, type SKRSContext2D } from "@napi-rs/canvas";
import { effectiveBreakdownUnit, effectiveFieldUnit, sumSourceEntries, type MonthlyReport } from "./report";
import type { TeamConfig } from "./teams";
import { formatFieldValue, formatNumber } from "./format";
import { encodeGif, ensureFontsRegistered, easeOutCubic, roundRect, FONT_FAMILY } from "./emailCanvas";

const WIDTH = 592;
const HEIGHT = 230;
// Same flat "glass" approximation as lib/reportEmail.ts's PANEL_SOLID, so this chart blends into
// the section panel it's embedded in rather than showing as a separate box.
const PANEL_SOLID = "#2c838f";
const ACCENT_HEX: Record<string, string> = {
  blue: "#2a78d6",
  orange: "#eb6834",
  aqua: "#1baf7a",
  violet: "#4a3aa7",
};

function hexToRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.replace("#", ""), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function hexToHsl(hex: string): [number, number, number] {
  const [r0, g0, b0] = hexToRgb(hex);
  const r = r0 / 255,
    g = g0 / 255,
    b = b0 / 255;
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l * 100];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h * 60, s * 100, l * 100];
}

function hslToHex(h: number, s: number, l: number): string {
  const hh = (((h % 360) + 360) % 360) / 360;
  const ss = s / 100;
  const ll = l / 100;
  const hue2rgb = (p: number, q: number, t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  let r: number, g: number, b: number;
  if (ss === 0) {
    r = g = b = ll;
  } else {
    const q = ll < 0.5 ? ll * (1 + ss) : ll + ss - ll * ss;
    const p = 2 * ll - q;
    r = hue2rgb(p, q, hh + 1 / 3);
    g = hue2rgb(p, q, hh);
    b = hue2rgb(p, q, hh - 1 / 3);
  }
  const toHex = (v: number) => Math.round(v * 255).toString(16).padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/** Same palette logic as ReportView.tsx's shadeSteps, duplicated rather than imported — that
 * version lives alongside a "use client" component, and this is small enough that keeping the two
 * in sync by hand is low-risk. */
function shadeSteps(hex: string, count: number): string[] {
  if (count <= 1) return [hex];
  const [h, s] = hexToHsl(hex);
  const sat = Math.max(s, 55);
  return Array.from({ length: count }, (_, i) => {
    const l = 32 + (i / (count - 1)) * 45;
    const hue = h + (i % 2 === 1 ? 12 : 0);
    return hslToHex(hue, sat, l);
  });
}

type Slice = { label: string; value: number; unit?: string };

/** Mirrors ReportView.tsx's TeamPie: unitless fields/breakdown-totals become pie slices; anything
 * with a unit (TB, hours, ...) isn't a comparable count, so it's a plain legend row instead. */
function computeTeamSlices(team: TeamConfig, report: MonthlyReport): { slices: Slice[]; extras: Slice[] } {
  const data = report.teams[team.key] ?? {};
  const fieldUnits = report.fieldUnits?.[team.key];
  const sourceTotals = (team.sourceBreakdowns ?? [])
    .map((sb) => ({
      label: sb.label,
      value: sumSourceEntries(report.sourceBreakdowns?.[team.key]?.[sb.key] ?? [], sb),
      unit: effectiveBreakdownUnit(sb),
    }))
    .filter((s) => s.value !== 0);

  const slices: Slice[] = [
    ...team.fields
      .filter((f) => !effectiveFieldUnit(f, fieldUnits) && (data[f.key] ?? 0) !== 0)
      .map((f) => ({ label: f.label, value: data[f.key] ?? 0 })),
    ...sourceTotals.filter((s) => !s.unit),
  ];
  const extras: Slice[] = [
    ...team.fields
      .filter((f) => effectiveFieldUnit(f, fieldUnits) && (data[f.key] ?? 0) !== 0)
      .map((f) => ({ label: f.label, value: data[f.key] ?? 0, unit: effectiveFieldUnit(f, fieldUnits) })),
    ...sourceTotals.filter((s) => s.unit),
  ];
  return { slices, extras };
}

const MAX_LEGEND_ROWS = 7;

function drawFrame(ctx: SKRSContext2D, sweepT: number, slices: Slice[], colors: string[], extras: Slice[], teamName: string) {
  ctx.fillStyle = PANEL_SOLID;
  roundRect(ctx, 0, 0, WIDTH, HEIGHT, 12);
  ctx.fill();

  ctx.textBaseline = "top";
  ctx.fillStyle = "#ffffff";
  ctx.font = `700 15px ${FONT_FAMILY}`;
  ctx.fillText(teamName, 20, 16, WIDTH - 40);

  const cx = 85;
  const cy = 128;
  const r = 52;
  const strokeWidth = 20;
  const sum = slices.reduce((s, f) => s + f.value, 0);

  ctx.lineCap = "butt";
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(255,255,255,0.12)";
  ctx.lineWidth = strokeWidth;
  ctx.stroke();

  let cumulative = 0;
  const sweepEndAngle = -Math.PI / 2 + sweepT * Math.PI * 2;
  slices.forEach((slice, i) => {
    const startFrac = sum > 0 ? cumulative / sum : 0;
    cumulative += slice.value;
    const endFrac = sum > 0 ? cumulative / sum : 0;
    const startAngle = -Math.PI / 2 + startFrac * Math.PI * 2;
    const endAngleFull = -Math.PI / 2 + endFrac * Math.PI * 2;
    const endAngle = Math.min(endAngleFull, sweepEndAngle);
    if (endAngle <= startAngle) return;
    ctx.beginPath();
    ctx.arc(cx, cy, r, startAngle, endAngle);
    ctx.strokeStyle = colors[i];
    ctx.lineWidth = strokeWidth;
    ctx.stroke();
  });

  const totalLabel = formatNumber(Math.round(sum * Math.min(sweepT * 1.15, 1)));
  ctx.fillStyle = "#ffffff";
  ctx.font = `700 20px ${FONT_FAMILY}`;
  const totalWidth = ctx.measureText(totalLabel).width;
  ctx.fillText(totalLabel, cx - totalWidth / 2, cy - 10);

  const subLabel = "TOTAL";
  ctx.fillStyle = "#bfe4ea";
  ctx.font = `400 10px ${FONT_FAMILY}`;
  const subWidth = ctx.measureText(subLabel).width;
  ctx.fillText(subLabel, cx - subWidth / 2, cy + 13);

  const legendX = 180;
  let legendY = 20;
  const rowH = 20;
  const legendItems: { label: string; value: string; color: string }[] = [
    ...slices.map((s, i) => ({ label: s.label, value: formatNumber(s.value), color: colors[i] })),
    ...extras.map((s) => ({ label: s.label, value: formatFieldValue(s.value, s.unit), color: "#5fd4f4" })),
  ];
  const shown = legendItems.slice(0, MAX_LEGEND_ROWS);
  const hiddenCount = legendItems.length - shown.length;

  shown.forEach((item) => {
    ctx.fillStyle = item.color;
    roundRect(ctx, legendX, legendY + 3, 10, 10, 2);
    ctx.fill();

    ctx.fillStyle = "#ffffff";
    ctx.font = `400 12px ${FONT_FAMILY}`;
    ctx.fillText(item.label, legendX + 16, legendY, 320);

    ctx.fillStyle = "#bfe4ea";
    ctx.font = `700 12px ${FONT_FAMILY}`;
    ctx.fillText(item.value, legendX + 340, legendY, 70);

    legendY += rowH;
  });
  if (hiddenCount > 0) {
    ctx.fillStyle = "#bfe4ea";
    ctx.font = `400 11px ${FONT_FAMILY}`;
    ctx.fillText(`+${hiddenCount} more on the full report`, legendX + 16, legendY + 2);
  }
}

/** Builds one team's chart GIF, or null when the team has nothing to chart this month (same
 * "hide when empty" convention as the rest of the report). */
export function renderTeamChartGif(team: TeamConfig, report: MonthlyReport): Buffer | null {
  const { slices, extras } = computeTeamSlices(team, report);
  if (slices.length === 0 && extras.length === 0) return null;

  ensureFontsRegistered();
  const accent = ACCENT_HEX[team.accent];
  const colors = shadeSteps(accent, slices.length);

  const canvas = createCanvas(WIDTH, HEIGHT);
  const ctx = canvas.getContext("2d");

  const sweepFrames = 10;
  const totalFrames = 12;
  const frames: Uint8ClampedArray[] = [];
  const delays: number[] = [];
  for (let i = 0; i < totalFrames; i++) {
    const sweepT = easeOutCubic(Math.min(i / (sweepFrames - 1), 1));
    drawFrame(ctx, sweepT, slices, colors, extras, team.name);
    frames.push(Uint8ClampedArray.from(ctx.getImageData(0, 0, WIDTH, HEIGHT).data));
    delays.push(i === totalFrames - 1 ? 2600 : 55);
  }

  return encodeGif(frames, WIDTH, HEIGHT, delays, 48);
}
