import { after, NextResponse } from "next/server";
import { route } from "@/lib/server/errors";
import { requireCron } from "@/lib/server/cron-auth";
import { runJobWorker } from "@/lib/server/automation";

export const maxDuration = 300;

/**
 * Called every ~10 minutes by Supabase's scheduler (docs/SETUP.md, Step 8).
 * Answers right away and works afterwards, because the scheduler hangs up
 * after a few seconds. A lease keeps overlapping runs off the same job.
 */
export const GET = route(async (req: Request) => {
  requireCron(req);
  after(async () => {
    try {
      await runJobWorker(240_000);
    } catch (e) {
      console.error("[cron] job worker failed:", e instanceof Error ? e.message : "unknown error");
    }
  });
  return NextResponse.json({ ok: true, started: true }, { status: 202 });
});
