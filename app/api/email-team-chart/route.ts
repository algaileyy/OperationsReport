import { NextRequest, NextResponse } from "next/server";
import { getCustomActivities, getMonthlyReport } from "@/lib/db";
import { emptyReport } from "@/lib/report";
import { getTeam } from "@/lib/teams";
import { renderTeamChartGif } from "@/lib/emailTeamChart";

const MONTH_RE = /^\d{4}-\d{2}$/;

// Deliberately public (not in middleware's auth matcher) — same reasoning as /api/email-banner:
// this is an <img src> loaded by whoever receives the email, who is never signed into this app.
export async function GET(req: NextRequest) {
  const month = req.nextUrl.searchParams.get("month");
  const teamKey = req.nextUrl.searchParams.get("team");
  if (!month || !MONTH_RE.test(month) || !teamKey) {
    return NextResponse.json({ error: "Invalid month or team." }, { status: 400 });
  }

  const team = getTeam(teamKey);
  if (!team) {
    return NextResponse.json({ error: "Unknown team." }, { status: 404 });
  }

  const customActivities = await getCustomActivities();
  const data = (await getMonthlyReport(month)) ?? emptyReport(customActivities);
  const gif = renderTeamChartGif(team, data);
  if (!gif) {
    return NextResponse.json({ error: "Nothing to chart for this team this month." }, { status: 404 });
  }

  return new NextResponse(new Uint8Array(gif), {
    headers: {
      "Content-Type": "image/gif",
      "Cache-Control": "public, max-age=300",
    },
  });
}
