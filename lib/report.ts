import { MEMBER_NAMES, TEAMS, getTeam, hasFullHighlightsAccess, type FieldConfig, type SourceBreakdownConfig, type TeamData } from "./teams";

/** A field's unit is either fixed (`unit`) or picked per-month via a dropdown on /input
 * (`unitOptions`, e.g. Media Ingest's Storage Freed choosing TB vs GB) — this resolves whichever
 * applies, falling back to the first option so a field is never left without a unit. Returns
 * undefined only for a genuinely unitless field (a comparable count, eligible for a pie slice). */
export function effectiveFieldUnit(field: FieldConfig, teamFieldUnits: Record<string, string> | undefined): string | undefined {
  if (field.unit) return field.unit;
  if (field.unitOptions) return teamFieldUnits?.[field.key] ?? field.unitOptions[0];
  return undefined;
}

/** A source breakdown's display unit — either fixed, or the canonical (first) option of a
 * unitOptions breakdown, since its total is always expressed in that unit regardless of which
 * unit individual entries used. */
export function effectiveBreakdownUnit(sb: SourceBreakdownConfig): string | undefined {
  return sb.unit ?? sb.unitOptions?.[0];
}

/** Grand total of every unitless count across all teams — plain fields plus unitless source-breakdown
 * totals — unless a manual override was entered on /input, which takes over entirely. */
export function totalTasksAcrossTeams(report: MonthlyReport): number {
  if (report.totalTasksOverride) return report.totalTasksOverride;
  let total = 0;
  for (const team of TEAMS) {
    const data = report.teams[team.key] ?? {};
    for (const f of team.fields) {
      if (!effectiveFieldUnit(f, report.fieldUnits?.[team.key])) total += data[f.key] ?? 0;
    }
    for (const sb of team.sourceBreakdowns ?? []) {
      if (!effectiveBreakdownUnit(sb)) {
        const entries: SourceEntry[] = report.sourceBreakdowns?.[team.key]?.[sb.key] ?? [];
        total += entries.reduce((s, e) => s + e.count, 0);
      }
    }
  }
  return total;
}

export function totalArchived(report: MonthlyReport): number {
  const entries: SourceEntry[] = report.sourceBreakdowns?.["archivingSupport"]?.["archived"] ?? [];
  return entries.reduce((s, e) => s + e.count, 0);
}

/** The "Assets Circulation" glance card shows Media Desk's total activity, not a single field. */
export function mediaDeskActivityTotal(report: MonthlyReport): number {
  const group = getTeam("mediaManagement")?.groups?.[0];
  if (!group) return 0;
  const data = report.teams["mediaManagement"] ?? {};
  return group.sumKeys.reduce((s, k) => s + (data[k] ?? 0), 0);
}

/** QC hours are tracked by two teams: Media Ingest's own Quality Control Completed field, and
 * Digital Archive & Production Support's Hours of QC (under Textless/Cleans QC) — summed here
 * rather than each team's own entered total, so the two nest into one glance-card figure. */
export function qcHoursTotal(report: MonthlyReport): number {
  const ingest = report.teams["mediaIngest"]?.["qualityControlCompleted"] ?? 0;
  const archive = report.teams["archivingSupport"]?.["textlessCleansHours"] ?? 0;
  return ingest + archive;
}

/** Each line the person typed becomes its own bullet — strips a leading dash/asterisk/dot they may have typed themselves. */
export function commentLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.replace(/^\s*[-*•]\s*/, "").trim())
    .filter(Boolean);
}

export type SourceEntry = {
  id: string;
  source: string;
  count: number;
  /** Only meaningful when the breakdown has unitOptions (e.g. Media Ingest's Content Size) —
   * which unit this particular entry's count is in, so entries can mix TB and GB. */
  unit?: string;
};

/** How many of the breakdown's canonical unit (unitOptions[0]) one of this unit equals — only
 * TB/GB pairs exist today, so this is the only conversion needed. */
const UNIT_CONVERSION: Record<string, number> = { TB: 1, GB: 0.001 };

/** Sums a breakdown's entries into its canonical unit (unitOptions[0]), converting any entry
 * that used a different unit (e.g. a GB entry folded into a TB total) — a plain sum for a
 * breakdown without unitOptions, since every entry then shares the same fixed (or absent) unit. */
