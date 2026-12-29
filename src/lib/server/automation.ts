import "server-only";
import { QUESTIONS_PER_DAY } from "@/config/game";
import { CATEGORIES } from "@/lib/content-checks";
import { addDays } from "@/lib/time";
import { getSettings } from "@/lib/server/admin/settings";
import { advanceJob, createJob, listJobs, MAX_JOB_QUANTITY, goodCount, monthlyUsage, resumeWaitingJobs, runnableJobIds } from "@/lib/server/ai/pipeline";
import { getAiProvider } from "@/lib/server/ai/provider";
import { replaceRemovedScheduled, fillSchedule, getPlayableChallenge, inventoryStatus, today } from "@/lib/server/challenges";
import { getDb } from "@/lib/db";
import { now } from "@/lib/server/clock";
import { flushAdminEmails } from "@/lib/server/email";
import { notifyAdmin, resolveNotifications } from "@/lib/server/notify";
import { pruneRateLimits } from "@/lib/server/ratelimit";

/**
 * Daily maintenance (Vercel Cron, once a day). Everything here is opt-in via
 * admin settings except publishing today's already-approved challenge and
 * sending inventory warnings. No step spends money unless auto-generation is
 * enabled AND an API key is configured AND monthly limits allow it.
 */
export async function runDailyMaintenance(budgetMs = 240_000): Promise<Record<string, unknown>> {
  const log: Record<string, unknown> = {};
  try {
    await dailySteps(log, budgetMs);
  } finally {
    log.emailed = await flushAdminEmails(); // even when a step failed: that's when alerts matter most
  }
  return log;
}

async function dailySteps(log: Record<string, unknown>, budgetMs: number): Promise<void> {
  const started = Date.now();
  const s = await getSettings();
  const t = today();

  // Swap out rejected/archived questions before anything is published.
  log.replaced = (await replaceRemovedScheduled()).replaced;

  const ch = await getPlayableChallenge(t);
  log.todayPublished = Boolean(ch);

  if (s.autoSchedule) {
    const r = await fillSchedule(addDays(t, 1), s.scheduleAheadDays, "system", "auto");
    log.scheduled = r.created;
    // Later gaps are normal while the reserve is short (a refill covers them); a gap this close isn't.
    if (r.missing.length && r.missing[0] < addDays(t, s.inventoryThresholdDays)) {
      await notifyAdmin("schedule_gap", "warning", `Auto-schedule couldn't fill ${r.missing.length} day(s) starting ${r.missing[0]}: not enough balanced approved questions.`, `gap:${r.missing[0]}`);
    }
  }

  const inv = await inventoryStatus();
  log.inventoryDays = inv.inventoryDays;
  if (inv.inventoryDays >= s.inventoryThresholdDays) {
    await resolveNotifications("inventory_low");
  } else {
    await notifyAdmin(
      "inventory_low",
      inv.inventoryDays < 3 ? "error" : "warning",
      `Approved inventory covers about ${inv.inventoryDays} day(s), below your ${s.inventoryThresholdDays}-day threshold. ${inv.reviewQueue} question(s) are waiting for review.`,
      // One alert per episode, plus one more if it gets critical.
      inv.inventoryDays < 3 ? "inventory_low:critical" : "inventory_low",
    );
  }
  if (s.autoGenerate) {
    const r = await ensureSupply();
    if (r.jobId) log.autoJob = r.jobId;
    else log.autoGenerate = `skipped: ${r.reason}`;
    if (r.reason === "no_key") {
      await notifyAdmin("ai_missing", "warning", "Automatic generation is on, but ANTHROPIC_API_KEY is not configured.", "ai_missing");
    } else if (r.reason === "monthly_limit") {
      await notifyAdmin("budget", "warning", "Automatic generation skipped: monthly limit reached.", `budget-month:${t.slice(0, 7)}`);
    } else if (r.reason === "error") {
      await notifyAdmin("job_failed", "error", `Automatic generation could not start: ${r.error}`, `autojob:${t}`);
    }
  }

  log.advancedJobs = await advanceWaitingJobs(started, budgetMs);
  await pruneRateLimits();
}

