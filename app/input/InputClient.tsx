"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import MonthPicker from "./MonthPicker";
import SourceNameField from "./SourceNameField";
import AutoGrowTextarea from "./AutoGrowTextarea";
import HoursMinutesField from "./HoursMinutesField";
import { monthLabel } from "@/lib/months";
import {
  TEAMS,
  allowedTeamKeysFor,
  hasFullHighlightsAccess,
  ARCHIVING_COMMON_SOURCES,
  MEMBER_NAMES,
  type FieldConfig,
  type SourceBreakdownConfig,
} from "@/lib/teams";
import {
  AJE_METADATA_STATUS_OPTIONS,
  CUSTOM_ACTIVITY_TEAM_KEY,
  LEGACY_HIGHLIGHTS_KEY,
  sumSourceEntries,
  type CustomActivity,
  type MonthlyReport,
  type ReportHighlights,
  type SourceEntry,
} from "@/lib/report";
import { formatFieldValue } from "@/lib/format";

const ACCENT_HEX: Record<string, string> = {
  blue: "#2a78d6",
  orange: "#eb6834",
  aqua: "#1baf7a",
  violet: "#4a3aa7",
};

const inputStyle = {
  borderColor: "var(--border)",
  background: "var(--surface)",
  color: "var(--ink-primary)",
} as const;

