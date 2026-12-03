import { NextRequest, NextResponse } from "next/server";
import { getCustomActivities, getMonthlyReport } from "@/lib/db";
import { emptyReport } from "@/lib/report";
import { renderEmailBannerGif } from "@/lib/emailBanner";

const MONTH_RE = /^\d{4}-\d{2}$/;

// Deliberately public (not in middleware's auth matcher): this is the <img src> an email client
// renders for whoever receives the email, who is never signed into this app — same exposure as
// the public /report page itself, just as an image instead of HTML.
export async function GET(req: NextRequest) {
  const month = req.nextUrl.searchParams.get("month");
  if (!month || !MONTH_RE.test(month)) {
    return NextResponse.json({ error: "Invalid month." }, { status: 400 });
  }

  const customActivities = await getCustomActivities();
  const data = (await getMonthlyReport(month)) ?? emptyReport(customActivities);
  const gif = renderEmailBannerGif(month, data);

  return new NextResponse(new Uint8Array(gif), {
    headers: {
      "Content-Type": "image/gif",
      "Cache-Control": "public, max-age=300",
    },
  });
}