export function sumSourceEntries(entries: SourceEntry[], sb: SourceBreakdownConfig): number {
  if (!sb.unitOptions) return entries.reduce((s, e) => s + e.count, 0);
  const canonical = sb.unitOptions[0];
  const canonicalFactor = UNIT_CONVERSION[canonical] ?? 1;
  return entries.reduce((s, e) => {
    const unit = e.unit && sb.unitOptions!.includes(e.unit) ? e.unit : canonical;
    const factor = (UNIT_CONVERSION[unit] ?? 1) / canonicalFactor;
    return s + e.count * factor;
  }, 0);
}

/** teamKey -> breakdownKey -> entries */
export type SourceBreakdowns = Record<string, Record<string, SourceEntry[]>>;

/** A by-source activity the Digital Archive & Production Support team added on the fly (e.g.
 * "Production support meeting"), on top of the fixed Re-versioning/Editing/Upscaling ones —
 * stored separately (lib/db.ts) since, unlike everything else here, it isn't month-specific: once
 * added it's available in every month going forward, the same way a fixed field would be. */
export type CustomActivity = { id: string; label: string };

/** The only team custom activities can be added to today — Production Support Activities is the
 * one open-ended "by source" segment teams asked to extend themselves. */
export const CUSTOM_ACTIVITY_TEAM_KEY = "archivingSupport";

/** Report-wide narrative context, shown at the top of the report alongside the Executive Summary. */
export type ReportHighlights = {
  mainAchievements: string;
  challenges: string;
  newInitiatives: string;
};

/** Each named member gets their own Highlights entry instead of one shared blob — so one person
 * editing theirs can't accidentally wipe out someone else's Main Achievements, Challenges, or New
 * Initiatives. Keyed by member name (see MEMBER_NAMES in lib/teams.ts), plus the reserved
 * LEGACY_HIGHLIGHTS_KEY bucket for content saved before this feature existed. */
export type HighlightsByMember = Record<string, ReportHighlights>;

/** Highlights saved before this feature existed were one shared blob with no owner — migrated
 * here on read instead of silently dropped. Visible/editable only to whoever has full Highlights
 * access (admin, Omaima), same as every member's own entry is to them alone. */
export const LEGACY_HIGHLIGHTS_KEY = "Team (before individual highlights)";

function emptyHighlights(): ReportHighlights {
  return { mainAchievements: "", challenges: "", newInitiatives: "" };
}

/** Combines every member's individual Highlights entry into one set of three strings for the
 * report — each person's lines simply concatenated (each stays its own bullet, same as a single
 * person's multi-line entry already renders). */
export function mergeHighlights(highlights: HighlightsByMember): ReportHighlights {
  const merge = (key: keyof ReportHighlights) =>
    Object.values(highlights)
      .map((h) => h[key])
      .filter(Boolean)
      .join("\n");
  return {
    mainAchievements: merge("mainAchievements"),
    challenges: merge("challenges"),
    newInitiatives: merge("newInitiatives"),
  };
}

/** Cuts a report's highlights down to only what `role`/`name` is allowed to see — without full
 * access (admin, Omaima), that's their own entry alone. Applied server-side wherever report data
 * reaches the browser (SSR props, the report-data API), not just in what the UI chooses to render
 * — otherwise everyone else's text would still sit in the page's HTML/JSON, readable via view
 * source even though nothing on screen shows it. */
export function visibleHighlights(highlights: HighlightsByMember, role: "admin" | "member", name: string): HighlightsByMember {
  if (hasFullHighlightsAccess(role, name)) return highlights;
  return { [name]: highlights[name] ?? emptyHighlights() };
}

/** Dropdown options for AJE Migration's Metadata Status field. */
export const AJE_METADATA_STATUS_OPTIONS = ["Not Started", "In Progress", "Completed"] as const;

/** Prelaunch Preparation - AJE Migration's monthly totals — a one-off initiative tracked
 * separately from the three regular teams, shown on the report right after "This Month at a
 * Glance" (before Highlights) rather than as its own team tab. PASC status is split into three
 * counts (Clear for Sale / Has Restrictions / No PASCs) rather than one field, since those are
 * three distinct buckets of assets. metadataStatus is a fixed dropdown value rather than a plain
 * number, since progress here is described with a status word, not a count. */
export type AjeMigrationMonthly = {
  totalAssetsToMigrate: number;
  totalAssetsProcessing: number;
  pascClearForSale: number;
  pascHasRestrictions: number;
  pascNoPascs: number;
  metadataStatus: string;
  assetsProcessedThisMonth: number;
  totalProcessedAssets: number;
  excerpt: string;
};

/** AJE Migration's weekly breakdown — same idea as AjeMigrationMonthly but split by which team is
 * handling the assets (Media Desk received vs. Media Ingest processing) and tracked per week
 * instead of per month. */
