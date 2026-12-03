import { NextRequest, NextResponse } from "next/server";
import { getCustomActivities, getMonthlyReport } from "@/lib/db";
import { emptyReport } from "@/lib/report";
import { buildReportEmailHtml, buildReportEmailText } from "@/lib/reportEmail";
import { monthLabel } from "@/lib/months";
import { SESSION_COOKIE, verifySession } from "@/lib/auth";

const MONTH_RE = /^\d{4}-\d{2}$/;

export async function GET(req: NextRequest) {
  const session = await verifySession(req.cookies.get(SESSION_COOKIE)?.value);
  if (!session) {
    return NextResponse.json({ error: "Not signed in." }, { status: 401 });
  }

  const month = req.nextUrl.searchParams.get("month");
  if (!month || !MONTH_RE.test(month)) {
    return NextResponse.json({ error: "Invalid month." }, { status: 400 });
  }

  const customActivities = await getCustomActivities();
  const data = (await getMonthlyReport(month)) ?? emptyReport(customActivities);
  const reportUrl = new URL("/report", req.nextUrl.origin).toString();
  const bannerUrl = new URL(`/api/email-banner?month=${month}`, req.nextUrl.origin).toString();
  const teamChartUrlBase = new URL(`/api/email-team-chart?month=${month}`, req.nextUrl.origin).toString();

  return NextResponse.json({
    subject: `Media Operations Report — ${monthLabel(month)}`,
    html: buildReportEmailHtml(month, data, customActivities, reportUrl, bannerUrl, teamChartUrlBase),
    text: buildReportEmailText(month, data, reportUrl),
  });
}
