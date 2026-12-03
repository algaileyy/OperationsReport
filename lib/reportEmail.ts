// Builds the "share this month's report" email as self-contained, inline-styled, table-based
// HTML — email clients (especially Outlook desktop, which renders with Word's engine) support
// only a small, inconsistent subset of CSS: no flexbox/grid, no JS, and no SVG/video in most
// desktop builds. Tables + inline styles are the one layout approach that survives everywhere.
// The hero's shimmer animation is the one exception: it's declared in a <style> block using
// @keyframes, which modern webmail (Gmail, Apple Mail, Outlook.com/new Outlook) render as motion,
// while Outlook desktop simply ignores the unsupported properties and falls back to the plain
// inline gradient already set on the element — a graceful degrade, not a broken email.

import { formatNumber } from "./format";
import { monthLabel, monthRangeLabel } from "./months";
import {
  CUSTOM_ACTIVITY_TEAM_KEY,
  commentLines,
  effectiveBreakdownUnit,
  effectiveFieldUnit,
  mediaDeskActivityTotal,
  mergeHighlights,
  qcHoursTotal,
  sumSourceEntries,
  totalArchived,
  totalTasksAcrossTeams,
  type CustomActivity,
  type MonthlyReport,
} from "./report";
import { TEAMS, type SourceBreakdownConfig, type TeamConfig } from "./teams";

// Same palette as the live /report page (ReportView.tsx) — the gradient and flat teal fallback are
// copied verbatim from app/globals.css's .report-gradient-page / .report-flat-page. Outlook desktop
// can't blend rgba() reliably over a gradient, so PANEL_SOLID/GLANCE_TILE_SOLID below are solid approximations
// of "white/black translucency over the mid-gradient teal" for it, while a <style> override gives
// the true rgba glass look to every client that actually supports it.
const GRADIENT = "linear-gradient(135deg,#12283d 0%,#164a5c 30%,#1c7a86 65%,#2fc2c9 100%)";
const FLAT_BG = "#1c7a86";
const PANEL_RGBA = "rgba(255,255,255,0.07)";
const PANEL_BORDER_RGBA = "rgba(255,255,255,0.14)";
const PANEL_SOLID = "#2c838f";
const PANEL_BORDER_SOLID = "#3c8c96";
const GLANCE_TILE_RGBA = "rgba(0,0,0,0.15)";
const GLANCE_TILE_SOLID = "#1f6269";
const TEXT_BRIGHT = "#ffffff";
const TEXT_DIM = "#bfe4ea";
const TEXT_MUTED = "#8fc7cf";
const ACCENT_HEX: Record<string, string> = {
  blue: "#2a78d6",
  orange: "#eb6834",
  aqua: "#1baf7a",
  violet: "#4a3aa7",
};
const ACCENT_CYAN = "#5fd4f4";
const ACCENT_GREEN = "#34d399";
const ACCENT_AMBER = "#fbbf24";
const FONT = "'Segoe UI', Arial, Helvetica, sans-serif";

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Mirrors the real GlanceCard: a small dark-tinted tile with a 2px cyan top border — same shape
 * as the stat tiles on the live report, just without the hover tooltip (nothing to hover in email)
 * or the count-up animation (no JS in any email client — see the module comment above). */
function statTile(label: string, value: string, caption: string): string {
  return `
    <td width="25%" valign="top" style="padding:6px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${GLANCE_TILE_SOLID}" class="glance-tile" style="background:${GLANCE_TILE_SOLID};border-top:2px solid ${ACCENT_CYAN};border-radius:6px;">
        <tr><td style="padding:12px 10px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
            <tr><td style="font-family:${FONT};font-size:11px;font-weight:600;color:${ACCENT_CYAN};">${escapeHtml(label)}</td></tr>
            <tr><td style="font-family:${FONT};font-size:22px;font-weight:800;color:${TEXT_BRIGHT};padding-top:2px;">${escapeHtml(value)}</td></tr>
            <tr><td style="font-family:${FONT};font-size:11px;color:${TEXT_DIM};padding-top:2px;">${escapeHtml(caption)}</td></tr>
          </table>
        </td></tr>
      </table>
    </td>`;
}