export type AjeMigrationWeekly = {
  totalAssetsToMigrate: number;
  assetsReceivedFromMediaDesk: number;
  assetsProcessingByMediaIngestTeam: number;
  pascClearForSale: number;
  pascHasRestrictions: number;
  pascNoPascs: number;
  metadataStatus: string;
  assetsProcessedThisWeek: number;
  totalProcessedAssets: number;
  excerpt: string;
};

function emptyAjeMigrationMonthly(): AjeMigrationMonthly {
  return {
    totalAssetsToMigrate: 0,
    totalAssetsProcessing: 0,
    pascClearForSale: 0,
    pascHasRestrictions: 0,
    pascNoPascs: 0,
    metadataStatus: "",
    assetsProcessedThisMonth: 0,
    totalProcessedAssets: 0,
    excerpt: "",
  };
}

function emptyAjeMigrationWeekly(): AjeMigrationWeekly {
  return {
    totalAssetsToMigrate: 0,
    assetsReceivedFromMediaDesk: 0,
    assetsProcessingByMediaIngestTeam: 0,
    pascClearForSale: 0,
    pascHasRestrictions: 0,
    pascNoPascs: 0,
    metadataStatus: "",
    assetsProcessedThisWeek: 0,
    totalProcessedAssets: 0,
    excerpt: "",
  };
}

function normalizeNumber(raw: unknown): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

function normalizeAjeMetadataStatus(raw: unknown): string {
  return typeof raw === "string" && (AJE_METADATA_STATUS_OPTIONS as readonly string[]).includes(raw) ? raw : "";
}

function normalizeAjeMigrationMonthly(raw: unknown): AjeMigrationMonthly {
  const src = raw as Partial<Record<keyof AjeMigrationMonthly, unknown>> | null;
  return {
    totalAssetsToMigrate: normalizeNumber(src?.totalAssetsToMigrate),
    totalAssetsProcessing: normalizeNumber(src?.totalAssetsProcessing),
    pascClearForSale: normalizeNumber(src?.pascClearForSale),
    pascHasRestrictions: normalizeNumber(src?.pascHasRestrictions),
    pascNoPascs: normalizeNumber(src?.pascNoPascs),
    metadataStatus: normalizeAjeMetadataStatus(src?.metadataStatus),
    assetsProcessedThisMonth: normalizeNumber(src?.assetsProcessedThisMonth),
    totalProcessedAssets: normalizeNumber(src?.totalProcessedAssets),
    excerpt: typeof src?.excerpt === "string" ? src.excerpt : "",
  };
}

function normalizeAjeMigrationWeekly(raw: unknown): AjeMigrationWeekly {
  const src = raw as Partial<Record<keyof AjeMigrationWeekly, unknown>> | null;
  return {
    totalAssetsToMigrate: normalizeNumber(src?.totalAssetsToMigrate),
    assetsReceivedFromMediaDesk: normalizeNumber(src?.assetsReceivedFromMediaDesk),
    assetsProcessingByMediaIngestTeam: normalizeNumber(src?.assetsProcessingByMediaIngestTeam),
    pascClearForSale: normalizeNumber(src?.pascClearForSale),
    pascHasRestrictions: normalizeNumber(src?.pascHasRestrictions),
    pascNoPascs: normalizeNumber(src?.pascNoPascs),
    metadataStatus: normalizeAjeMetadataStatus(src?.metadataStatus),
    assetsProcessedThisWeek: normalizeNumber(src?.assetsProcessedThisWeek),
    totalProcessedAssets: normalizeNumber(src?.totalProcessedAssets),
    excerpt: typeof src?.excerpt === "string" ? src.excerpt : "",
  };
}

export type MonthlyReport = {
  teams: Record<string, TeamData>;
  notes: Record<string, string>;
  sourceBreakdowns: SourceBreakdowns;
  highlights: HighlightsByMember;
  ajeMigrationMonthly: AjeMigrationMonthly;
  ajeMigrationWeekly: AjeMigrationWeekly;
  /** Report-wide note not tied to any one team — shown first in the Executive Summary's Notes list. */
  generalNotes: string;
  /** Replaces the "Total Tasks" glance card's usual auto-sum across every team when set — 0 means
   * unset (use the auto-calculated total), same "0 = nothing entered" convention every other
   * number field already uses. */
  totalTasksOverride: number;
  /** teamKey -> fieldKey -> which of that field's unitOptions is currently selected (e.g. "TB" vs
   * "GB" for Media Ingest's Storage Freed) — only meaningful for fields with unitOptions set. */
  fieldUnits: Record<string, Record<string, string>>;
  /** teamKey -> replaces that team's own pie card's "Total" center — its usual auto-sum of that
   * team's unitless slices — when set. 0 means unset (use the auto-calculated total), same
   * convention as totalTasksOverride above. */
  teamTotalOverrides: Record<string, number>;
};

