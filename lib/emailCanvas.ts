// Shared helpers for server-rendered report-email GIFs (lib/emailBanner.ts, lib/emailTeamChart.ts).
// See lib/emailBanner.ts's header comment for why GIFs, and why @napi-rs/canvas + a bundled font.

import { join } from "path";
import { GlobalFonts, type SKRSContext2D } from "@napi-rs/canvas";
import { GIFEncoder, quantize, applyPalette } from "gifenc";

export const FONT_FAMILY = "ReportBannerFont";

let fontsRegistered = false;
export function ensureFontsRegistered() {
  if (fontsRegistered) return;
  GlobalFonts.registerFromPath(join(process.cwd(), "assets/fonts/roboto-400.woff2"), FONT_FAMILY);
  GlobalFonts.registerFromPath(join(process.cwd(), "assets/fonts/roboto-700.woff2"), FONT_FAMILY, { weight: 700 });
  fontsRegistered = true;
}

export function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

export function roundRect(ctx: SKRSContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export function wrapText(ctx: SKRSContext2D, text: string, x: number, y: number, maxWidth: number, lineHeight: number) {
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

/** Encodes already-rendered RGBA frames into an animated GIF with one shared (global) color
 * table quantized from every frame combined — far smaller than a local table per frame, which is
 * what actually matters here since the palette barely changes frame to frame (a gradient
 * background plus a handful of flat UI colors, not photographic content). */
export function encodeGif(frames: Uint8ClampedArray[], width: number, height: number, delays: number[], maxColors = 64): Buffer {
  const combined = new Uint8ClampedArray(frames.length * frames[0].length);
  frames.forEach((f, i) => combined.set(f, i * f.length));
  const palette = quantize(combined, maxColors);

  const gif = GIFEncoder();
  frames.forEach((data, i) => {
    const index = applyPalette(data, palette);
    gif.writeFrame(index, width, height, {
      delay: delays[i],
      ...(i === 0 ? { palette } : {}),
    });
  });
  gif.finish();
  return Buffer.from(gif.bytes());
}