function statRow(cells: string[]): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>${cells.join("")}</tr></table>`;
}

/** A glass panel, same as every card on the live report (ExecutiveSummary, Highlights, team
 * sections): rgba(255,255,255,0.07) over the gradient. Outlook desktop can't blend that reliably,
 * so it gets a solid teal-tinted fallback via bgcolor/inline style, while the "glass-panel" class
 * gives every other client (Gmail, Apple Mail, new Outlook) the real translucent look. */
function sectionWrapper(inner: string): string {
  return `
  <tr>
    <td style="padding:0 24px 20px 24px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${PANEL_SOLID}" class="glass-panel" style="background:${PANEL_SOLID};border:1px solid ${PANEL_BORDER_SOLID};border-radius:12px;">
        <tr><td style="padding:20px;">${inner}</td></tr>
      </table>
    </td>
  </tr>`;
}

function sectionTitle(title: string): string {
  return `<div style="font-family:${FONT};font-size:15px;font-weight:700;color:${TEXT_BRIGHT};margin:0 0 14px 0;">${escapeHtml(title)}</div>`;
}

function infoRow(label: string, value: string): string {
  if (!value) return "";
  return `
    <tr>
      <td style="padding:6px 0;border-bottom:1px solid ${PANEL_BORDER_SOLID};font-family:${FONT};font-size:13px;color:${TEXT_DIM};">${escapeHtml(label)}</td>
      <td align="right" style="padding:6px 0;border-bottom:1px solid ${PANEL_BORDER_SOLID};font-family:${FONT};font-size:13px;font-weight:700;color:${TEXT_BRIGHT};">${escapeHtml(value)}</td>
    </tr>`;
}

function bulletList(text: string): string {
  const lines = commentLines(text);
  if (lines.length === 0) return "";
  return `<ul style="margin:0;padding:0 0 0 18px;font-family:${FONT};font-size:13px;color:${TEXT_DIM};line-height:1.6;">${lines
    .map((l) => `<li style="margin:0 0 4px 0;">${escapeHtml(l)}</li>`)
    .join("")}</ul>`;
}

function highlightBlock(color: string, label: string, text: string): string {
  const list = bulletList(text);
  if (!list) return "";
  return `
    <div style="margin:0 0 16px 0;">
      <div style="font-family:${FONT};font-size:12px;font-weight:700;letter-spacing:0.03em;text-transform:uppercase;color:${color};margin:0 0 6px 0;">${escapeHtml(label)}</div>
      ${list}
    </div>`;
}

/** One team's non-zero plain fields and breakdown totals, flattened to "label: value" rows —
 * the email summarizes rather than reproducing the live report's full drill-down trees. */
function teamRows(team: TeamConfig, report: MonthlyReport, customActivities: CustomActivity[]): string {
  const data = report.teams[team.key] ?? {};
  const fieldUnits = report.fieldUnits?.[team.key];
  const rows: string[] = [];

  for (const field of team.fields) {
    if (field.segmentSlot) continue;
    const raw = data[field.key] ?? 0;
    if (!raw) continue;
    const unit = effectiveFieldUnit(field, fieldUnits);
    rows.push(infoRow(field.label, unit ? `${formatNumber(raw)}${unit}` : formatNumber(raw)));
  }

  const breakdowns: SourceBreakdownConfig[] = team.sourceBreakdowns ?? [];
  const extra: SourceBreakdownConfig[] =
    team.key === CUSTOM_ACTIVITY_TEAM_KEY && report.sourceBreakdowns?.[team.key]
      ? Object.keys(report.sourceBreakdowns[team.key])
          .filter((k) => !breakdowns.some((sb) => sb.key === k))
          .map((k) => ({ key: k, label: customActivities.find((a) => a.id === k)?.label ?? k }))
      : [];
  for (const sb of [...breakdowns, ...extra]) {
    const entries = report.sourceBreakdowns?.[team.key]?.[sb.key] ?? [];
    if (entries.length === 0) continue;
    const total = sumSourceEntries(entries, sb);
    if (!total) continue;
    const unit = effectiveBreakdownUnit(sb);
    rows.push(infoRow(sb.label, unit ? `${formatNumber(total)}${unit}` : formatNumber(total)));
  }

  return rows.filter(Boolean).join("");
}

export function buildReportEmailHtml(
  monthKey: string,
  report: MonthlyReport,
  customActivities: CustomActivity[],
  reportUrl: string,
  bannerUrl: string,
  teamChartUrlBase: string
): string {
  const highlights = mergeHighlights(report.highlights);
  const hasHighlights = highlights.mainAchievements || highlights.challenges || highlights.newInitiatives;

  const m = report.ajeMigrationMonthly;
  const hasAje = !!(
    m.totalAssetsToMigrate ||
    m.totalAssetsProcessing ||
    m.pascClearForSale ||
    m.pascHasRestrictions ||
    m.pascNoPascs ||
    m.metadataStatus ||
    m.assetsProcessedThisMonth ||
    m.totalProcessedAssets
  );

  const glance = statRow([
    statTile("Total Tasks", formatNumber(totalTasksAcrossTeams(report)), "Across all teams this month"),
    statTile("Archived Total", `${formatNumber(totalArchived(report))}TB`, "Digital Archive & Production Support"),
    statTile("QC Hours Total", `${formatNumber(qcHoursTotal(report))} hrs`, "Reported this month"),
    statTile("Assets Circulation", formatNumber(mediaDeskActivityTotal(report)), "Media Desk"),
  ]);

  const teamSections = TEAMS.map((team) => {
    const rows = teamRows(team, report, customActivities);
    if (!rows) return "";
    const chartUrl = `${teamChartUrlBase}&team=${encodeURIComponent(team.key)}`;
    return sectionWrapper(`
      <div style="font-family:${FONT};font-size:14px;font-weight:700;color:${ACCENT_HEX[team.accent]};margin:0 0 10px 0;">${escapeHtml(team.name)}</div>
      <img src="${escapeHtml(chartUrl)}" width="100%" alt="${escapeHtml(team.name)} breakdown, animated" style="display:block;width:100%;max-width:100%;height:auto;border-radius:8px;margin:0 0 14px 0;" />
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows}</table>
    `);
  }).join("");

  const ajeSection = hasAje
    ? sectionWrapper(`
      ${sectionTitle("Prelaunch Preparation — AJE Migration")}
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
        ${infoRow("Total Assets to Migrate", m.totalAssetsToMigrate ? formatNumber(m.totalAssetsToMigrate) : "")}
        ${infoRow("Total Assets Processing", m.totalAssetsProcessing ? formatNumber(m.totalAssetsProcessing) : "")}
        ${infoRow("Clear for Sale", m.pascClearForSale ? formatNumber(m.pascClearForSale) : "")}
        ${infoRow("Has Restrictions", m.pascHasRestrictions ? formatNumber(m.pascHasRestrictions) : "")}
        ${infoRow("No PASCs", m.pascNoPascs ? formatNumber(m.pascNoPascs) : "")}
        ${infoRow("Metadata Status", m.metadataStatus)}
        ${infoRow("Assets Processed This Month", m.assetsProcessedThisMonth ? formatNumber(m.assetsProcessedThisMonth) : "")}
        ${infoRow("Total Processed Assets", m.totalProcessedAssets ? formatNumber(m.totalProcessedAssets) : "")}
      </table>
      ${m.excerpt ? `<p style="margin:14px 0 0 0;font-family:${FONT};font-size:12px;font-style:italic;color:${TEXT_MUTED};">${escapeHtml(m.excerpt)}</p>` : ""}
    `)
    : "";

  const highlightsSection = hasHighlights
    ? sectionWrapper(`
      ${sectionTitle("Highlights")}
      ${highlightBlock(ACCENT_GREEN, "Main Achievements", highlights.mainAchievements)}
      ${highlightBlock(ACCENT_AMBER, "Challenges", highlights.challenges)}
      ${highlightBlock(ACCENT_CYAN, "New Initiatives", highlights.newInitiatives)}
    `)
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Media Operations Report — ${escapeHtml(monthLabel(monthKey))}</title>
<style>
  /* Outlook desktop (Word rendering engine) ignores all of this — @keyframes, animation,
     background-size and rgba() backgrounds — and just shows the plain solid bgcolor/inline
     background already set on each element below. Gmail, Apple Mail and new Outlook (web/Mac)
     render the shimmer and the true translucent glass-panel look, matching the live report. */
  @keyframes pageShimmer {
    0% { background-position: 0% 50%; }
    50% { background-position: 100% 50%; }
    100% { background-position: 0% 50%; }
  }
  .page-gradient {
    background: ${GRADIENT} !important;
    background-size: 200% 200% !important;
    animation: pageShimmer 14s ease-in-out infinite;
  }
  .glass-panel {
    background: ${PANEL_RGBA} !important;
    border-color: ${PANEL_BORDER_RGBA} !important;
  }
  .glass-panel td { background: transparent !important; }
  .glance-tile {
    background: ${GLANCE_TILE_RGBA} !important;
  }
</style>
</head>
<body style="margin:0;padding:0;background:${FLAT_BG};">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${FLAT_BG}" class="page-gradient" style="background:${FLAT_BG};">
    <tr>
      <td align="center" style="padding:0 12px;">
        <table role="presentation" width="640" cellpadding="0" cellspacing="0" border="0" style="width:640px;max-width:640px;">
          <tr>
            <td style="padding:32px 24px 20px 24px;">
              <div style="font-family:${FONT};font-size:26px;font-weight:800;color:${TEXT_BRIGHT};">Media Operations Report</div>
              <div style="font-family:${FONT};font-size:14px;color:${TEXT_DIM};margin-top:4px;">${escapeHtml(monthRangeLabel(monthKey))}</div>
            </td>
          </tr>
          <tr>
            <td style="padding:0 24px 20px 24px;">
              <img src="${escapeHtml(bannerUrl)}" width="592" height="${Math.round((592 * 240) / 640)}" alt="This month's key numbers, animated" style="display:block;width:100%;max-width:592px;height:auto;border-radius:12px;border:1px solid ${PANEL_BORDER_SOLID};" />
            </td>
          </tr>
          ${sectionWrapper(`${sectionTitle("This Month at a Glance")}${glance}`)}
          ${ajeSection}
          ${highlightsSection}
          ${teamSections}
          <tr>
            <td align="center" style="padding:4px 24px 28px 24px;">
              <a href="${escapeHtml(reportUrl)}" style="display:inline-block;font-family:${FONT};font-size:14px;font-weight:700;color:#ffffff;background:${ACCENT_HEX.blue};padding:12px 28px;border-radius:8px;text-decoration:none;">Open Full Live Report &rarr;</a>
            </td>
          </tr>
          <tr>
            <td align="center" style="padding:0 24px 24px 24px;font-family:${FONT};font-size:11px;color:${TEXT_MUTED};">
              Media Operations Report &middot; ${escapeHtml(monthLabel(monthKey))}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/** Plain-text fallback (used as the clipboard's text/plain payload alongside the HTML). */
export function buildReportEmailText(monthKey: string, report: MonthlyReport, reportUrl: string): string {
  const highlights = mergeHighlights(report.highlights);
  const lines: string[] = [];
  lines.push(`MEDIA OPERATIONS REPORT — ${monthLabel(monthKey).toUpperCase()}`);
  lines.push(monthRangeLabel(monthKey));
  lines.push("");
  lines.push("THIS MONTH AT A GLANCE");
  lines.push(`Total Tasks: ${formatNumber(totalTasksAcrossTeams(report))}`);
  lines.push(`Archived Total: ${formatNumber(totalArchived(report))} TB`);
  lines.push(`QC Hours Total: ${formatNumber(qcHoursTotal(report))} hrs`);
  lines.push(`Assets Circulation: ${formatNumber(mediaDeskActivityTotal(report))}`);
  lines.push("");
  if (highlights.mainAchievements || highlights.challenges || highlights.newInitiatives) {
    lines.push("HIGHLIGHTS");
    for (const [label, text] of [
      ["Main Achievements", highlights.mainAchievements],
      ["Challenges", highlights.challenges],
      ["New Initiatives", highlights.newInitiatives],
    ] as const) {
      const items = commentLines(text);
      if (items.length === 0) continue;
      lines.push(`${label}:`);
      for (const item of items) lines.push(`  - ${item}`);
    }
    lines.push("");
  }
  lines.push(`Open the full live report: ${reportUrl}`);
  return lines.join("\n");
}