/** With nothing new for this long (and room in the bank), generation runs again. */
export const STALE_DAYS = 2;
const HOUR = 3_600_000;
/** At most about one automatic batch a day, so a bad run can't eat the month's budget overnight. */
const NEW_BATCH_GAP = 20 * HOUR;
/** A failed batch is picked up again after this long, for up to STALE_DAYS. */
const RETRY_FAILED_AFTER = HOUR;

export interface SupplyNeed {
  why: "low" | "stale" | null;
  /** Questions one automatic batch should add now. */
  quantity: number;
}

/**
 * Does the bank need questions? Low stock gets a full refill. Otherwise, if
 * nothing new has arrived in STALE_DAYS, it's topped up to threshold + refill
 * days: the level a refill reaches. Players use 5 questions a day either way,
 * so this spreads the same spending out instead of adding to it. Pure.
 */
export function supplyNeed(o: { inventoryDays: number; waitingForReview: number; thresholdDays: number; refillDays: number; lastGeneratedAt: Date | null; now: Date }): SupplyNeed {
  const refill = o.refillDays * QUESTIONS_PER_DAY;
  if (o.inventoryDays < o.thresholdDays) {
    // Questions waiting for review are part of the refill: otherwise an unread queue would trigger another batch every day.
    return { why: "low", quantity: Math.max(0, Math.min(MAX_JOB_QUANTITY, refill - o.waitingForReview)) };
  }
  const stale = !o.lastGeneratedAt || o.now.getTime() - o.lastGeneratedAt.getTime() >= STALE_DAYS * 24 * HOUR;
  const room = (o.thresholdDays + o.refillDays - o.inventoryDays) * QUESTIONS_PER_DAY - o.waitingForReview;
  if (stale && room >= QUESTIONS_PER_DAY) return { why: "stale", quantity: Math.min(refill, room) };
  return { why: null, quantity: 0 };
}

async function lastGeneratedAt(): Promise<Date | null> {
  const db = await getDb();
  return (await db.one<{ at: Date | null }>("select max(created_at) as at from questions where provenance = 'ai'"))?.at ?? null;
}

async function currentNeed(): Promise<SupplyNeed> {
  const [s, inv, last] = await Promise.all([getSettings(), inventoryStatus(), lastGeneratedAt()]);
  return supplyNeed({
    inventoryDays: inv.inventoryDays,
    waitingForReview: s.autoApprove ? 0 : inv.reviewQueue,
    thresholdDays: s.inventoryThresholdDays,
    refillDays: s.refillDays,
    lastGeneratedAt: last,
    now: now(),
  });
}

type SupplyResult = { jobId: string; reason?: undefined; error?: undefined } | { jobId?: undefined; reason: "off" | "enough" | "active" | "no_key" | "monthly_limit" | "too_soon" | "error"; error?: string };

/**
 * Start (or restart) an automatic batch if the bank needs one. Safe to call
 * from every cron run: it does nothing while a batch is in progress, over a
 * monthly limit, or soon after the last batch.
 */