/** Certain breakdowns start with specific sources pre-listed (rather than left for someone to type
 * from scratch) so the naming stays exactly consistent across months. Keyed by breakdown key alone
 * since those are unique across the whole schema. */
const STARTER_SOURCES: Record<string, string[]> = {
  artworkAndBadgesIngested: ["Show Artwork", "Movie Artwork", "Show Badges", "Movie Badges"],
  archiveInProgress: ["AJ360", "Atheer", "Doha Debates", "Syria Now", "Sadeem"],
};

/** Appends whichever starter sources aren't already present (by name, case-insensitive) — applied
 * on every read/save, not just to a brand-new month, so a month whose data existed before a starter
 * source was introduced still picks it up instead of it only ever showing up for future months. */
function withStarterSources(entries: SourceEntry[], breakdownKey: string): SourceEntry[] {
  const starters = STARTER_SOURCES[breakdownKey];
  if (!starters) return entries;
  const existing = new Set(entries.map((e) => e.source.trim().toLowerCase()));
  const missing = starters.filter((s) => !existing.has(s.toLowerCase()));
  const seeded = missing.map((source, i) => ({ id: `${breakdownKey}-seed-${entries.length + i}`, source, count: 0 }));
  return [...entries, ...seeded];
}

export function emptyReport(customActivities: CustomActivity[] = []): MonthlyReport {
  const teams: Record<string, TeamData> = {};
  const notes: Record<string, string> = {};
  const sourceBreakdowns: SourceBreakdowns = {};
  const fieldUnits: Record<string, Record<string, string>> = {};
  const teamTotalOverrides: Record<string, number> = {};
  for (const t of TEAMS) {
    teams[t.key] = {};
    notes[t.key] = "";
    sourceBreakdowns[t.key] = {};
    for (const sb of t.sourceBreakdowns ?? []) {
      sourceBreakdowns[t.key][sb.key] = withStarterSources([], sb.key);
    }
    if (t.key === CUSTOM_ACTIVITY_TEAM_KEY) {
      for (const activity of customActivities) {
        sourceBreakdowns[t.key][activity.id] = [];
      }
    }
    fieldUnits[t.key] = {};
    for (const f of t.fields) {
      if (f.unitOptions) fieldUnits[t.key][f.key] = f.unitOptions[0];
    }
    teamTotalOverrides[t.key] = 0;
  }
  const highlights: HighlightsByMember = {};
  for (const name of MEMBER_NAMES) highlights[name] = emptyHighlights();

  return {
    teams,
    notes,
    sourceBreakdowns,
    highlights,
    ajeMigrationMonthly: emptyAjeMigrationMonthly(),
    ajeMigrationWeekly: emptyAjeMigrationWeekly(),
    generalNotes: "",
    totalTasksOverride: 0,
    fieldUnits,
    teamTotalOverrides,
  };
}

function normalizeSourceEntries(raw: unknown, idPrefix: string, unitOptions?: string[]): SourceEntry[] {
  return Array.isArray(raw)
    ? raw.map((e, i) => {
        const entry = e as Partial<SourceEntry> | null;
        const count = Number(entry?.count);
        return {
          id: typeof entry?.id === "string" ? entry.id : `${idPrefix}-${i}`,
          source: typeof entry?.source === "string" ? entry.source : "",
          count: Number.isFinite(count) && count >= 0 ? count : 0,
          unit:
            unitOptions && typeof entry?.unit === "string" && unitOptions.includes(entry.unit)
              ? entry.unit
              : unitOptions?.[0],
        };
      })
    : [];
}

function normalizeOneHighlights(raw: unknown): ReportHighlights {
  const src = raw as Record<string, unknown> | null;
  return {
    mainAchievements: typeof src?.mainAchievements === "string" ? src.mainAchievements : "",
    challenges: typeof src?.challenges === "string" ? src.challenges : "",
    newInitiatives: typeof src?.newInitiatives === "string" ? src.newInitiatives : "",
  };
}

/** Accepts both the current per-member shape and the old flat shape (a single
 * {mainAchievements, challenges, newInitiatives} shared by everyone, saved before this feature
 * existed) — migrating the latter into LEGACY_HIGHLIGHTS_KEY instead of dropping it. */