function newId(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div
        className="w-full max-w-lg rounded-lg border p-5 shadow-xl"
        style={{ borderColor: "var(--border)", background: "var(--surface)" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-base font-semibold" style={{ color: "var(--ink-primary)" }}>
            {title}
          </h3>
          <button onClick={onClose} aria-label="Close" className="text-lg leading-none" style={{ color: "var(--ink-muted)" }}>
            ×
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

type Props = {
  role: "admin" | "member";
  name: string;
  publishedMonth: string | null;
  monthsWithData: string[];
  defaultMonth: string;
  initialData: MonthlyReport;
  initialRecipients: string[];
  initialCustomActivities: CustomActivity[];
};

export default function InputClient({
  role,
  name,
  publishedMonth,
  monthsWithData,
  defaultMonth,
  initialData,
  initialRecipients,
  initialCustomActivities,
}: Props) {
  const isAdmin = role === "admin";
  const router = useRouter();
  const allowedTeamKeys = allowedTeamKeysFor(role, name);
  const visibleTeams = allowedTeamKeys ? TEAMS.filter((t) => allowedTeamKeys.includes(t.key)) : TEAMS;
  const canSeeAllHighlights = hasFullHighlightsAccess(role, name);
  const [month, setMonth] = useState(defaultMonth);
  const [data, setData] = useState<MonthlyReport>(initialData);
  // Everyone else only ever sees their own Highlights entry, so an edit can't accidentally wipe
  // out someone else's — admin and Omaima see every member's (plus any pre-existing legacy entry,
  // only shown once it actually has content, so it doesn't clutter every month going forward).
  const legacyHighlights = data.highlights[LEGACY_HIGHLIGHTS_KEY];
  const legacyHasContent = Boolean(
    legacyHighlights && (legacyHighlights.mainAchievements || legacyHighlights.challenges || legacyHighlights.newInitiatives)
  );
  const visibleHighlightNames = canSeeAllHighlights
    ? [...MEMBER_NAMES, ...(legacyHasContent ? [LEGACY_HIGHLIGHTS_KEY] : [])]
    : [name];
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [customActivities, setCustomActivities] = useState<CustomActivity[]>(initialCustomActivities);
  const [newActivityLabel, setNewActivityLabel] = useState("");
  const [addingActivity, setAddingActivity] = useState(false);

  const [preparingEmail, setPreparingEmail] = useState(false);
  const [emailMsg, setEmailMsg] = useState<string | null>(null);
  const [emailPreview, setEmailPreview] = useState<{ month: string; subject: string; html: string; text: string } | null>(null);

  // Pre-fetched in the background so the "Prepare Email" click handler can call
  // navigator.clipboard.write() with no network wait in between — some browsers silently drop the
  // HTML clipboard format (falling back to plain text) once too much time passes after the click,
  // since clipboard writes are only reliably allowed within a short window of real user activation.
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/email-preview?month=${month}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (!cancelled && body) setEmailPreview({ month, subject: body.subject, html: body.html, text: body.text });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [month]);

  const [live, setLive] = useState(publishedMonth);
  const [publishMonth, setPublishMonth] = useState(publishedMonth ?? defaultMonth);
  const [publishing, setPublishing] = useState(false);
  const [activeTeam, setActiveTeam] = useState(visibleTeams[0]?.key ?? TEAMS[0].key);

  const [aiText, setAiText] = useState<Record<string, string>>({});
  const [aiLoading, setAiLoading] = useState<Record<string, boolean>>({});
  const [aiSummary, setAiSummary] = useState<Record<string, string>>({});
  const [aiError, setAiError] = useState<Record<string, string | null>>({});
  const [aiModalTeam, setAiModalTeam] = useState<string | null>(null);
  const [highlightsLoading, setHighlightsLoading] = useState(false);
  const [highlightsError, setHighlightsError] = useState<string | null>(null);
  const [highlightsModalMember, setHighlightsModalMember] = useState<string | null>(null);

  const [recipients, setRecipients] = useState<{ id: string; email: string }[]>(
    initialRecipients.map((email) => ({ id: newId("rcpt"), email }))
  );
  const [recipientsSaving, setRecipientsSaving] = useState(false);
  const [recipientsMsg, setRecipientsMsg] = useState<string | null>(null);
  const [sendingReminder, setSendingReminder] = useState(false);
  const [reminderMsg, setReminderMsg] = useState<string | null>(null);

  async function onSaveRecipients() {
    const emails = recipients.map((r) => r.email.trim()).filter(Boolean);
    setRecipientsSaving(true);
    setRecipientsMsg(null);
    const res = await fetch("/api/reminder-recipients", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ recipients: emails }),
    });
    setRecipientsSaving(false);
    setRecipientsMsg(res.ok ? "Saved." : "Failed to save — check that every address looks valid.");
  }

  async function onSendReminderNow() {
    setSendingReminder(true);
    setReminderMsg(null);
    try {
      const res = await fetch("/api/send-reminder", { method: "POST" });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "Failed to send.");
      setReminderMsg(`Sent to ${body.sent} recipient${body.sent === 1 ? "" : "s"}.`);
    } catch (err) {
      setReminderMsg(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setSendingReminder(false);
    }
  }

  /** Browsers can't push HTML into Outlook's compose window directly (no app can, for security
   * reasons) — the closest real equivalent is copying the rendered email as rich HTML to the
   * clipboard and opening a blank draft, so the user's one Ctrl+V paste lands fully styled. The
   * clipboard write itself must happen with as little delay as possible after the click — if it's
   * already prefetched (the common case), there's no network wait in between at all. */
  async function onPrepareEmail() {
    setEmailMsg(null);
    let data = emailPreview?.month === month ? emailPreview : null;

    if (!data) {
      setPreparingEmail(true);
      try {
        const res = await fetch(`/api/email-preview?month=${month}`);
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || "Failed to prepare email.");
        data = { month, subject: body.subject, html: body.html, text: body.text };
        setEmailPreview(data);
      } catch (err) {
        setEmailMsg(err instanceof Error ? err.message : "Something went wrong preparing the email.");
        setPreparingEmail(false);
        return;
      }
      setPreparingEmail(false);
    }

    try {
      if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
        await navigator.clipboard.write([
          new ClipboardItem({
            "text/html": new Blob([data.html], { type: "text/html" }),
            "text/plain": new Blob([data.text], { type: "text/plain" }),
          }),
        ]);
        window.open(`mailto:?subject=${encodeURIComponent(data.subject)}`, "_blank");
        setEmailMsg(
          "Copied! A new email draft is opening — paste (Ctrl+V) into the body. If it pastes as plain text, check the draft's Format Text is set to HTML, not Plain Text."
        );
      } else {
        await navigator.clipboard.writeText(data.text);
        setEmailMsg("Your browser can't copy styled HTML — copied a plain-text version instead. Try Chrome or Edge for the full design.");
      }
    } catch (err) {
      setEmailMsg(err instanceof Error ? err.message : "Something went wrong copying the email.");
    }
  }

  async function loadMonth(m: string) {
    setMonth(m);
    setLoading(true);
    setSaveMsg(null);
    const res = await fetch(`/api/report-data?month=${m}`);
    const body = await res.json();
    setData(body.data);
    setLoading(false);
  }

  async function onAddActivity() {
    const label = newActivityLabel.trim();
    if (!label) return;
    setAddingActivity(true);
    const res = await fetch("/api/production-support-activities", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label }),
    });
    setAddingActivity(false);
    if (res.ok) {
      const body = await res.json();
      setCustomActivities((list) => [...list, body.activity]);
      setData((d) => ({
        ...d,
        sourceBreakdowns: {
          ...d.sourceBreakdowns,
          [CUSTOM_ACTIVITY_TEAM_KEY]: { ...d.sourceBreakdowns[CUSTOM_ACTIVITY_TEAM_KEY], [body.activity.id]: [] },
        },
      }));
      setNewActivityLabel("");
    }
  }

  function setField(teamKey: string, fieldKey: string, value: string) {
    setData((d) => ({
      ...d,
      teams: {
        ...d.teams,
        [teamKey]: {
          ...d.teams[teamKey],
          [fieldKey]: value === "" ? 0 : Number(value),
        },
      },
    }));
  }

  function setHighlight(memberName: string, field: keyof ReportHighlights, value: string) {
    setData((d) => ({
      ...d,
      highlights: {
        ...d.highlights,
        [memberName]: {
          ...(d.highlights[memberName] ?? { mainAchievements: "", challenges: "", newInitiatives: "" }),
          [field]: value,
        },
      },
    }));
  }

  function setGeneralNotes(value: string) {
    setData((d) => ({ ...d, generalNotes: value }));
  }

  function setAjeMigrationMonthly(field: keyof MonthlyReport["ajeMigrationMonthly"], value: string) {
    setData((d) => ({
      ...d,
      ajeMigrationMonthly: {
        ...d.ajeMigrationMonthly,
        [field]: typeof d.ajeMigrationMonthly[field] === "number" ? (value === "" ? 0 : Number(value)) : value,
      },
    }));
  }

  function setAjeMigrationWeekly(field: keyof MonthlyReport["ajeMigrationWeekly"], value: string) {
    setData((d) => ({
      ...d,
      ajeMigrationWeekly: {
        ...d.ajeMigrationWeekly,
        [field]: typeof d.ajeMigrationWeekly[field] === "number" ? (value === "" ? 0 : Number(value)) : value,
      },
    }));
  }

  function setTotalTasksOverride(value: string) {
    setData((d) => ({ ...d, totalTasksOverride: value === "" ? 0 : Number(value) }));
  }

  function setFieldUnit(teamKey: string, fieldKey: string, unit: string) {
    setData((d) => ({
      ...d,
      fieldUnits: { ...d.fieldUnits, [teamKey]: { ...d.fieldUnits[teamKey], [fieldKey]: unit } },
    }));
  }

  function setTeamTotalOverride(teamKey: string, value: string) {
    setData((d) => ({
      ...d,
      teamTotalOverrides: { ...d.teamTotalOverrides, [teamKey]: value === "" ? 0 : Number(value) },
    }));
  }

  function setNote(teamKey: string, value: string) {
    setData((d) => ({
      ...d,
      notes: { ...d.notes, [teamKey]: value },
    }));
  }

  function setSourceEntries(teamKey: string, breakdownKey: string, entries: SourceEntry[]) {
    setData((d) => ({
      ...d,
      sourceBreakdowns: {
        ...d.sourceBreakdowns,
        [teamKey]: { ...d.sourceBreakdowns[teamKey], [breakdownKey]: entries },
      },
    }));
  }

  async function onAiFill(teamKey: string) {
    const text = (aiText[teamKey] ?? "").trim();
    if (!text) return;
    setAiLoading((s) => ({ ...s, [teamKey]: true }));
    setAiError((s) => ({ ...s, [teamKey]: null }));
    try {
      const res = await fetch("/api/ai-fill", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ teamKey, text }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "AI extraction failed.");
      const result = body.data as {
        fields?: Record<string, number>;
        sourceBreakdowns?: Record<string, { source: string; count: number }[]>;
        notes?: string;
        summary?: string;
      };

      setData((d) => {
        const nextTeamData = { ...d.teams[teamKey], ...(result.fields ?? {}) };
        const nextSbForTeam = { ...d.sourceBreakdowns[teamKey] };
        for (const [key, entries] of Object.entries(result.sourceBreakdowns ?? {})) {
          nextSbForTeam[key] = entries.map((e) => ({ id: newId("src"), source: e.source, count: e.count }));
        }
        return {
          ...d,
          teams: { ...d.teams, [teamKey]: nextTeamData },
          sourceBreakdowns: { ...d.sourceBreakdowns, [teamKey]: nextSbForTeam },
          notes: result.notes ? { ...d.notes, [teamKey]: result.notes } : d.notes,
        };
      });
      setAiSummary((s) => ({ ...s, [teamKey]: result.summary ?? "" }));
    } catch (err) {
      setAiError((s) => ({ ...s, [teamKey]: err instanceof Error ? err.message : "Something went wrong." }));
    } finally {
      setAiLoading((s) => ({ ...s, [teamKey]: false }));
    }
  }

  async function onAiDraftHighlights(memberName: string) {
    setHighlightsLoading(true);
    setHighlightsError(null);
    try {
      const res = await fetch("/api/ai-highlights", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || "AI draft failed.");
      setData((d) => ({ ...d, highlights: { ...d.highlights, [memberName]: body.data } }));
    } catch (err) {
      setHighlightsError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setHighlightsLoading(false);
    }
  }

  async function onSave() {
    setSaving(true);
    setSaveMsg(null);
    const res = await fetch("/api/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ month, data }),
    });
    setSaving(false);
    if (!res.ok) {
      setSaveMsg("Failed to save.");
    } else if (month === live) {
      setSaveMsg("Saved — this month is already live, no need to republish.");
    } else {
      setSaveMsg(`Saved. ${monthLabel(month)} is not the live report yet — use "Live report month" above to publish it.`);
    }
  }

  async function onPublish() {
    setPublishing(true);
    const res = await fetch("/api/publish", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ month: publishMonth }),
    });
    setPublishing(false);
    if (res.ok) setLive(publishMonth);
  }

  async function onSignOut() {
    await fetch("/api/logout", { method: "POST" });
    router.push("/");
    router.refresh();
  }

  return (
    <div>
      <div className="mb-8 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold" style={{ color: "var(--ink-primary)" }}>
            Media Operations Report — Data Entry
          </h1>
          <p className="text-sm" style={{ color: "var(--ink-secondary)" }}>
            Enter each team&apos;s numbers, then control which month is live on the public report.
          </p>
        </div>
        <button onClick={onSignOut} className="text-sm underline" style={{ color: "var(--ink-muted)" }}>
          Sign out
        </button>
      </div>

      {isAdmin && (
      <section className="mb-8 rounded-lg border p-4" style={{ borderColor: "var(--border)", background: "var(--surface)" }}>
        <h2 className="mb-2 text-sm font-semibold" style={{ color: "var(--ink-primary)" }}>
          Live report month
        </h2>
        <p className="mb-3 text-sm" style={{ color: "var(--ink-secondary)" }}>
          Currently showing on the public report: <strong>{live ? monthLabel(live) : "nothing published yet"}</strong>
        </p>
        <div className="flex items-end gap-2">
          <MonthPicker value={publishMonth} onChange={setPublishMonth} markedMonths={monthsWithData} />
          <button
            onClick={onPublish}
            disabled={publishing || publishMonth === live}
            className="rounded-md px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
            style={{ background: "#0ca30c" }}
          >
            {publishing ? "Publishing…" : "Set as live report"}
          </button>
        </div>
      </section>
      )}

      {isAdmin && (
      <section className="mb-8 rounded-lg border p-4" style={{ borderColor: "var(--border)", background: "var(--surface)" }}>
        <h2 className="mb-2 text-sm font-semibold" style={{ color: "var(--ink-primary)" }}>
          Team Reminders
        </h2>
        <p className="mb-3 text-sm" style={{ color: "var(--ink-secondary)" }}>
          These emails get a reminder to submit their numbers automatically near the end of each month, or whenever
          you send one manually below.
        </p>
        <div className="flex flex-col gap-2">
          {recipients.map((r) => (
            <div key={r.id} className="flex items-center gap-2">
              <input
                type="email"
                placeholder="name@example.com"
                value={r.email}
                onChange={(e) =>
                  setRecipients((list) => list.map((x) => (x.id === r.id ? { ...x, email: e.target.value } : x)))
                }
                className="flex-1 rounded-md border px-3 py-2 text-sm"
                style={inputStyle}
              />
              <button
                type="button"
                onClick={() => setRecipients((list) => list.filter((x) => x.id !== r.id))}
                aria-label="Remove recipient"
                className="px-2 text-sm"
                style={{ color: "#d03b3b" }}
              >
                ×
              </button>
            </div>
          ))}
          <button
            type="button"
            onClick={() => setRecipients((list) => [...list, { id: newId("rcpt"), email: "" }])}
            className="self-start rounded-md border px-3 py-1.5 text-sm font-medium"
            style={{ borderColor: "var(--border)", color: "var(--ink-secondary)" }}
          >
            + Add recipient
          </button>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button
            onClick={onSaveRecipients}
            disabled={recipientsSaving}
            className="rounded-md px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
            style={{ background: "#2a78d6" }}
          >
            {recipientsSaving ? "Saving…" : "Save recipients"}
          </button>
          <button
            onClick={onSendReminderNow}
            disabled={sendingReminder}
            className="rounded-md border px-3 py-1.5 text-sm font-medium disabled:opacity-50"
            style={{ borderColor: "var(--border)", color: "var(--ink-secondary)" }}
          >
            {sendingReminder ? "Sending…" : "Send reminder now"}
          </button>
          {(recipientsMsg || reminderMsg) && (
            <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
              {recipientsMsg} {reminderMsg}
            </span>
          )}
        </div>
      </section>
      )}

      <div className="mb-6 flex items-end justify-between gap-3">
        {isAdmin ? (
          <MonthPicker value={month} onChange={loadMonth} markedMonths={monthsWithData} label="Editing month" />
        ) : (
          <p className="text-sm" style={{ color: "var(--ink-secondary)" }}>
            Editing month: <strong style={{ color: "var(--ink-primary)" }}>{monthLabel(month)}</strong>
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          {emailMsg && (
            <span className="text-xs" style={{ color: "var(--ink-secondary)" }}>
              {emailMsg}
            </span>
          )}
          <button
            type="button"
            onClick={onPrepareEmail}
            disabled={preparingEmail}
            className="rounded-md border px-3 py-1.5 text-sm font-medium disabled:opacity-50"
            style={{ borderColor: "var(--border)", color: "var(--ink-secondary)" }}
          >
            {preparingEmail ? "Preparing…" : "✉️ Prepare Email"}
          </button>
          <Link href={`/input/preview?month=${month}`} className="text-sm underline" style={{ color: "var(--ink-secondary)" }}>
            Export this month&apos;s report
          </Link>
        </div>
      </div>

      {loading ? (
        <p className="text-sm" style={{ color: "var(--ink-muted)" }}>
          Loading…
        </p>
      ) : (
        <div className="flex flex-col gap-6">
          <section className="rounded-lg border p-5" style={{ borderColor: "var(--border)", background: "var(--surface)" }}>
            <h2 className="mb-4 text-base font-semibold" style={{ color: "var(--ink-primary)" }}>
              Prelaunch Preparation - AJE Migration
            </h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="flex flex-col gap-1">
                <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                  Total Assets to Migrate
                </span>
                <input
                  type="number"
                  min={0}
                  inputMode="numeric"
                  value={data.ajeMigrationMonthly.totalAssetsToMigrate || ""}
                  onChange={(e) => setAjeMigrationMonthly("totalAssetsToMigrate", e.target.value)}
                  className="rounded-md border px-3 py-2 text-sm"
                  style={inputStyle}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                  Total Assets Processing
                </span>
                <input
                  type="number"
                  min={0}
                  inputMode="numeric"
                  value={data.ajeMigrationMonthly.totalAssetsProcessing || ""}
                  onChange={(e) => setAjeMigrationMonthly("totalAssetsProcessing", e.target.value)}
                  className="rounded-md border px-3 py-2 text-sm"
                  style={inputStyle}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                  Assets Processed This Month
                </span>
                <input
                  type="number"
                  min={0}
                  inputMode="numeric"
                  value={data.ajeMigrationMonthly.assetsProcessedThisMonth || ""}
                  onChange={(e) => setAjeMigrationMonthly("assetsProcessedThisMonth", e.target.value)}
                  className="rounded-md border px-3 py-2 text-sm"
                  style={inputStyle}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                  Total Processed Assets
                </span>
                <input
                  type="number"
                  min={0}
                  inputMode="numeric"
                  value={data.ajeMigrationMonthly.totalProcessedAssets || ""}
                  onChange={(e) => setAjeMigrationMonthly("totalProcessedAssets", e.target.value)}
                  className="rounded-md border px-3 py-2 text-sm"
                  style={inputStyle}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                  Metadata Status
                </span>
                <select
                  value={data.ajeMigrationMonthly.metadataStatus}
                  onChange={(e) => setAjeMigrationMonthly("metadataStatus", e.target.value)}
                  className="rounded-md border px-3 py-2 text-sm"
                  style={inputStyle}
                >
                  <option value="">Select status…</option>
                  {AJE_METADATA_STATUS_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="mt-4">
              <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                PASC Status
              </span>
              <div className="mt-1 grid grid-cols-1 gap-4 sm:grid-cols-3">
                <label className="flex flex-col gap-1">
                  <span className="text-xs" style={{ color: "var(--ink-muted)" }}>
                    Clear for Sale
                  </span>
                  <input
                    type="number"
                    min={0}
                    inputMode="numeric"
                    value={data.ajeMigrationMonthly.pascClearForSale || ""}
                    onChange={(e) => setAjeMigrationMonthly("pascClearForSale", e.target.value)}
                    className="rounded-md border px-3 py-2 text-sm"
                    style={inputStyle}
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-xs" style={{ color: "var(--ink-muted)" }}>
                    Has Restrictions
                  </span>
                  <input
                    type="number"
                    min={0}
                    inputMode="numeric"
                    value={data.ajeMigrationMonthly.pascHasRestrictions || ""}
                    onChange={(e) => setAjeMigrationMonthly("pascHasRestrictions", e.target.value)}
                    className="rounded-md border px-3 py-2 text-sm"
                    style={inputStyle}
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-xs" style={{ color: "var(--ink-muted)" }}>
                    No PASCs
                  </span>
                  <input
                    type="number"
                    min={0}
                    inputMode="numeric"
                    value={data.ajeMigrationMonthly.pascNoPascs || ""}
                    onChange={(e) => setAjeMigrationMonthly("pascNoPascs", e.target.value)}
                    className="rounded-md border px-3 py-2 text-sm"
                    style={inputStyle}
                  />
                </label>
              </div>
            </div>
            <label className="mt-4 flex flex-col gap-1">
              <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                Process Excerpt
              </span>
              <AutoGrowTextarea
                value={data.ajeMigrationMonthly.excerpt}
                onChange={(e) => setAjeMigrationMonthly("excerpt", e.target.value)}
                rows={2}
                placeholder="A short description of our process with AJE…"
                className="rounded-md border px-3 py-2 text-sm"
                style={inputStyle}
              />
            </label>
          </section>

          <section className="rounded-lg border p-5" style={{ borderColor: "var(--border)", background: "var(--surface)" }}>
            <h2 className="mb-4 text-base font-semibold" style={{ color: "var(--ink-primary)" }}>
              AJE Migration - Weekly Update
            </h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <label className="flex flex-col gap-1">
                <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                  Total Assets to Migrate
                </span>
                <input
                  type="number"
                  min={0}
                  inputMode="numeric"
                  value={data.ajeMigrationWeekly.totalAssetsToMigrate || ""}
                  onChange={(e) => setAjeMigrationWeekly("totalAssetsToMigrate", e.target.value)}
                  className="rounded-md border px-3 py-2 text-sm"
                  style={inputStyle}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                  Assets Received from Media Desk
                </span>
                <input
                  type="number"
                  min={0}
                  inputMode="numeric"
                  value={data.ajeMigrationWeekly.assetsReceivedFromMediaDesk || ""}
                  onChange={(e) => setAjeMigrationWeekly("assetsReceivedFromMediaDesk", e.target.value)}
                  className="rounded-md border px-3 py-2 text-sm"
                  style={inputStyle}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                  Assets Processing by Media Ingest Team
                </span>
                <input
                  type="number"
                  min={0}
                  inputMode="numeric"
                  value={data.ajeMigrationWeekly.assetsProcessingByMediaIngestTeam || ""}
                  onChange={(e) => setAjeMigrationWeekly("assetsProcessingByMediaIngestTeam", e.target.value)}
                  className="rounded-md border px-3 py-2 text-sm"
                  style={inputStyle}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                  Assets Processed This Week
                </span>
                <input
                  type="number"
                  min={0}
                  inputMode="numeric"
                  value={data.ajeMigrationWeekly.assetsProcessedThisWeek || ""}
                  onChange={(e) => setAjeMigrationWeekly("assetsProcessedThisWeek", e.target.value)}
                  className="rounded-md border px-3 py-2 text-sm"
                  style={inputStyle}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                  Total Processed Assets
                </span>
                <input
                  type="number"
                  min={0}
                  inputMode="numeric"
                  value={data.ajeMigrationWeekly.totalProcessedAssets || ""}
                  onChange={(e) => setAjeMigrationWeekly("totalProcessedAssets", e.target.value)}
                  className="rounded-md border px-3 py-2 text-sm"
                  style={inputStyle}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                  Metadata Status
                </span>
                <select
                  value={data.ajeMigrationWeekly.metadataStatus}
                  onChange={(e) => setAjeMigrationWeekly("metadataStatus", e.target.value)}
                  className="rounded-md border px-3 py-2 text-sm"
                  style={inputStyle}
                >
                  <option value="">Select status…</option>
                  {AJE_METADATA_STATUS_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="mt-4">
              <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                PASCs Status
              </span>
              <div className="mt-1 grid grid-cols-1 gap-4 sm:grid-cols-3">
                <label className="flex flex-col gap-1">
                  <span className="text-xs" style={{ color: "var(--ink-muted)" }}>
                    Clear for Sale
                  </span>
                  <input
                    type="number"
                    min={0}
                    inputMode="numeric"
                    value={data.ajeMigrationWeekly.pascClearForSale || ""}
                    onChange={(e) => setAjeMigrationWeekly("pascClearForSale", e.target.value)}
                    className="rounded-md border px-3 py-2 text-sm"
                    style={inputStyle}
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-xs" style={{ color: "var(--ink-muted)" }}>
                    Has Restrictions
                  </span>
                  <input
                    type="number"
                    min={0}
                    inputMode="numeric"
                    value={data.ajeMigrationWeekly.pascHasRestrictions || ""}
                    onChange={(e) => setAjeMigrationWeekly("pascHasRestrictions", e.target.value)}
                    className="rounded-md border px-3 py-2 text-sm"
                    style={inputStyle}
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-xs" style={{ color: "var(--ink-muted)" }}>
                    No PASCs
                  </span>
                  <input
                    type="number"
                    min={0}
                    inputMode="numeric"
                    value={data.ajeMigrationWeekly.pascNoPascs || ""}
                    onChange={(e) => setAjeMigrationWeekly("pascNoPascs", e.target.value)}
                    className="rounded-md border px-3 py-2 text-sm"
                    style={inputStyle}
                  />
                </label>
              </div>
            </div>
            <label className="mt-4 flex flex-col gap-1">
              <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                Process Excerpt
              </span>
              <AutoGrowTextarea
                value={data.ajeMigrationWeekly.excerpt}
                onChange={(e) => setAjeMigrationWeekly("excerpt", e.target.value)}
                rows={2}
                placeholder="A short description of our process with AJE…"
                className="rounded-md border px-3 py-2 text-sm"
                style={inputStyle}
              />
            </label>
          </section>

          <section className="rounded-lg border p-5" style={{ borderColor: "var(--border)", background: "var(--surface)" }}>
            <h2 className="mb-1 text-base font-semibold" style={{ color: "var(--ink-primary)" }}>
              Report Highlights
            </h2>
            <p className="mb-4 text-xs" style={{ color: "var(--ink-muted)" }}>
              {canSeeAllHighlights
                ? "Each person's entry is separate — editing one never changes anyone else's."
                : "This is your own entry — other team members' Highlights are separate and you can't edit theirs."}
            </p>
            <div className="flex flex-col gap-4">
              {visibleHighlightNames.map((memberName) => {
                const h = data.highlights[memberName] ?? { mainAchievements: "", challenges: "", newInitiatives: "" };
                return (
                  <div key={memberName} className="rounded-md border p-4" style={{ borderColor: "var(--border)" }}>
                    <div className="mb-3 flex items-center justify-between gap-3">
                      <h3 className="text-sm font-semibold" style={{ color: "var(--ink-primary)" }}>
                        {visibleHighlightNames.length > 1 ? memberName : "Your Highlights"}
                      </h3>
                      <button
                        type="button"
                        onClick={() => setHighlightsModalMember(memberName)}
                        className="rounded-md border px-3 py-1.5 text-sm font-medium"
                        style={{ borderColor: "var(--border)", color: "var(--ink-secondary)" }}
                      >
                        ✨ Draft with AI
                      </button>
                    </div>
                    <div className="flex flex-col gap-4">
                      <label className="flex flex-col gap-1">
                        <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                          Main Achievements
                        </span>
                        <AutoGrowTextarea
                          value={h.mainAchievements}
                          onChange={(e) => setHighlight(memberName, "mainAchievements", e.target.value)}
                          rows={3}
                          placeholder="What went well this month…"
                          className="rounded-md border px-3 py-2 text-sm"
                          style={inputStyle}
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                          Challenges
                        </span>
                        <AutoGrowTextarea
                          value={h.challenges}
                          onChange={(e) => setHighlight(memberName, "challenges", e.target.value)}
                          rows={3}
                          placeholder="What was difficult or blocked this month…"
                          className="rounded-md border px-3 py-2 text-sm"
                          style={inputStyle}
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                          New Initiatives
                        </span>
                        <AutoGrowTextarea
                          value={h.newInitiatives}
                          onChange={(e) => setHighlight(memberName, "newInitiatives", e.target.value)}
                          rows={3}
                          placeholder="What's starting up or planned…"
                          className="rounded-md border px-3 py-2 text-sm"
                          style={inputStyle}
                        />
                      </label>
                    </div>
                  </div>
                );
              })}
              <label className="flex flex-col gap-1">
                <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                  General Notes
                </span>
                <AutoGrowTextarea
                  value={data.generalNotes}
                  onChange={(e) => setGeneralNotes(e.target.value)}
                  rows={3}
                  placeholder="Anything worth calling out that isn't specific to one team…"
                  className="rounded-md border px-3 py-2 text-sm"
                  style={inputStyle}
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                  Total Tasks Override
                </span>
                <input
                  type="number"
                  min={0}
                  inputMode="numeric"
                  value={data.totalTasksOverride || ""}
                  onChange={(e) => setTotalTasksOverride(e.target.value)}
                  placeholder="Leave blank to auto-calculate from all teams' numbers below"
                  className="w-full max-w-xs rounded-md border px-3 py-2 text-sm"
                  style={inputStyle}
                />
                <span className="text-xs" style={{ color: "var(--ink-muted)" }}>
                  Replaces the &quot;Total Tasks&quot; glance card on the report. Leave blank to keep
                  it auto-calculated.
                </span>
              </label>
            </div>
          </section>

          <div className="flex flex-wrap gap-1 border-b" style={{ borderColor: "var(--border)" }}>
            {visibleTeams.map((team) => {
              const accent = ACCENT_HEX[team.accent];
              const active = team.key === activeTeam;
              return (
                <button
                  key={team.key}
                  onClick={() => setActiveTeam(team.key)}
                  className="flex items-center gap-2 px-3 py-2 text-sm font-medium"
                  style={{
                    color: active ? "var(--ink-primary)" : "var(--ink-secondary)",
                    borderBottom: active ? `2px solid ${accent}` : "2px solid transparent",
                    marginBottom: "-1px",
                  }}
                >
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: accent }} />
                  {team.name}
                </button>
              );
            })}
          </div>

          {visibleTeams.filter((team) => team.key === activeTeam).map((team) => {
            const teamData = data.teams[team.key] ?? {};
            const accent = ACCENT_HEX[team.accent];
            return (
              <section
                key={team.key}
                className="rounded-lg border p-5"
                style={{ borderColor: "var(--border)", background: "var(--surface)" }}
              >
                <div className="mb-4 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="h-2.5 w-2.5 rounded-full" style={{ background: accent }} />
                    <h2 className="text-base font-semibold" style={{ color: "var(--ink-primary)" }}>
                      {team.name}
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAiModalTeam(team.key)}
                    className="rounded-md border px-3 py-1.5 text-sm font-medium"
                    style={{ borderColor: "var(--border)", color: "var(--ink-secondary)" }}
                  >
                    ✨ AI Fill
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {team.fields
                    .filter((field) => !field.segmentSlot)
                    .map((field) => (
                      <label key={field.key} className="flex flex-col gap-1">
                        <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                          {field.label}
                          {field.unit && ` (${field.unit})`}
                        </span>
                        {field.hoursMinutesInput ? (
                          <HoursMinutesField
                            value={teamData[field.key] ?? 0}
                            onChange={(v) => setField(team.key, field.key, String(v))}
                          />
                        ) : (
                          <div className="flex gap-2">
                            <input
                              type="number"
                              min={0}
                              inputMode="numeric"
                              value={teamData[field.key] ?? ""}
                              onChange={(e) => setField(team.key, field.key, e.target.value)}
                              className="flex-1 rounded-md border px-3 py-2 text-sm"
                              style={inputStyle}
                            />
                            {field.unitOptions && (
                              <select
                                value={data.fieldUnits[team.key]?.[field.key] ?? field.unitOptions[0]}
                                onChange={(e) => setFieldUnit(team.key, field.key, e.target.value)}
                                className="rounded-md border px-2 py-2 text-sm"
                                style={inputStyle}
                              >
                                {field.unitOptions.map((u) => (
                                  <option key={u} value={u}>
                                    {u}
                                  </option>
                                ))}
                              </select>
                            )}
                          </div>
                        )}
                      </label>
                    ))}
                </div>

                {(() => {
                  const configBreakdowns = team.sourceBreakdowns ?? [];
                  // Custom Production Support Activities (e.g. "Production support meeting") slot in
                  // right after the fixed Upscaling entry, so they render as part of the same segment
                  // instead of opening a second "Production Support Activities" heading further down.
                  const breakdowns: SourceBreakdownConfig[] =
                    team.key === CUSTOM_ACTIVITY_TEAM_KEY
                      ? configBreakdowns.flatMap((sb) =>
                          sb.key === "upscalingBySource"
                            ? [
                                sb,
                                ...customActivities.map((a) => ({
                                  key: a.id,
                                  label: a.label,
                                  segment: "Production Support Activities",
                                  commonSources: ARCHIVING_COMMON_SOURCES,
                                })),
                              ]
                            : [sb]
                        )
                      : configBreakdowns;
                  const slotFields = (segment: string, position: "start" | "end") =>
                    team.fields.filter((f) => f.segmentSlot?.segment === segment && f.segmentSlot.position === position);

                  const plainFieldBlock = (field: FieldConfig, topMargin: string) => (
                    <div key={field.key} className={topMargin}>
                      <label className="flex flex-col gap-1">
                        <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                          {field.label}
                          {field.unit && ` (${field.unit})`}
                        </span>
                        {field.hoursMinutesInput ? (
                          <HoursMinutesField
                            value={teamData[field.key] ?? 0}
                            onChange={(v) => setField(team.key, field.key, String(v))}
                          />
                        ) : (
                          <input
                            type="number"
                            min={0}
                            inputMode="numeric"
                            value={teamData[field.key] ?? ""}
                            onChange={(e) => setField(team.key, field.key, e.target.value)}
                            className="w-full max-w-xs rounded-md border px-3 py-2 text-sm"
                            style={inputStyle}
                          />
                        )}
                      </label>
                    </div>
                  );

                  const nodes: ReactNode[] = [];
                  breakdowns.forEach((sb, i) => {
                    const entries = data.sourceBreakdowns[team.key]?.[sb.key] ?? [];
                    const isNewSegment = !!sb.segment && sb.segment !== breakdowns[i - 1]?.segment;
                    const isLastOfSegment = !!sb.segment && sb.segment !== breakdowns[i + 1]?.segment;

                    if (isNewSegment) {
                      nodes.push(
                        <h3
                          key={`heading-${sb.segment}`}
                          className="mb-2 mt-6 border-t pt-4 text-xs font-semibold uppercase tracking-wide"
                          style={{ borderColor: "var(--border)", color: "var(--ink-muted)" }}
                        >
                          {sb.segment}
                        </h3>
                      );
                      for (const field of slotFields(sb.segment!, "start")) {
                        nodes.push(plainFieldBlock(field, "mb-4"));
                      }
                    }

                    nodes.push(
                      <div key={sb.key} className={isNewSegment ? "" : "mt-4"}>
                        <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                          {sb.label} (by source
                          {sb.unit ? `, ${sb.unit}` : sb.unitOptions ? `, ${sb.unitOptions.join(" or ")}` : ""})
                        </span>
                        <div className="mt-1 flex flex-col gap-2">
                          {entries.map((entry) => (
                            <div key={entry.id} className="flex items-center gap-2">
                              <SourceNameField
                                commonSources={sb.commonSources}
                                value={entry.source}
                                onChange={(value) =>
                                  setSourceEntries(
                                    team.key,
                                    sb.key,
                                    entries.map((x) => (x.id === entry.id ? { ...x, source: value } : x))
                                  )
                                }
                              />
                              <input
                                type="number"
                                min={0}
                                value={entry.count}
                                onChange={(e) =>
                                  setSourceEntries(
                                    team.key,
                                    sb.key,
                                    entries.map((x) => (x.id === entry.id ? { ...x, count: Number(e.target.value) || 0 } : x))
                                  )
                                }
                                className="w-24 rounded-md border px-3 py-2 text-sm"
                                style={inputStyle}
                              />
                              {sb.unitOptions && (
                                <select
                                  value={entry.unit ?? sb.unitOptions[0]}
                                  onChange={(e) =>
                                    setSourceEntries(
                                      team.key,
                                      sb.key,
                                      entries.map((x) => (x.id === entry.id ? { ...x, unit: e.target.value } : x))
                                    )
                                  }
                                  className="rounded-md border px-2 py-2 text-sm"
                                  style={inputStyle}
                                >
                                  {sb.unitOptions.map((u) => (
                                    <option key={u} value={u}>
                                      {u}
                                    </option>
                                  ))}
                                </select>
                              )}
                              <button
                                type="button"
                                onClick={() => setSourceEntries(team.key, sb.key, entries.filter((x) => x.id !== entry.id))}
                                aria-label="Remove source"
                                className="px-2 text-sm"
                                style={{ color: "#d03b3b" }}
                              >
                                ×
                              </button>
                            </div>
                          ))}
                          <button
                            type="button"
                            onClick={() =>
                              setSourceEntries(team.key, sb.key, [
                                ...entries,
                                { id: newId("src"), source: "", count: 0, unit: sb.unitOptions?.[0] },
                              ])
                            }
                            className="self-start rounded-md border px-3 py-1.5 text-sm font-medium"
                            style={{ borderColor: "var(--border)", color: "var(--ink-secondary)" }}
                          >
                            + Add source
                          </button>
                          {sb.unitOptions && entries.length > 0 && (
                            <p className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                              Total:{" "}
                              <strong style={{ color: "var(--ink-primary)" }}>
                                {formatFieldValue(sumSourceEntries(entries, sb), sb.unitOptions[0])}
                              </strong>
                            </p>
                          )}
                        </div>
                      </div>
                    );

                    if (isLastOfSegment) {
                      for (const field of slotFields(sb.segment!, "end")) {
                        nodes.push(plainFieldBlock(field, "mt-4"));
                      }
                      if (team.key === CUSTOM_ACTIVITY_TEAM_KEY && sb.segment === "Production Support Activities") {
                        nodes.push(
                          <div key="add-activity" className="mt-4 flex items-center gap-2">
                            <input
                              type="text"
                              value={newActivityLabel}
                              onChange={(e) => setNewActivityLabel(e.target.value)}
                              placeholder="New activity name (e.g. Production support meeting)"
                              className="max-w-xs flex-1 rounded-md border px-3 py-2 text-sm"
                              style={inputStyle}
                            />
                            <button
                              type="button"
                              onClick={onAddActivity}
                              disabled={addingActivity || !newActivityLabel.trim()}
                              className="rounded-md border px-3 py-1.5 text-sm font-medium disabled:opacity-50"
                              style={{ borderColor: "var(--border)", color: "var(--ink-secondary)" }}
                            >
                              {addingActivity ? "Adding…" : "+ Add activity"}
                            </button>
                          </div>
                        );
                      }
                    }
                  });
                  return nodes;
                })()}

                <label className="mt-4 flex flex-col gap-1">
                  <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                    Total Tasks Override (this team&apos;s graph)
                  </span>
                  <input
                    type="number"
                    min={0}
                    inputMode="numeric"
                    value={data.teamTotalOverrides?.[team.key] || ""}
                    onChange={(e) => setTeamTotalOverride(team.key, e.target.value)}
                    placeholder="Leave blank to auto-calculate from this team's numbers above"
                    className="w-full max-w-xs rounded-md border px-3 py-2 text-sm"
                    style={inputStyle}
                  />
                  <span className="text-xs" style={{ color: "var(--ink-muted)" }}>
                    Replaces the total shown in the center of this team&apos;s pie chart on the
                    report. Leave blank to keep it auto-calculated.
                  </span>
                </label>

                <label className="mt-4 flex flex-col gap-1">
                  <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                    Notes
                  </span>
                  <AutoGrowTextarea
                    value={data.notes?.[team.key] ?? ""}
                    onChange={(e) => setNote(team.key, e.target.value)}
                    rows={2}
                    placeholder="Anything worth calling out for this team this month…"
                    className="rounded-md border px-3 py-2 text-sm"
                    style={inputStyle}
                  />
                </label>

                {aiModalTeam === team.key && (
                  <Modal title={`AI Fill — ${team.name}`} onClose={() => setAiModalTeam(null)}>
                    <label className="flex flex-col gap-1">
                      <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                        Describe this month in plain English, and AI will fill in the numbers below.
                      </span>
                      <AutoGrowTextarea
                        value={aiText[team.key] ?? ""}
                        onChange={(e) => setAiText((s) => ({ ...s, [team.key]: e.target.value }))}
                        rows={4}
                        placeholder="e.g. We uploaded 62 assets to Frame.io, had 15 catch-up originals, and archived projects for Atheer (42TB) and Doha Debates (18TB)…"
                        className="rounded-md border px-3 py-2 text-sm"
                        style={inputStyle}
                      />
                    </label>
                    <div className="mt-3 flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => onAiFill(team.key)}
                        disabled={aiLoading[team.key] || !(aiText[team.key] ?? "").trim()}
                        className="rounded-md px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
                        style={{ background: accent }}
                      >
                        {aiLoading[team.key] ? "Filling…" : "Fill with AI"}
                      </button>
                      {aiError[team.key] && (
                        <span className="text-sm" style={{ color: "#d03b3b" }}>
                          {aiError[team.key]}
                        </span>
                      )}
                    </div>
                    {aiSummary[team.key] && (
                      <>
                        <p className="mt-3 text-sm italic" style={{ color: "var(--ink-secondary)" }}>
                          AI understood: {aiSummary[team.key]}
                        </p>
                        <p className="mt-2 text-sm" style={{ color: "var(--ink-muted)" }}>
                          Fields below have been updated — close this, review, then hit Save.
                        </p>
                      </>
                    )}
                  </Modal>
                )}
              </section>
            );
          })}

          {highlightsModalMember && (
            <Modal title={`Draft Highlights with AI — ${highlightsModalMember}`} onClose={() => setHighlightsModalMember(null)}>
              <p className="mb-3 text-sm" style={{ color: "var(--ink-secondary)" }}>
                Uses this month&apos;s saved numbers and notes across all teams to draft Main Achievements,
                Challenges, and New Initiatives for this entry.
              </p>
              {highlightsError && (
                <p className="mb-3 text-sm" style={{ color: "#d03b3b" }}>
                  {highlightsError}
                </p>
              )}
              <button
                type="button"
                onClick={() => onAiDraftHighlights(highlightsModalMember)}
                disabled={highlightsLoading}
                className="rounded-md px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
                style={{ background: "#2a78d6" }}
              >
                {highlightsLoading ? "Drafting…" : "Generate draft"}
              </button>
              <p className="mt-3 text-sm" style={{ color: "var(--ink-muted)" }}>
                The draft will fill the three fields above — close this, then review and edit them there before
                saving.
              </p>
            </Modal>
          )}

          <div className="flex items-center gap-3">
            <button
              onClick={onSave}
              disabled={saving}
              className="rounded-md px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
              style={{ background: "#2a78d6" }}
            >
              {saving ? "Saving…" : `Save ${monthLabel(month)}`}
            </button>
            {saveMsg && (
              <span className="text-sm" style={{ color: "var(--ink-secondary)" }}>
                {saveMsg}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