export async function ensureSupply(): Promise<SupplyResult> {
  const s = await getSettings();
  if (!s.autoGenerate) return { reason: "off" };
  const need = await currentNeed();
  if (need.quantity <= 0) return { reason: "enough" };
  if (!getAiProvider()) return { reason: "no_key" };
  const m = await monthlyUsage();
  if (m.proposals >= s.monthlyQuestionLimit || m.costUsd >= s.monthlyCostLimitUsd) return { reason: "monthly_limit" };

  const db = await getDb();
  const at = now();
  // The nightly run and the worker can overlap: whoever claims this goes ahead.
  const claimed = await db.one(
    "update app_settings set auto_generate_claimed_at = $1 where id and (auto_generate_claimed_at is null or auto_generate_claimed_at < $2) returning id",
    [at, new Date(at.getTime() - 2 * 60_000)],
  );
  if (!claimed) return { reason: "too_soon" };
  const active = await db.one("select 1 from generation_jobs where status in ('queued','running') or (status = 'paused' and pause_reason in ('credits','monthly')) limit 1");
  if (active) return { reason: "active" };

  const last = await db.one<{ id: string; status: string; pause_reason: string | null; created_at: Date; updated_at: Date }>(
    "select id, status, pause_reason, created_at, updated_at from generation_jobs where trigger = 'auto' order by created_at desc limit 1",
  );
  if (last) {
    const age = at.getTime() - last.created_at.getTime();
    // Failed, or stopped because the API key was missing: carry on where it left off, keeping what was already paid for.
    const broken = last.status === "failed" || (last.status === "paused" && last.pause_reason === null);
    if (broken && age < STALE_DAYS * 24 * HOUR) {
      if (at.getTime() - last.updated_at.getTime() < RETRY_FAILED_AFTER) return { reason: "too_soon" };
      await db.query("update generation_jobs set status = 'queued', error = null, finished_at = null, progress_note = 'Trying again after a problem', updated_at = now() where id = $1", [last.id]);
      return { jobId: last.id };
    }
    if (age < NEW_BATCH_GAP) return { reason: "too_soon" };
  }
  try {
    const jobId = await createJob({ quantity: need.quantity, categories: [...CATEGORIES], difficulty: { easy: 40, medium: 40, hard: 20 }, instructions: "" }, "system:auto-replenish", "auto");
    return { jobId };
  } catch (e) {
    return { reason: "error", error: e instanceof Error ? e.message : "error" };
  }
}

export interface AutopilotStatus {
  lastGeneratedAt: Date | null;
  /** When the 10-minute worker last ran (null = never). */
  workerSeenAt: Date | null;
  workerOk: boolean;
  need: SupplyNeed;
  activeJob: { id: string; status: string; pauseReason: string | null; good: number; target: number; note: string | null } | null;
}

/** For the admin pages. */
export async function autopilotStatus(): Promise<AutopilotStatus> {
  const db = await getDb();
  const [need, last, seen, jobs, s] = await Promise.all([
    currentNeed(),
    lastGeneratedAt(),
    db.one<{ at: Date | null }>("select worker_seen_at as at from app_settings where id"),
    listJobs(10),
    getSettings(),
  ]);
  const j = jobs.find((x) => ["queued", "running", "paused"].includes(x.status));
  const workerSeenAt = seen?.at ?? null;
  return {
    lastGeneratedAt: last,
    workerSeenAt,
    workerOk: workerSeenAt !== null && now().getTime() - workerSeenAt.getTime() < 45 * 60_000,
    need,
    activeJob: j ? { id: j.id, status: j.status, pauseReason: j.pause_reason, good: goodCount(j, s), target: j.target_count, note: j.progress_note } : null,
  };
}

/**
 * Lighter worker, meant to run every ~10 minutes: start a batch if one is
 * needed, continue generation jobs, put a finished batch on the schedule, and
 * send pending alert emails.
 */
export async function runJobWorker(budgetMs = 240_000): Promise<string[]> {
  const started = Date.now();
  const db = await getDb();
  await db.query("update app_settings set worker_seen_at = $1 where id", [now()]);
  try {
    await ensureSupply(); // problems are reported by the nightly run, not every 10 minutes
    return await advanceWaitingJobs(started, budgetMs);
  } finally {
    await flushAdminEmails();
  }
}

/** After an admin's own batch was advanced: once it finished or stopped, email about it now instead of at the next cron run. */
export async function emailIfStopped(job: { status: string } | null): Promise<void> {
  if (job && !["queued", "running"].includes(job.status)) await flushAdminEmails();
}

async function advanceWaitingJobs(started: number, budgetMs: number): Promise<string[]> {
  await resumeWaitingJobs();
  const advanced: string[] = [];
  let finished = false;
  for (const id of await runnableJobIds()) {
    const remaining = budgetMs - (Date.now() - started);
    if (remaining < 60_000) break;
    const job = await advanceJob(id, remaining - 45_000);
    if (job?.status === "completed") finished = true;
    advanced.push(id);
  }
  if (finished) {
    const s = await getSettings();
    if (s.autoSchedule) await fillSchedule(addDays(today(), 1), s.scheduleAheadDays, "system", "auto");
    if ((await inventoryStatus()).inventoryDays >= s.inventoryThresholdDays) await resolveNotifications("inventory_low");
  }
  return advanced;
}
