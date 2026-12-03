// Renders a short animated GIF banner (the stat numbers counting up over a shimmering gradient,
// same colors as the live /report page) for the top of the report email. An animated GIF is the
// one form of real motion that survives in every email client, including Outlook desktop — unlike
// CSS animation or JavaScript, which every client strips, a GIF is just a raster image with
// multiple frames, so there's nothing for a client to refuse to run.
//
// Rendering uses @napi-rs/canvas (a prebuilt native Skia binding with "0 system dependencies" —
// the standard choice for canvas-on-serverless, unlike node-canvas/Cairo which doesn't build
// reliably on Vercel). Text is drawn with a bundled Roboto font (assets/fonts/) registered by path
// rather than relying on a system font, since a minimal serverless host may have none installed.

import { readFileSync } from "fs";
import { join } from "path";
import { createCanvas, GlobalFonts, type SKRSContext2D } from "@napi-rs/canvas";
import { GIFEncoder, quantize, applyPalette } from "gifenc";
import { monthRangeLabel } from "./months";
import { formatNumber } from "./format";
import { mediaDeskActivityTotal, qcHoursTotal, totalArchived, totalTasksAcrossTeams, type MonthlyReport } from "./report";

const WIDTH = 640;
const HEIGHT = 240;
const FONT_FAMILY = "ReportBannerFont";

let fontsRegistered = false;
function ensureFontsRegistered() {
  if (fontsRegistered) return;
  GlobalFonts.registerFromPath(join(process.cwd(), "assets/fonts/roboto-400.woff2"), FONT_FAMILY);
  GlobalFonts.registerFromPath(join(process.cwd(), "assets/fonts/roboto-700.woff2"), FONT_FAMILY, { weight: 700 });
  fontsRegistered = true;
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function roundRect(ctx: SKRSContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

type Tile = { label: string; value: number; suffix: string; caption: string };

function drawFrame(ctx: SKRSContext2D, countT: number, shimmerT: number, tiles: Tile[], title: string, subtitle: string) {
  // Same diagonal gradient as .report-gradient-page in app/globals.css.
  const grad = ctx.createLinearGradient(0, 0, WIDTH, HEIGHT);
  grad.addColorStop(0, "#12283d");
  grad.addColorStop(0.3, "#164a5c");
  grad.addColorStop(0.65, "#1c7a86");
  grad.addColorStop(1, "#2fc2c9");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  // A soft white band sweeping left to right — the real "motion graphics" moment.
  const bandWidth = 180;
  const sweepRange = WIDTH + bandWidth * 2;
  const bandX = -bandWidth + shimmerT * sweepRange;
  const shimmer = ctx.createLinearGradient(bandX - bandWidth, 0, bandX + bandWidth, 0);
  shimmer.addColorStop(0, "rgba(255,255,255,0)");
  shimmer.addColorStop(0.5, "rgba(255,255,255,0.16)");
  shimmer.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = shimmer;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  ctx.textBaseline = "top";
  ctx.fillStyle = "#ffffff";
  ctx.font = `700 26px ${FONT_FAMILY}`;
  ctx.fillText(title, 24, 20);

  ctx.fillStyle = "#bfe4ea";
  ctx.font = `400 14px ${FONT_FAMILY}`;
  ctx.fillText(subtitle, 24, 52);

  const gap = 8;
  const tileW = (WIDTH - 24 * 2 - gap * (tiles.length - 1)) / tiles.length;
  const tileY = 86;
  const tileH = 128;

  tiles.forEach((tile, i) => {
    const x = 24 + i * (tileW + gap);

    ctx.fillStyle = "rgba(0,0,0,0.18)";
    roundRect(ctx, x, tileY, tileW, tileH, 8);
    ctx.fill();

    ctx.fillStyle = "#5fd4f4";
    roundRect(ctx, x, tileY, tileW, 3, 1.5);
    ctx.fill();

    ctx.fillStyle = "#5fd4f4";
    ctx.font = `700 11px ${FONT_FAMILY}`;
    ctx.fillText(tile.label.toUpperCase(), x + 12, tileY + 16, tileW - 24);

    const current = Math.round(tile.value * countT);
    ctx.fillStyle = "#ffffff";
    ctx.font = `700 24px ${FONT_FAMILY}`;
    ctx.fillText(`${formatNumber(current)}${tile.suffix}`, x + 12, tileY + 40, tileW - 24);

    ctx.fillStyle = "#bfe4ea";
    ctx.font = `400 11px ${FONT_FAMILY}`;
    wrapText(ctx, tile.caption, x + 12, tileY + 76, tileW - 24, 14);
  });
}

function wrapText(ctx: SKRSContext2D, text: string, x: number, y: number, maxWidth: number, lineHeight: number) {
  const words = text.split(" ");
  let line = "";
  let cy = y;
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > maxWidth && line) {
      ctx.fillText(line, x, cy);
      line = word;
      cy += lineHeight;
    } else {
      line = test;
    }
  }
  if (line) ctx.fillText(line, x, cy);
}

/** Builds the banner GIF for a given month's report: counts up over ~1s, holds on the final
 * values for a few seconds, then loops. Returns the raw GIF bytes. */
export function renderEmailBannerGif(monthKey: string, report: MonthlyReport): Buffer {
  ensureFontsRegistered();

  const tiles: Tile[] = [
    { label: "Total Tasks", value: totalTasksAcrossTeams(report), suffix: "", caption: "Across all teams this month" },
    { label: "Archived Total", value: totalArchived(report), suffix: "TB", caption: "Digital Archive & Production Support" },
    { label: "QC Hours Total", value: Math.round(qcHoursTotal(report)), suffix: " hrs", caption: "Reported this month" },
    { label: "Assets Circulation", value: mediaDeskActivityTotal(report), suffix: "", caption: "Media Desk" },
  ];
  const title = "Media Operations Report";
  const subtitle = monthRangeLabel(monthKey);

  const canvas = createCanvas(WIDTH, HEIGHT);
  const ctx = canvas.getContext("2d");

  const countFrames = 11;
  const totalFrames = 15; // a few extra frames after the count finishes keep the shimmer sweeping

  // Render every frame's raw pixels first, so the GIF's color table can be built once from all of
  // them combined (one global color table instead of a local one per frame — by far the biggest
  // factor in file size here, since the shimmer sweep and gradient otherwise reuse the same small
  // set of colors throughout).
  const frames: Uint8ClampedArray[] = [];
  for (let i = 0; i < totalFrames; i++) {
    const countT = easeOutCubic(Math.min(i / (countFrames - 1), 1));
    const shimmerT = i / totalFrames;
    drawFrame(ctx, countT, shimmerT, tiles, title, subtitle);
    frames.push(Uint8ClampedArray.from(ctx.getImageData(0, 0, WIDTH, HEIGHT).data));
  }

  const combined = new Uint8ClampedArray(frames.length * frames[0].length);
  frames.forEach((f, i) => combined.set(f, i * f.length));
  const palette = quantize(combined, 64);

  const gif = GIFEncoder();
  frames.forEach((data, i) => {
    const index = applyPalette(data, palette);
    const isLast = i === frames.length - 1;
    gif.writeFrame(index, WIDTH, HEIGHT, {
      delay: isLast ? 2200 : 60,
      ...(i === 0 ? { palette } : {}),
    });
  });

  gif.finish();
  return Buffer.from(gif.bytes());
}