function normalizeHighlights(raw: unknown): HighlightsByMember {
  const result: HighlightsByMember = {};
  for (const name of MEMBER_NAMES) result[name] = emptyHighlights();

  if (!raw || typeof raw !== "object") return result;
  const obj = raw as Record<string, unknown>;

  const isPerMember = MEMBER_NAMES.some((n) => obj[n] && typeof obj[n] === "object");
  if (isPerMember) {
    for (const name of MEMBER_NAMES) {
      if (obj[name]) result[name] = normalizeOneHighlights(obj[name]);
    }
    return result;
  }

  if (typeof obj.mainAchievements === "string" || typeof obj.challenges === "string" || typeof obj.newInitiatives === "string") {
    result[LEGACY_HIGHLIGHTS_KEY] = normalizeOneHighlights(obj);
  }
  return result;
}

/** Coerce arbitrary JSON into a well-formed MonthlyReport, dropping anything malformed. */
export function normalizeReport(raw: unknown, customActivities: CustomActivity[] = []): MonthlyReport {
  const src = raw as {
    teams?: Record<string, Record<string, unknown>>;
    notes?: Record<string, unknown>;
    sourceBreakdowns?: Record<string, Record<string, unknown>>;
    highlights?: Record<string, unknown>;
    ajeMigrationMonthly?: unknown;
    ajeMigrationWeekly?: unknown;
    generalNotes?: unknown;
    totalTasksOverride?: unknown;
    fieldUnits?: Record<string, Record<string, unknown>>;
    teamTotalOverrides?: Record<string, unknown>;
  } | null;
  const teamsSrc = src?.teams ?? {};
  const notesSrc = src?.notes ?? {};
  const sbSrc = src?.sourceBreakdowns ?? {};
  const highlightsSrc = src?.highlights ?? {};
  const fieldUnitsSrc = src?.fieldUnits ?? {};
  const teamTotalOverridesSrc = src?.teamTotalOverrides ?? {};

  const teams: Record<string, TeamData> = {};
  const notes: Record<string, string> = {};
  const sourceBreakdowns: SourceBreakdowns = {};
  const fieldUnits: Record<string, Record<string, string>> = {};
  const teamTotalOverrides: Record<string, number> = {};

  for (const team of TEAMS) {
    const teamSrc = teamsSrc[team.key] ?? {};
    const clean: TeamData = {};
    for (const field of team.fields) {
      const n = Number(teamSrc[field.key]);
      clean[field.key] = Number.isFinite(n) && n >= 0 ? n : 0;
    }
    teams[team.key] = clean;

    const note = notesSrc[team.key];
    notes[team.key] = typeof note === "string" ? note : "";

    fieldUnits[team.key] = {};
    for (const field of team.fields) {
      if (!field.unitOptions) continue;
      const raw = fieldUnitsSrc[team.key]?.[field.key];
      fieldUnits[team.key][field.key] =
        typeof raw === "string" && field.unitOptions.includes(raw) ? raw : field.unitOptions[0];
    }

    const overrideN = Number(teamTotalOverridesSrc[team.key]);
    teamTotalOverrides[team.key] = Number.isFinite(overrideN) && overrideN >= 0 ? overrideN : 0;

    sourceBreakdowns[team.key] = {};
    for (const sb of team.sourceBreakdowns ?? []) {
      const entries = normalizeSourceEntries(sbSrc[team.key]?.[sb.key], sb.key, sb.unitOptions);
      sourceBreakdowns[team.key][sb.key] = withStarterSources(entries, sb.key);
    }
    if (team.key === CUSTOM_ACTIVITY_TEAM_KEY) {
      for (const activity of customActivities) {
        sourceBreakdowns[team.key][activity.id] = normalizeSourceEntries(sbSrc[team.key]?.[activity.id], activity.id);
      }
    }
  }

  const highlights = normalizeHighlights(highlightsSrc);

  const totalTasksOverrideN = Number(src?.totalTasksOverride);

  return {
    teams,
    notes,
    sourceBreakdowns,
    highlights,
    ajeMigrationMonthly: normalizeAjeMigrationMonthly(src?.ajeMigrationMonthly),
    ajeMigrationWeekly: normalizeAjeMigrationWeekly(src?.ajeMigrationWeekly),
    generalNotes: typeof src?.generalNotes === "string" ? src.generalNotes : "",
    totalTasksOverride: Number.isFinite(totalTasksOverrideN) && totalTasksOverrideN >= 0 ? totalTasksOverrideN : 0,
    fieldUnits,
    teamTotalOverrides,
  };
}
