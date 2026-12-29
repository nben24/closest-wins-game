import "server-only";
import crypto from "node:crypto";
import { getDb, type Sql } from "@/lib/db";
import { hasRelativeTime, runContentChecks, wordingChecks, type CheckResult, type QuestionDraft } from "@/lib/content-checks";
import { unitsConflict } from "@/lib/units";
import { mostSimilar, sameFact, NEAR_DUPLICATE_THRESHOLD, normalizePrompt, normalizeSubject } from "@/lib/similarity";
import { getSettings, type AppSettings } from "@/lib/server/admin/settings";
import { apiCallCapFor, monthlyUsage, paidStep } from "@/lib/server/ai/budget";
import { AiBillingError, AiBudgetStop, AiError, AiRateLimitError, getAiProvider, type AiProvider } from "@/lib/server/ai/provider";
import { ProposalSchema, type Proposal, type Research } from "@/lib/server/ai/schemas";
import { now } from "@/lib/server/clock";
import { maxCheckUsd } from "@/lib/server/ai/pricing";
import { ApiError } from "@/lib/server/errors";
import { lockAiBudget, lockQuestionBank } from "@/lib/server/locks";
import { audit, notifyAdmin, resolveNotifications } from "@/lib/server/notify";
import { checkSource, type SourceCheck } from "@/lib/server/source-check";
import { cleanPlayerPeriod } from "@/lib/format";
import { fairTolerance } from "@/lib/scoring";
import { crowdedTypes, familyMembers, perJobTypeCap, planTypes, typeOf, type QuestionType } from "@/lib/question-types";
import { feedbackText, type PlayedQuestion } from "@/lib/generation-feedback";
import { addDays } from "@/lib/time";
import { STORED_TYPE_SQL, today } from "@/lib/server/challenges";

/**
 * Durable, resumable generation jobs.
 *
 * A job is advanced in small, bounded steps (one proposal batch, or a few
 * candidate verifications side by side). Any caller — the admin page while open,
 * the request that created the job (via after()), or the cron endpoint — can
 * advance it. A lease row lock ensures only one worker runs a job at a time,
 * and a crashed worker's lease simply expires. Nothing loops unbounded:
 *   - proposals are capped at 2× the target,
 *   - API calls per job, retries per candidate, monthly questions and the
 *     monthly estimated cost are all checked before every call (budget.ts).
 *
 * Pipeline per candidate:
 *   1. propose (structured output, no tools)
 *   2. cheap local checks: schema, content rules, exact/near duplicates
 *   3. research with web search + fetch (model reports source, verbatim excerpt, value)
 *   4. independent verification: we fetch the cited page ourselves and require
 *      the excerpt to be on it and to contain the answer. A second model
 *      agreeing is never treated as sufficient.
 *   5. decide: accepted (→ review queue, or approved if auto-approve is on),
 *      held for review (unsupported / conflicting / inaccessible / ambiguous),
 *      or rejected (unsafe, invalid, duplicate) — always with reasons.
 *   6. with auto-approve on, a last look at the finished question and its
 *      reveal text before it goes live unread.
 */

export const MAX_BATCH = 8;
/** Fact-checks run side by side. They're the slow part and cost the same either way. */
export const PARALLEL_CHECKS = 4;
/** Typo guard only (someone typing 10000). The monthly limits are what really bound generation. */
export const MAX_JOB_QUANTITY = 1000;
const LEASE_SECONDS = 120;

export interface JobParams {
  quantity: number;
  categories: string[];
  difficulty: { easy: number; medium: number; hard: number };
  instructions: string;
}

export interface JobRow {
  id: string;
  status: "queued" | "running" | "paused" | "completed" | "failed" | "cancelled";
  trigger: "manual" | "auto";
  params: JobParams;
  target_count: number;
  proposed_count: number;
  accepted_count: number;
  held_count: number;
  rejected_count: number;
  api_calls: number;
  input_tokens: number;
  output_tokens: number;
  web_searches: number;
  estimated_cost_usd: number;
  progress_note: string | null;
  pause_reason: string | null;
  error: string | null;
  created_at: Date;
  finished_at: Date | null;
  lease_owner: string | null;
}

interface CandidateRow {
  id: string;
  job_id: string;
  status: "proposed" | "accepted" | "held" | "rejected" | "failed";
  attempts: number;
  proposal: Proposal;
  research: Research | null;
  reasons: string[];
  normalized_prompt: string;
}

export { apiCallCapFor, monthlyUsage };

// --- source checker injection (tests) ---------------------------------------
let sourceChecker: (url: string | null, excerpt: string | null, answer: number) => Promise<SourceCheck> = checkSource;
export function setSourceCheckerForTests(fn: typeof checkSource | null): void {
  sourceChecker = fn ?? checkSource;
}

// --- budgets ------------------------------------------------------------------

type PauseReason = "credits" | "monthly" | "job_limit";
interface BudgetProblem {
  reason: PauseReason;
  message: string;
}

async function budgetProblem(sql: Sql, job: JobRow, s: AppSettings, plannedProposals = 0): Promise<BudgetProblem | null> {
  const cap = apiCallCapFor(job.target_count, s.maxApiCallsPerJob);
  if (job.api_calls >= cap) return { reason: "job_limit", message: `This job reached its limit of ${cap} API calls.` };
  const m = await monthlyUsage(sql);
  if (m.costUsd >= s.monthlyCostLimitUsd) return { reason: "monthly", message: `Monthly estimated AI cost limit reached ($${m.costUsd.toFixed(2)} of $${s.monthlyCostLimitUsd}).` };
  if (m.proposals + plannedProposals > s.monthlyQuestionLimit) return { reason: "monthly", message: `Monthly question generation limit reached (${m.proposals} of ${s.monthlyQuestionLimit}).` };
  return null;
}

/** Most API calls one question can take (research can continue 3 times, then reformat, double-check, final check). */
const CALLS_PER_CHECK = 7;

/** How many checks fit in what's left. 0 means the money is used up; the job's own call limit is applied by budgetProblem. Pure. */
export function checksToStart(wanted: number, roomUsd: number, costPerCheckUsd: number, callsLeft: number): number {
  const affordable = Math.floor(roomUsd / Math.max(costPerCheckUsd, 1e-6) + 1e-9);
  return Math.max(0, Math.min(wanted, affordable, Math.max(1, Math.floor(callsLeft / CALLS_PER_CHECK))));
}

/**
 * How many checks may start side by side (0 = not even one fits this month).
 * This only avoids starting work that couldn't be finished; what guards the
 * limit is paidStep, which holds the money for each request.
 */
async function roomForChecks(job: JobRow, s: AppSettings, wanted: number, model: string): Promise<number> {
  const m = await monthlyUsage();
  return checksToStart(wanted, s.monthlyCostLimitUsd - m.costUsd, maxCheckUsd(model, s.maxOutputTokensPerCall), apiCallCapFor(job.target_count, s.maxApiCallsPerJob) - job.api_calls);
}

async function outOfBudget(s: AppSettings, model: string): Promise<BudgetProblem> {
  const m = await monthlyUsage();
  return { reason: "monthly", message: `Monthly estimated AI cost limit reached ($${m.costUsd.toFixed(2)} of $${s.monthlyCostLimitUsd}; the next question could cost up to $${maxCheckUsd(model, s.maxOutputTokensPerCall).toFixed(2)}).` };
}

// --- job creation ---------------------------------------------------------------

export async function createJob(params: JobParams, actor: string, trigger: "manual" | "auto" = "manual"): Promise<string> {
  if (!getAiProvider()) throw new ApiError(503, "ai_not_configured", "AI generation is unavailable: ANTHROPIC_API_KEY is not configured.");
  const s = await getSettings();
  const quantity = Math.max(1, Math.min(Math.floor(params.quantity), MAX_JOB_QUANTITY));
  const db = await getDb();
  const m = await monthlyUsage(db);
  if (m.proposals >= s.monthlyQuestionLimit) throw new ApiError(409, "monthly_limit", "This month's generation limit has been reached.");
  if (m.costUsd >= s.monthlyCostLimitUsd) throw new ApiError(409, "monthly_cost", "This month's estimated AI cost limit has been reached.");
  const running = await db.one<{ n: number }>("select count(*)::int as n from generation_jobs where status in ('queued','running')");
  if (running!.n >= 3) throw new ApiError(409, "too_many_jobs", "Three jobs are already queued or running. Wait for one to finish.");
  const clean: JobParams = {
    quantity,
    categories: params.categories.length ? params.categories : ["everyday", "food", "animals", "entertainment", "geography", "products", "sports", "science"],
    difficulty: params.difficulty,
    instructions: params.instructions.slice(0, 1000),
  };
  const r = await db.one<{ id: string }>(
    "insert into generation_jobs (params, target_count, trigger, requested_by) values ($1, $2, $3, $4) returning id",
    [JSON.stringify(clean), quantity, trigger, actor],
  );
  await audit(actor, "create_job", "generation_job", r!.id, { ...clean });
  return r!.id;
}

export async function cancelJob(jobId: string, actor: string): Promise<void> {
  const db = await getDb();
  await db.query(
    "update generation_jobs set status = 'cancelled', finished_at = now(), lease_until = null, updated_at = now() where id = $1 and status in ('queued','running','paused')",
    [jobId],
  );
  await audit(actor, "cancel_job", "generation_job", jobId);
}

export async function resumeJob(jobId: string, actor: string): Promise<void> {
  const db = await getDb();
  await db.query("update generation_jobs set status = 'queued', error = null, pause_reason = null, resume_after = null, progress_note = 'Resumed', updated_at = now() where id = $1 and status in ('paused','failed')", [jobId]);
  await audit(actor, "resume_job", "generation_job", jobId);
}

/**
 * Finish a batch and tell the admin it needs reading, as one step: a crash in
 * between would leave a finished batch nobody hears about. With auto-approve
 * on, the review queue is optional: not worth an alert.
 */
async function completeJob(jobId: string, note: string): Promise<void> {
  const { autoApprove } = await getSettings();
  const db = await getDb();
  await db.tx(async (sql) => {
    if (!(await setJob(jobId, { status: "completed", progress_note: note }, sql)) || autoApprove) return;
    const r = await sql.one<{ n: number }>("select count(*)::int as n from questions where generation_job_id = $1 and status = 'review'", [jobId]);
    if (r!.n > 0) await notifyAdmin("review_ready", "info", `${r!.n} new AI question(s) are ready for you to review.`, `review_ready:${jobId}`, sql);
  });
}

/** How long a job waits before checking whether AI credits are back. */
const CREDIT_RETRY_MS = 60 * 60 * 1000;

/** Pause (or, for an automatic job that hit its own call limit, finish) with a reason. */
async function pauseJob(job: JobRow, p: BudgetProblem): Promise<void> {
  const db = await getDb();
  if (p.reason === "job_limit" && job.trigger === "auto") {
    // Nobody is watching it to press Resume; the nightly check starts a new batch if one is still needed.
    await completeJob(job.id, p.message);
    return;
  }
  const note = p.reason === "job_limit" ? p.message : `${p.message} It continues by itself once that's sorted.`;
  await db.tx(async (sql) => {
    const paused = await sql.one(
      `update generation_jobs set status = 'paused', pause_reason = $2, resume_after = $3, progress_note = $4, error = null, updated_at = now()
        where id = $1 and status = 'running' returning id`,
      [job.id, p.reason, p.reason === "credits" ? new Date(now().getTime() + CREDIT_RETRY_MS) : null, note],
    );
    if (!paused) return; // cancelled meanwhile
    if (p.reason === "credits") {
      await notifyAdmin("ai_credits", "error", "AI credits ran out, so question generation is paused. Add credits (or raise the spend limit) in the Anthropic Console; it checks hourly and continues by itself.", "ai_credits", sql);
    } else {
      await notifyAdmin("budget", "warning", `${p.message} Question generation is paused.`, p.reason === "monthly" ? `budget-month:${today().slice(0, 7)}` : `budget:${job.id}`, sql);
    }
  });
}

/** Re-queue jobs whose reason for pausing may be over. Jobs an admin must decide on stay paused. */
export async function resumeWaitingJobs(): Promise<void> {
  const db = await getDb();
  await db.query(
    `update generation_jobs set status = 'queued', pause_reason = null, resume_after = null, updated_at = now()
      where status = 'paused' and pause_reason = 'credits' and resume_after <= $1`,
    [now()],
  );
  const s = await getSettings();
  const m = await monthlyUsage(db);
  const next = maxCheckUsd(getAiProvider()?.model ?? "", s.maxOutputTokensPerCall);
  if (m.costUsd + next <= s.monthlyCostLimitUsd && m.proposals < s.monthlyQuestionLimit) {
    await db.query(
      "update generation_jobs set status = 'queued', pause_reason = null, updated_at = now() where status = 'paused' and pause_reason = 'monthly'",
    );
  }
}

// --- advancing --------------------------------------------------------------------

async function acquireLease(jobId: string, owner: string): Promise<JobRow | null> {
  const db = await getDb();
  return db.one<JobRow>(
    `update generation_jobs set lease_owner = $2, lease_until = $3, status = 'running', started_at = coalesce(started_at, $4), updated_at = now()
      where id = $1 and status in ('queued','running') and (lease_until is null or lease_until < $4 or lease_owner = $2)
      returning *`,
    [jobId, owner, new Date(now().getTime() + LEASE_SECONDS * 1000), now()],
  );
}

async function releaseLease(jobId: string, owner: string): Promise<void> {
  const db = await getDb();
  await db.query("update generation_jobs set lease_owner = null, lease_until = null where id = $1 and lease_owner = $2", [jobId, owner]);
}

async function setJob(jobId: string, patch: { status?: JobRow["status"]; progress_note?: string; error?: string | null }, sql?: Sql): Promise<boolean> {
  const db = sql ?? (await getDb());
  const finished = patch.status && ["completed", "failed", "cancelled", "paused"].includes(patch.status);
  // Work that was still running when an admin cancelled the batch can't bring it back.
  const r = await db.one(
    `update generation_jobs set status = coalesce($2, status), progress_note = coalesce($3, progress_note), error = $4,
       finished_at = case when $5 then now() else finished_at end, updated_at = now() where id = $1 and status <> 'cancelled' returning id`,
    [jobId, patch.status ?? null, patch.progress_note ?? null, patch.error ?? null, Boolean(finished && patch.status !== "paused")],
  );
  return r !== null;
}

/**
 * Advance a job for at most `budgetMs`. Returns the job afterwards.
 * Safe to call concurrently: only the lease holder does work.
 */
export async function advanceJob(jobId: string, budgetMs = 40_000): Promise<JobRow | null> {
  const owner = crypto.randomUUID();
  const started = Date.now();
  const provider = getAiProvider();
  const db = await getDb();
  if (!provider) {
    await setJob(jobId, { status: "paused", error: "ANTHROPIC_API_KEY is not configured." });
    return db.one<JobRow>("select * from generation_jobs where id = $1", [jobId]);
  }
  let job = await acquireLease(jobId, owner);
  if (!job) return db.one<JobRow>("select * from generation_jobs where id = $1", [jobId]);
  // A step can outlast the lease; renewing it keeps a second worker from paying for the same checks.
  let leaseLost = false;
  const renewLease = async () => {
    const r = await db.one("update generation_jobs set lease_until = $2 where id = $1 and lease_owner = $3 returning id", [
      jobId,
      new Date(now().getTime() + LEASE_SECONDS * 1000),
      owner,
    ]);
    if (!r) leaseLost = true;
  };
  const heartbeat = setInterval(() => void renewLease().catch(() => {}), (LEASE_SECONDS * 1000) / 4);
  const run: RunState = { parallel: PARALLEL_CHECKS };
  try {
    // Each step can take ~30–90s with web research; only start one if there's room.
    while (!leaseLost && Date.now() - started < budgetMs) {
      const s = await getSettings();
      job = (await db.one<JobRow>("select * from generation_jobs where id = $1", [jobId]))!;
      if (job.status !== "running" || job.lease_owner !== owner) break;
      let done: boolean;
      try {
        done = await step(job, s, provider, run);
      } catch (e) {
        if (!(e instanceof AiBillingError)) throw e;
        await pauseJob(job, { reason: "credits", message: e.message });
        done = true;
      }
      await renewLease();
      if (done) break;
    }
  } catch (e) {
    await db.tx(async (sql) => {
      if (!(await setJob(jobId, { status: "failed", error: e instanceof Error ? e.message.slice(0, 500) : "Unknown error" }, sql))) return;
      await notifyAdmin("job_failed", "error", `Generation job failed: ${e instanceof Error ? e.message.slice(0, 200) : "unknown error"}`, `job_failed:${jobId}`, sql);
    });
  } finally {
    clearInterval(heartbeat);
    await releaseLease(jobId, owner);
  }
  return db.one<JobRow>("select * from generation_jobs where id = $1", [jobId]);
}

/** Questions that count towards the target. A hands-off refill needs approved ones, so those set aside for review don't count. */
export function goodCount(job: Pick<JobRow, "accepted_count" | "held_count" | "trigger">, s: Pick<AppSettings, "autoApprove">): number {
  return job.accepted_count + (job.trigger === "auto" && s.autoApprove ? 0 : job.held_count);
}

/** State of one advanceJob call. */
interface RunState {
  /** Checks to run side by side; drops to 1 for the rest of the run after a rate limit. */
  parallel: number;
}

/** The next candidates to check together: never two that look like the same question (one of them would be wasted). */
function pickTogether(pending: CandidateRow[], n: number): CandidateRow[] {
  const out: CandidateRow[] = [];
  for (const c of pending) {
    if (out.length >= n) break;
    const twin = out.some(
      (o) =>
        (normalizeSubject(o.proposal.subject) && normalizeSubject(o.proposal.subject) === normalizeSubject(c.proposal.subject)) ||
        (mostSimilar(c.proposal.prompt, [o], (x) => x.proposal.prompt, 1)[0]?.score ?? 0) >= NEAR_DUPLICATE_THRESHOLD,
    );
    if (!twin) out.push(c);
  }
  return out;
}

/** After a rate limit: go one at a time, or stop this run if we already were. */
async function slowDown(job: JobRow, run: RunState): Promise<boolean> {
  if (run.parallel > 1) {
    run.parallel = 1;
    return false;
  }
  await setJob(job.id, { progress_note: "The AI service is busy; continuing on the next run." });
  return true;
}

/** Some requests weren't sent. Returns true when the job should stop for now. */
async function stopForBudget(job: JobRow, stops: AiBudgetStop[], checks: number, run: RunState): Promise<boolean> {
  if (stops.some((e) => e.reason === "stopped")) return true;
  const stop = stops.find((e) => e.reason === "job_limit") ?? stops[0];
  // Checks side by side may only have been in each other's way: what the others held is free again.
  if (stop.reason === "monthly" && checks > 1) {
    run.parallel = 1;
    return false;
  }
  await pauseJob(job, { reason: stop.reason as PauseReason, message: stop.message });
  return true;
}

/** One bounded unit of work. Returns true when the job should stop for now. */
async function step(job: JobRow, s: AppSettings, provider: AiProvider, run: RunState): Promise<boolean> {
  const db = await getDb();
  const pending = await db.query<CandidateRow>(
    "select * from generation_candidates where job_id = $1 and status = 'proposed' order by created_at, batch_index limit 24",
    [job.id],
  );
  if (pending.length) {
    const problem = await budgetProblem(db, job, s);
    if (problem) {
      await pauseJob(job, problem);
      return true;
    }
    const n = await roomForChecks(job, s, run.parallel, provider.model);
    if (n === 0) {
      await pauseJob(job, await outOfBudget(s, provider.model));
      return true;
    }
    const batch = pickTogether(pending, n);
    await setJob(job.id, { progress_note: batch.length > 1 ? `Fact-checking ${batch.length} questions…` : `Checking: "${batch[0].proposal.prompt.slice(0, 80)}"` });
    // Let every check finish and save before acting on one that failed.
    const results = await Promise.allSettled(batch.map((c) => verifyCandidate(job, c, s, provider)));
    const errors = results.flatMap((r) => (r.status === "rejected" ? [r.reason] : []));
    const billing = errors.find((e) => e instanceof AiBillingError);
    if (billing) throw billing;
    const other = errors.find((e) => !(e instanceof AiRateLimitError));
    if (other) throw other;
    if (errors.length) return slowDown(job, run);
    const stops = results.flatMap((r) => (r.status === "fulfilled" && r.value ? [r.value] : []));
    return stops.length ? stopForBudget(job, stops, batch.length, run) : false;
  }

  const good = goodCount(job, s);
  const remaining = job.target_count - good;
  if (remaining <= 0 || job.proposed_count >= job.target_count * 2) {
    const note = remaining <= 0 ? "Finished." : `Stopped after ${job.proposed_count} proposals (limit: 2× target).`;
    await completeJob(job.id, note);
    return true;
  }
  // Use up the last few ideas of the month instead of stopping short of the limit.
  const ideasLeft = Math.max(1, s.monthlyQuestionLimit - (await monthlyUsage(db)).proposals);
  const batchSize = Math.min(MAX_BATCH, remaining + 1, job.target_count * 2 - job.proposed_count, ideasLeft);
  const problem = await budgetProblem(db, job, s, batchSize);
  if (problem) {
    await pauseJob(job, problem);
    return true;
  }
  if ((await roomForChecks(job, s, 1, provider.model)) === 0) {
    await pauseJob(job, await outOfBudget(s, provider.model));
    return true;
  }
  try {
    await proposeBatch(job, batchSize, s, provider);
  } catch (e) {
    if (e instanceof AiBudgetStop) return stopForBudget(job, [e], 1, run);
    if (!(e instanceof AiRateLimitError)) throw e;
    run.parallel = 1;
    return slowDown(job, run);
  }
  return false;
}

/** How many extra "bank" questions each recently played one counts as when planning types. */
const RECENT_TYPE_WEIGHT = 3;

interface PlayHistory {
  /** Published games from the last 60 days (not today), with how players scored. */
  played: PlayedQuestion[];
  /** Questions played in the last 21 days or already scheduled, newest first. */
  recent: { prompt: string; type: QuestionType }[];
}

/** What players have seen and how they did: feeds variety planning and the generator's feedback. */
async function playHistory(db: Sql): Promise<PlayHistory> {
  const day = today();
  const played = await db.query<{ date: string; prompt: string; difficulty: string; players: number; avg: number | null; up: number; down: number }>(
    `select dc.challenge_date::text as date, cq.prompt, cq.difficulty,
            count(r.*)::int as players, avg(r.score)::float8 as avg,
            (select count(*)::int from question_feedback f where f.challenge_id = dc.id and f.position = cq.position and f.reaction = 1) as up,
            (select count(*)::int from question_feedback f where f.challenge_id = dc.id and f.position = cq.position and f.reaction = -1) as down
       from daily_challenges dc
       join challenge_questions cq on cq.challenge_id = dc.id
       join attempts a on a.challenge_id = dc.id and a.status = 'completed'
       join rounds r on r.attempt_id = a.id and r.position = cq.position
      where dc.status = 'published' and not dc.is_demo and not cq.voided
        and dc.challenge_date >= $1::date and dc.challenge_date < $2::date
      group by dc.id, dc.challenge_date, cq.position, cq.prompt, cq.difficulty`,
    [addDays(day, -60), day],
  );
  const recent = await db.query<{ prompt: string; storedType: string | null; scoringType: string; unit: string; category: string }>(
    `select coalesce(cq.prompt, q.prompt) as prompt, q.scoring_type as "scoringType", q.unit, q.category, ${STORED_TYPE_SQL} as "storedType"
       from challenge_questions cq
       join daily_challenges dc on dc.id = cq.challenge_id
       join questions q on q.id = cq.question_id
      where not dc.is_demo and dc.challenge_date >= $1::date
      order by dc.challenge_date desc, cq.position`,
    [addDays(day, -21)],
  );
  return {
    played: played.map((r) => ({ date: r.date, prompt: r.prompt, difficulty: r.difficulty, players: r.players, avgPoints: Number(r.avg ?? 0), up: r.up, down: r.down })),
    recent: recent.map((r) => ({ prompt: r.prompt, type: typeOf(r) })),
  };
}

/**
 * Variety by default: count question types in the live bank (unused approved,
 * review and draft questions, plus anything played in the last 30 days) and in
 * this job so far, then plan one different, under-represented type per question.
 * Types played in the last three weeks count extra (with their family, so a
 * recent launch price also holds back "what did it cost in 1980").
 */
async function typePlanFor(db: Sql, job: JobRow, count: number, jobTypes: (string | null)[], recent: PlayHistory["recent"]) {
  const rows = await db.query<{ prompt: string; storedType: string | null; scoringType: string; unit: string; category: string }>(
    `select q.prompt, q.scoring_type as "scoringType", q.unit, q.category, ${STORED_TYPE_SQL} as "storedType"
       from questions q
      where q.status in ('approved', 'review', 'draft')
        and (not exists (select 1 from challenge_questions cq where cq.question_id = q.id)
             or exists (select 1 from challenge_questions cq join daily_challenges dc on dc.id = cq.challenge_id
                         where cq.question_id = q.id and dc.challenge_date >= current_date - 30))`,
  );
  const bank: Partial<Record<QuestionType, number>> = {};
  for (const r of rows) {
    const t = typeOf(r);
    bank[t] = (bank[t] ?? 0) + 1;
  }
  for (const r of recent) {
    if (r.type === "other") continue;
    for (const t of familyMembers(r.type)) bank[t] = (bank[t] ?? 0) + RECENT_TYPE_WEIGHT;
  }
  const inJob: Partial<Record<QuestionType, number>> = {};
  for (const t of jobTypes) {
    const k = typeOf({ storedType: t, prompt: "" });
    if (k !== "other") inJob[k] = (inJob[k] ?? 0) + 1;
  }
  return { plan: planTypes(count, bank, inJob, perJobTypeCap(job.target_count)), crowded: crowdedTypes(bank) };
}

/** Put a candidate back in line, with its retries intact. Research already paid for is kept. */
async function putBack(db: Sql, candidateId: string): Promise<void> {
  await db.query("update generation_candidates set attempts = greatest(attempts - 1, 0) where id = $1", [candidateId]);
}

type AccountError = AiBillingError | AiRateLimitError;
const isAccountError = (e: unknown): e is AccountError => e instanceof AiBillingError || e instanceof AiRateLimitError;

/** Nothing is wrong with the question: put it back and let step/advanceJob slow down or pause. */
async function stopForAccount(db: Sql, candidateId: string, e: AccountError): Promise<never> {
  await putBack(db, candidateId);
  throw e;
}

async function proposeBatch(job: JobRow, count: number, s: AppSettings, provider: AiProvider): Promise<void> {
  const db = await getDb();
  const subjects = await db.query<{ s: string }>(
    "select coalesce(nullif(subject_key, ''), left(prompt, 60)) as s from questions order by created_at desc limit 400",
  );
  // Rejected ideas are listed too, so later chunks don't propose them again.
  const jobSubjects = await db.query<{ s: string | null; t: string | null; rejected: boolean }>(
    "select left(proposal->>'subject', 60) as s, proposal->>'question_type' as t, status = 'rejected' as rejected from generation_candidates where job_id = $1",
    [job.id],
  );
  const history = await playHistory(db);
  const { plan, crowded } = await typePlanFor(db, job, count, jobSubjects.filter((r) => !r.rejected).map((r) => r.t), history.recent);
  await setJob(job.id, { progress_note: `Proposing ${count} question idea(s)…` });
  let result: Awaited<ReturnType<AiProvider["propose"]>>;
  try {
    const input = {
      count,
      categories: job.params.categories,
      difficulty: job.params.difficulty,
      instructions: job.params.instructions,
      avoidSubjects: [...subjects, ...jobSubjects].map((r) => r.s).filter((x): x is string => Boolean(x)),
      typePlan: plan,
      crowdedTypes: crowded,
      feedback: feedbackText(history.played, history.recent.map((r) => r.prompt)),
      maxTokens: s.maxOutputTokensPerCall,
    };
    result = await paidStep({ job, candidateId: null, model: provider.model, step: "propose", maxTokens: input.maxTokens }, (gate) => provider.propose(input, gate));
  } catch (e) {
    if (isAccountError(e) || e instanceof AiBudgetStop) throw e;
    const err = e instanceof AiError ? e : new AiError("Proposal failed.");
    if (!err.retryable) throw err;
    await setJob(job.id, { progress_note: `Proposal attempt failed (${err.message}); will retry.` });
    // bounded by the per-job API call limit
    return;
  }
  await resolveNotifications("ai_credits");
  if (result.proposals.length === 0) {
    await completeJob(job.id, "The model returned no new ideas for these settings.");
    return;
  }
  await db.tx(async (sql) => {
    // Another batch may have added ideas while this one was waiting for the AI.
    await lockAiBudget(sql);
    const room = Math.max(0, s.monthlyQuestionLimit - (await monthlyUsage(sql)).proposals);
    const ideas = result.proposals.slice(0, Math.min(count, room));
    let invalid = 0;
    for (const [i, raw] of ideas.entries()) {
      const parsed = ProposalSchema.safeParse(raw);
      if (!parsed.success) invalid++;
      await sql.query(
        `insert into generation_candidates (job_id, batch_index, status, proposal, reasons, normalized_prompt)
         values ($1, $2, $3, $4, $5, $6)`,
        [
          job.id,
          job.proposed_count + i,
          parsed.success ? "proposed" : "rejected",
          JSON.stringify(parsed.success ? parsed.data : raw),
          JSON.stringify(parsed.success ? [] : ["Proposal did not match the required structure."]),
          normalizePrompt(String((raw as { prompt?: unknown })?.prompt ?? "")),
        ],
      );
    }
    await sql.query(
      `update generation_jobs set proposed_count = proposed_count + $2, rejected_count = rejected_count + $3, updated_at = now() where id = $1`,
      [job.id, ideas.length, invalid],
    );
  });
}

/** The short time frame players see on the reveal (never research notes). */
function playerPeriodFor(p: Proposal, r?: Research | null): string | null {
  return cleanPlayerPeriod(r?.player_period) ?? cleanPlayerPeriod(p.reference_period);
}

function proposalToDraft(p: Proposal, r?: Research | null): QuestionDraft {
  return {
    prompt: p.prompt,
    answer: p.answer,
    unit: p.unit,
    category: p.category,
    difficulty: p.difficulty,
    scoringType: p.scoring_type,
    tolerance: p.tolerance,
    allowDecimal: p.allow_decimal,
    allowNegative: p.allow_negative,
    explanation: p.explanation,
    sourceUrl: r?.source_url ?? null,
    sourceTitle: r?.source_title ?? null,
    sourceExcerpt: r?.excerpt ?? null,
    referencePeriod: r?.reference_period ?? p.reference_period,
    questionType: p.question_type ?? null,
  };
}

const LOW_QUALITY_DOMAINS = /(^|\.)(quora\.com|reddit\.com|pinterest\.[a-z.]+|answers\.com|fandom\.com|medium\.com|tiktok\.com|facebook\.com|x\.com|twitter\.com|youtube\.com|blogspot\.com|wordpress\.com)$/i;

/**
 * The source's exact number, when it should replace the writer's (rounded)
 * answer: the fact-checker found clean support for this exact wording, read the
 * number straight off the page (not computed), and it's within 10% of the
 * writer's answer. Bigger gaps are real disagreements and stay held for review.
 * Years are never swapped (a different year is a different fact). Pure.
 */
export function sourceExactAnswer(p: Proposal, r: Research): number | null {
  const v = r.value_in_source;
  if (v === null || v === undefined || !Number.isFinite(v) || v === p.answer) return null;
  if (p.scoring_type === "year") return null;
  if (!cleanEvidence(p, r, v)) return null;
  const gap = Math.abs(v - p.answer) / Math.max(Math.abs(p.answer), Math.abs(v), 1e-9);
  return gap <= 0.1 ? v : null;
}

/** Clear support for this exact wording, with the number read straight off the page (not computed) in the right unit. */
function cleanEvidence(p: Proposal, r: Research, v: number): boolean {
  if (r.verdict !== "supported" || !r.matches_wording || r.is_ambiguous || r.conflicting_sources) return false;
  if (r.combine && r.combine !== "none") return false;
  if (unitsConflict(p.unit, r.unit_in_source)) return false;
  if (!p.allow_negative && v < 0) return false;
  return !(p.scoring_type === "percent" && (v < 0 || v > 100));
}

/**
 * The writer works from memory and is sometimes plainly wrong while the page is
 * clear. This is the page's number when it's far from the writer's but the
 * evidence is clean. Only a lead: correctFromSource wants a second opinion too. Pure.
 */
export function sourceCorrection(p: Proposal, r: Research): number | null {
  const v = r.value_in_source;
  if (v === null || v === undefined || !Number.isFinite(v) || valuesMatch(p.answer, v, p.scoring_type === "year")) return null;
  if (p.scoring_type === "year" && !Number.isInteger(v)) return null;
  // Worked-out answers can't be read off a page.
  const type = typeOf({ storedType: p.question_type, prompt: p.prompt ?? "", scoringType: p.scoring_type, unit: p.unit, category: p.category });
  if (type === "team_stats" || type === "years_between") return null;
  return cleanEvidence(p, r, v) ? v : null;
}

/** Calendar years must match exactly: the usual 0.5% would let 1975 pass for 1969. */
function valuesMatch(expected: number, found: number | null, isYear = false): boolean {
  if (found === null || !Number.isFinite(found)) return false;
  if (expected === found) return true;
  if (isYear) return false;
  const tol = Math.max(Math.abs(expected) * 0.005, Number.isInteger(expected) ? 0 : 0.05);
  return Math.abs(expected - found) <= tol;
}

/**
 * Re-do the fact-checker's arithmetic (pure). Totals over seasons must come with
 * a season-by-season breakdown that adds up, covers every season in the
 * question, and matches the proposed answer; "years between" questions must
 * come with both years. Returns problems (empty = the math checks out).
 */
export function arithmeticProblems(p: Proposal, r: Research): string[] {
  const out: string[] = [];
  const comps = (r.components ?? []).filter((c) => Number.isFinite(c.value));
  const prompt = String(p.prompt ?? "");
  const type = typeOf({ storedType: p.question_type, prompt, scoringType: p.scoring_type, unit: p.unit, category: p.category });
  const needs = type === "team_stats" ? "sum" : type === "years_between" ? "difference" : null;
  if (needs && (r.combine !== needs || comps.length < 2)) {
    out.push(needs === "sum" ? "no season-by-season breakdown was given, so the total couldn't be re-added" : "the two event years weren't given, so the gap couldn't be re-checked");
    return out;
  }
  let computed: number | null = null;
  if (r.combine === "sum" && comps.length) computed = Math.round(comps.reduce((a, c) => a + c.value, 0) * 1000) / 1000;
  if (r.combine === "difference" && comps.length >= 2) computed = Math.abs(comps[comps.length - 1].value - comps[0].value);
  if (computed === null) return out;
  if (r.value_in_source !== null && !valuesMatch(computed, r.value_in_source)) {
    out.push(`the fact-checker's own numbers work out to ${computed}, not the ${r.value_in_source} it reported`);
  }
  if (!valuesMatch(p.answer, computed, p.scoring_type === "year")) out.push(`re-adding the fact-checker's numbers gives ${computed}, but the question's answer is ${p.answer}`);
  if (type === "team_stats" && r.combine === "sum") {
    const years = [...prompt.matchAll(/\b(?:19|20)\d\d\b/g)].map((m) => Number(m[0]));
    if (years.length >= 2) {
      const expected = Math.max(...years) - Math.min(...years) + 1;
      if (comps.length !== expected) out.push(`the breakdown lists ${comps.length} seasons but the question covers ${expected}`);
    }
  }
  return out;
}

export type Decision = { status: "accepted" | "held" | "rejected"; reasons: string[]; checks: CheckResult[]; verification: "auto_passed" | "needs_review" | "failed" };

/** Pure decision logic (unit-tested). */
export function decide(p: Proposal, research: Research, source: SourceCheck, duplicates: { prompt: string; score: number }[]): Decision {
  const draft = proposalToDraft(p, research);
  const checks = runContentChecks(draft);
  const reasons: string[] = [];
  const hard: string[] = [];

  if (!research.family_friendly) hard.push("Not family friendly (research step).");
  for (const c of checks.filter((c) => c.level === "error")) {
    if (c.code === "family_suitability" || c.code === "celebrity_wealth" || c.code === "scoring") hard.push(c.message);
    else reasons.push(c.message);
  }
  const dup = duplicates.find((d) => d.score >= NEAR_DUPLICATE_THRESHOLD);
  if (dup) hard.push(`Duplicate of an existing question: "${dup.prompt}" (similarity ${dup.score.toFixed(2)}).`);
  if (hard.length) return { status: "rejected", reasons: hard, checks, verification: "failed" };

  if (research.verdict === "contradicted") reasons.push(`Source contradicts the proposed answer (source says ${research.value_in_source ?? "a different value"} ${research.unit_in_source ?? ""}).`);
  if (research.verdict === "not_found") reasons.push("No supporting source was found.");
  if (research.verdict === "unclear") reasons.push("Evidence was unclear.");
  if (research.conflicting_sources) reasons.push("Sources conflict.");
  if (research.is_ambiguous) reasons.push(`Possibly ambiguous: ${research.ambiguity_notes || "see notes"}`);
  if (!research.matches_wording) reasons.push("Evidence does not match the question's wording, unit or period exactly.");
  if (!valuesMatch(p.answer, research.value_in_source, p.scoring_type === "year")) reasons.push(`The fact-checker found ${research.value_in_source ?? "no number"}${research.unit_in_source ? ` ${research.unit_in_source}` : ""}, but the question's answer is ${p.answer}.`);
  if (unitsConflict(p.unit, research.unit_in_source)) reasons.push(`The source's number is in ${research.unit_in_source}, but the question asks for ${p.unit}.`);
  for (const a of arithmeticProblems(p, research)) reasons.push(`Math check: ${a}.`);
  if (research.source_url) {
    try {
      const host = new URL(research.source_url).hostname;
      if (LOW_QUALITY_DOMAINS.test(host)) reasons.push(`Source domain ${host} is not a reliable reference.`);
    } catch {
      reasons.push("Source URL is malformed.");
    }
  }
  if (source.status !== "supported") reasons.push(`Independent check: ${source.detail}`);
  if (checks.some((c) => c.level === "warning")) reasons.push(...checks.filter((c) => c.level === "warning").map((c) => `Warning: ${c.message}`));

  if (reasons.length) return { status: "held", reasons, checks, verification: "needs_review" };
  return { status: "accepted", reasons: [], checks, verification: "auto_passed" };
}

/**
 * Relaxed auto-approval, step 1 (pure): the research step itself must have found
 * a source that supports this exact answer, with no conflict or ambiguity.
 * Relaxed mode forgives a page we couldn't open; it never forgives a page we did
 * open that lacks the quote, or a quote that lacks the number (unless computed).
 * Returns blocking reasons (empty = eligible for the double-check).
 */
export function relaxedBlockers(p: Proposal, research: Research, source?: SourceCheck): string[] {
  const out: string[] = [];
  if (research.verdict !== "supported") out.push(`research verdict was "${research.verdict}"`);
  if (research.conflicting_sources) out.push("sources conflict");
  if (research.is_ambiguous) out.push("possibly ambiguous");
  if (research.matches_wording === false) out.push("the evidence doesn't match the question's wording, unit or period");
  if (!research.family_friendly) out.push("not family friendly");
  if (source?.status === "excerpt_not_found") out.push("the quote isn't on the source page");
  if (source?.status === "number_not_in_excerpt" && (research.combine ?? "none") === "none") out.push("the quote doesn't contain the answer");
  if (!valuesMatch(p.answer, research.value_in_source, p.scoring_type === "year")) out.push("the source's number doesn't match the answer");
  if (unitsConflict(p.unit, research.unit_in_source)) out.push(`the source's number is in ${research.unit_in_source}, not ${p.unit}`);
  if (!research.source_url || !research.source_title || !research.excerpt) out.push("no source link, title and quote were recorded");
  const draft = proposalToDraft(p, research);
  for (const w of wordingChecks(draft)) out.push(w.message);
  if (hasRelativeTime(draft.prompt)) out.push("the question uses a relative time that will go stale");
  for (const a of arithmeticProblems(p, research)) out.push(`math check: ${a}`);
  return out;
}

/**
 * Relaxed auto-approval, step 2 (pure): does an independent answer (from a model
 * that never saw the proposed answer) land within the question's tolerance?
 */
export function crossCheckAgrees(p: Proposal, independent: number | null): boolean {
  if (independent === null || !Number.isFinite(independent)) return false;
  // Verification is much stricter than player scoring: "close enough to score
  // points" is not "the same fact". 177 vs 223 wins must disagree.
  const a = p.answer;
  const diff = Math.abs(a - independent);
  if (p.scoring_type === "year") return diff <= 1;
  if (p.scoring_type === "percent") return diff <= 3;
  if (p.scoring_type === "absolute") return diff <= Math.max(1, Math.abs(a) * 0.1);
  const type = typeOf({ storedType: p.question_type, prompt: p.prompt ?? "", scoringType: p.scoring_type, unit: p.unit, category: p.category });
  const rel = type === "scale" || type === "everyday_math" ? 0.2 : 0.1;
  return diff <= Math.abs(a) * rel;
}

/** Blind double-check of `p.answer` (counts against the limits). Returns null when it agrees, else why not. */
async function doubleCheck(job: JobRow, c: CandidateRow, p: Proposal, s: AppSettings, provider: AiProvider): Promise<string | null> {
  if (!provider.crossCheck) return "Relaxed auto-approve skipped: the AI double-check isn't available.";
  try {
    const r = await paidStep({ job, candidateId: c.id, model: provider.model, step: "cross_check", maxTokens: s.maxOutputTokensPerCall }, (gate) => provider.crossCheck!(p, gate));
    if (crossCheckAgrees(p, r.answer)) return null;
    return `AI double-check disagreed: it answered ${r.answer ?? "\"don't know\""} (proposed answer ${p.answer}).`;
  } catch (e) {
    if (isAccountError(e)) return stopForAccount(await getDb(), c.id, e);
    if (e instanceof AiBudgetStop) {
      if (e.reason === "job_limit") return `Relaxed auto-approve skipped: ${e.message}`;
      throw e; // waits, with its research kept
    }
    const err = e instanceof AiError ? e : new AiError("Double-check failed.");
    return `AI double-check could not run: ${err.message}`;
  }
}

/**
 * When the writer's number is wrong but the page is clear, use the page's
 * number instead of throwing the question away: only if we find it on the page
 * ourselves and a double-check that sees neither number lands on it too.
 */
async function correctFromSource(job: JobRow, c: CandidateRow, research: Research, s: AppSettings, provider: AiProvider): Promise<Proposal | null> {
  const v = sourceCorrection(c.proposal, research);
  if (v === null) return null;
  const p: Proposal = { ...c.proposal, answer: v, allow_decimal: c.proposal.allow_decimal || !Number.isInteger(v) };
  const source = await sourceChecker(research.source_url, research.excerpt, v);
  if (source.status !== "supported" || decide(p, research, source, []).status !== "accepted") return null;
  return (await doubleCheck(job, c, p, s, provider)) === null ? p : null;
}

/** The last look before a question goes live unread. Returns the reveal text to use, or why it needs a human. */
async function finalCheck(job: JobRow, c: CandidateRow, p: Proposal, research: Research, s: AppSettings, provider: AiProvider): Promise<{ explanation: string } | { problem: string }> {
  try {
    const { review } = await paidStep({ job, candidateId: c.id, model: provider.model, step: "final_review", maxTokens: s.maxOutputTokensPerCall }, (gate) => provider.finalReview(p, research, gate));
    if (!review.ok) return { problem: `Final check: ${review.problem.trim().slice(0, 300) || "it wasn't sure about this one."}` };
    const explanation = review.explanation.trim();
    const bad = runContentChecks({ ...proposalToDraft(p, research), explanation }).some((x) => ["family_suitability", "explanation_missing", "explanation_long"].includes(x.code));
    return bad ? { problem: "Final check: it didn't return usable reveal text." } : { explanation };
  } catch (e) {
    if (isAccountError(e)) return stopForAccount(await getDb(), c.id, e);
    if (e instanceof AiBudgetStop) {
      if (e.reason === "job_limit") return { problem: `Final check skipped: ${e.message}` };
      throw e;
    }
    const err = e instanceof AiError ? e : new AiError("Final check failed.");
    return { problem: `Final check could not run: ${err.message}` };
  }
}

/**
 * Existing questions this proposal may repeat, best match first. Rejected
 * questions count: an idea the admin turned down shouldn't come back by itself
 * (they can still reopen it or write it by hand). A question made from this
 * same candidate doesn't, so re-verifying works.
 */
async function duplicateHits(sql: Sql, jobId: string, candidateId: string, p: Proposal): Promise<{ prompt: string; score: number }[]> {
  const existing = await sql.query<{ prompt: string; answer: number; subject_key: string; normalized_prompt: string }>(
    "select prompt, answer, subject_key, normalized_prompt from questions where candidate_id is distinct from $1::uuid",
    [candidateId],
  );
  const siblings = await sql.query<{ prompt: string }>(
    "select proposal->>'prompt' as prompt from generation_candidates where job_id = $1 and id <> $2 and status in ('accepted','held')",
    [jobId, candidateId],
  );
  const norm = normalizePrompt(p.prompt);
  const subj = normalizeSubject(p.subject);
  const exact = existing.find(
    (e) =>
      e.normalized_prompt === norm ||
      (subj && e.subject_key === subj) ||
      sameFact({ prompt: p.prompt, subject: p.subject, answer: p.answer }, { prompt: e.prompt, subject: e.subject_key, answer: e.answer }),
  );
  return [
    ...(exact ? [{ prompt: exact.prompt, score: 1 }] : []),
    ...mostSimilar(p.prompt, [...existing, ...siblings], (e) => e.prompt, 3).map((h) => ({ prompt: h.item.prompt, score: h.score })),
  ];
}

/** Check one question. Returns why it has to wait when a request couldn't be sent. */
async function verifyCandidate(job: JobRow, c: CandidateRow, s: AppSettings, provider: AiProvider): Promise<AiBudgetStop | null> {
  try {
    await runChecks(job, c, s, provider);
    return null;
  } catch (e) {
    if (!(e instanceof AiBudgetStop)) throw e;
    // Research that was cut off partway has to be paid for again, so that does use up a try.
    if (!e.usage.length) await putBack(await getDb(), c.id);
    return e;
  }
}

async function runChecks(job: JobRow, c: CandidateRow, s: AppSettings, provider: AiProvider): Promise<void> {
  const db = await getDb();
  let p = c.proposal;
  await db.query("update generation_candidates set attempts = attempts + 1, updated_at = now() where id = $1", [c.id]);

  // Cheap checks first — don't pay for research on something we'd reject anyway.
  const dupHits = await duplicateHits(db, job.id, c.id, p);
  const pre = runContentChecks({ ...proposalToDraft(p), sourceUrl: "https://placeholder.invalid", sourceTitle: "x", sourceExcerpt: "x" });
  const preHard = pre.filter(
    (x) =>
      (x.level === "error" && ["family_suitability", "celebrity_wealth", "scoring", "prompt_long", "category", "difficulty"].includes(x.code)) ||
      x.code === "answer_in_prompt",
  );
  const preDup = dupHits.find((d) => d.score >= NEAR_DUPLICATE_THRESHOLD);
  if (preHard.length || preDup) {
    const reasons = [...preHard.map((x) => x.message), ...(preDup ? [`Duplicate of an existing question: "${preDup.prompt}".`] : [])];
    await finishCandidate(job, c, "rejected", reasons, pre, null, null, "failed", s);
    return;
  }
  // Runs that died mid-check (a crash, a server timeout) also use up tries, so nothing is paid for forever.
  if (c.attempts > s.maxRetriesPerCandidate + 1) {
    await finishCandidate(job, c, "held", ["Checking this question kept getting interrupted."], pre, null, null, "needs_review", s);
    return;
  }

  let research: Research;
  if (c.research) {
    research = c.research; // paid for in an earlier run that stopped before finishing
  } else {
    try {
      const r = await paidStep({ job, candidateId: c.id, model: provider.model, step: "research", maxTokens: s.maxOutputTokensPerCall }, (gate) => provider.research(p, s.maxOutputTokensPerCall, gate));
      await resolveNotifications("ai_credits");
      research = r.research;
    } catch (e) {
      if (isAccountError(e)) return stopForAccount(db, c.id, e);
      if (e instanceof AiBudgetStop) throw e;
      const err = e instanceof AiError ? e : new AiError("Research failed.");
      if (!err.retryable || c.attempts + 1 > s.maxRetriesPerCandidate) {
        await finishCandidate(job, c, "held", [`Research could not be completed: ${err.message}`], pre, null, null, "needs_review", s);
      }
      return; // otherwise stays 'proposed' and is retried on a later step
    }
    await db.query("update generation_candidates set research = $2 where id = $1", [c.id, JSON.stringify(research)]);
  }

  const originalAnswer = p.answer;
  const notes: string[] = [];
  // The writer works from memory and rounds (3,000 lb); the fact-checker reads
  // the page (2,955 lb). When they're close and the evidence is clean, use the
  // source's exact figure so a player who looks it up gets full points.
  const sourceAnswer = sourceExactAnswer(p, research);
  if (sourceAnswer !== null) {
    p = { ...p, answer: sourceAnswer, allow_decimal: p.allow_decimal || !Number.isInteger(sourceAnswer) };
    notes.push(`Answer set to the source's exact figure (${sourceAnswer}); the writer had proposed ${originalAnswer}.`);
  } else if (s.autoApprove) {
    const corrected = await correctFromSource(job, c, research, s, provider);
    if (corrected) {
      p = corrected;
      notes.push(`Answer corrected to the source's figure (${p.answer}), which a separate AI double-check agreed with; the writer had proposed ${originalAnswer}.`);
    }
  }
  if (p !== c.proposal) c = { ...c, proposal: p };

  const source = research.source_url && research.excerpt
    ? await sourceChecker(research.source_url, research.excerpt, p.answer)
    : ({ status: "invalid_url", detail: "The research step returned no source URL or excerpt.", checkedAt: now().toISOString() } as SourceCheck);
  const d = decide(p, research, source, dupHits);
  d.reasons.unshift(...notes);

  let relaxed = false;
  if (d.status === "held" && s.autoApprove && s.approvalMode === "relaxed") {
    const blockers = relaxedBlockers(p, research, source);
    const why = blockers.length ? `Relaxed auto-approve skipped: ${blockers.join("; ")}.` : await doubleCheck(job, c, p, s, provider);
    if (why === null) {
      relaxed = true;
      d.reasons = ["Approved in relaxed mode: research found a supporting source and an independent AI double-check agreed.", ...d.reasons.map((r) => `(Relaxed past: ${r})`)];
    } else d.reasons.push(why);
  }
  if (s.autoApprove && (relaxed || d.status === "accepted")) {
    const last = await finalCheck(job, c, p, research, s, provider);
    if ("problem" in last) {
      await finishCandidate(job, c, "held", [last.problem, ...d.reasons], d.checks, research, source, "needs_review", s);
      return;
    }
    if (last.explanation !== p.explanation.trim()) {
      c = { ...c, proposal: { ...p, explanation: last.explanation } };
      d.reasons.push("The final check rewrote the reveal text to match the source.");
    }
    await finishCandidate(job, c, "accepted", d.reasons, d.checks, research, source, "auto_passed", s, relaxed);
    return;
  }
  await finishCandidate(job, c, d.status, d.reasons, d.checks, research, source, d.verification, s);
}

async function finishCandidate(
  job: JobRow,
  c: CandidateRow,
  status: "accepted" | "held" | "rejected",
  reasons: string[],
  checks: CheckResult[],
  research: Research | null,
  source: SourceCheck | null,
  verification: "auto_passed" | "needs_review" | "failed",
  s: AppSettings,
  /** Relaxed mode already approved this candidate. */
  forceApprove = false,
): Promise<void> {
  const db = await getDb();
  await db.tx(async (sql) => {
    // Hold the job row until the candidate, question and counters are saved.
    // Cancellation and lease takeover update this same row, so neither can
    // slip between this ownership check and an automatic approval.
    const owned = await sql.one(
      "select id from generation_jobs where id = $1 and status = 'running' and lease_owner = $2 and lease_until > $3 for update",
      [job.id, job.lease_owner, now()],
    );
    if (!owned) return;
    let questionId: string | null = null;
    if (status !== "rejected") {
      // Research takes a while: another job may have saved the same fact since the first check.
      await lockQuestionBank(sql);
      const dup = (await duplicateHits(sql, job.id, c.id, c.proposal)).find((d) => d.score >= NEAR_DUPLICATE_THRESHOLD);
      if (dup) {
        status = "rejected";
        reasons = [`Duplicate of an existing question: "${dup.prompt}".`, ...reasons];
      }
    }
    if (status !== "rejected") {
      const p = c.proposal;
      const draft = proposalToDraft(p, research);
      const autoApprove =
        forceApprove || (status === "accepted" && s.autoApprove && source?.status === "supported" && !checks.some((x) => x.level !== "info"));
      // Fairer tolerance floors (never tighter than the proposal).
      draft.tolerance = fairTolerance(draft.scoringType, draft.tolerance, draft.answer, draft.difficulty);
      const notes = [
        ...reasons.map((m) => ({ level: status === "held" ? "warning" : "info", message: m })),
        ...(source ? [{ level: source.status === "supported" ? "info" : "warning", message: `Source check: ${source.detail}` }] : []),
        ...(research ? [{ level: "info", message: `Research verdict: ${research.verdict}; source type: ${research.source_type}. ${research.notes}`.slice(0, 600) }] : []),
        ...(research?.reference_period ? [{ level: "info", message: `Research time frame: ${research.reference_period}`.slice(0, 600) }] : []),
        ...(research?.combine && research.combine !== "none" && research.components?.length
          ? [{ level: "info", message: `Math check (${research.combine}): ${research.components.map((x) => `${x.label}: ${x.value}`).join(", ")}`.slice(0, 1200) }]
          : []),
        ...(research && research.suggested_difficulty !== p.difficulty
          ? [{ level: "info", message: `Research step suggests difficulty "${research.suggested_difficulty}" (proposed "${p.difficulty}").` }]
          : []),
      ];
      const inserted = await sql.query<{ id: string }>(
        `insert into questions (prompt, answer, unit, category, difficulty, scoring_type, tolerance, allow_decimal, allow_negative,
            explanation, source_url, source_title, source_excerpt, reference_period, subject_key, normalized_prompt, status,
            verification_status, verification_notes, verified_at, provenance, generation_job_id, candidate_id, created_by,
            approved_at, approved_by)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,'ai',$21,$22,'ai-pipeline',$23,$24)
         on conflict do nothing returning id`,
        [
          draft.prompt.trim(), draft.answer, draft.unit, draft.category, draft.difficulty,
          draft.scoringType, draft.tolerance, draft.allowDecimal, draft.allowNegative, draft.explanation.slice(0, 600),
          draft.sourceUrl, draft.sourceTitle, draft.sourceExcerpt?.slice(0, 2000) ?? null, playerPeriodFor(p, research),
          normalizeSubject(p.subject || p.prompt), normalizePrompt(p.prompt), autoApprove ? "approved" : "review",
          verification, JSON.stringify(notes), source?.status === "supported" || forceApprove ? now() : null, job.id, c.id,
          autoApprove ? now() : null, autoApprove ? "auto-approve" : null,
        ],
      );
      questionId = inserted[0]?.id ?? null;
      if (!questionId) {
        status = "rejected";
        reasons = [...reasons, "Duplicate wording of a live question."];
      } else if (autoApprove) {
        await sql.query(
          "insert into audit_log (actor, action, entity_type, entity_id, details) values ('system', 'auto_approve', 'question', $1, $2)",
          [questionId, JSON.stringify({ jobId: job.id })],
        );
      }
    }
    await sql.query(
      `update generation_candidates set status = $2, reasons = $3, checks = $4, research = $5, question_id = $6, updated_at = now() where id = $1`,
      [c.id, status, JSON.stringify(reasons), JSON.stringify({ content: checks, source }), research ? JSON.stringify(research) : null, questionId],
    );
    const col = status === "accepted" ? "accepted_count" : status === "held" ? "held_count" : "rejected_count";
    await sql.query(`update generation_jobs set ${col} = ${col} + 1, updated_at = now() where id = $1`, [job.id]);
  });
}

/** Admin: re-run verification on a held/rejected/failed candidate (counts against limits). */
export async function reverifyCandidate(candidateId: string, actor: string): Promise<string> {
  const db = await getDb();
  const c = await db.one<CandidateRow & { question_id: string | null }>("select * from generation_candidates where id = $1", [candidateId]);
  if (!c) throw new ApiError(404, "not_found", "Candidate not found.");
  if (c.question_id) {
    const q = await db.one<{ status: string }>("select status from questions where id = $1", [c.question_id]);
    if (q?.status === "approved") throw new ApiError(400, "approved", "Already approved.");
    await db.query("update generation_candidates set question_id = null where id = $1", [candidateId]);
    await db.query("delete from questions where id = $1 and status in ('review','draft') and not exists (select 1 from challenge_questions where question_id = $1)", [c.question_id]);
  }
  const col = c.status === "accepted" ? "accepted_count" : c.status === "held" ? "held_count" : "rejected_count";
  await db.query(`update generation_jobs set ${col} = greatest(${col} - 1, 0), status = 'queued', finished_at = null, updated_at = now() where id = $1`, [c.job_id]);
  await db.query("update generation_candidates set status = 'proposed', attempts = 0, research = null, reasons = '[]', updated_at = now() where id = $1", [candidateId]);
  await audit(actor, "reverify_candidate", "generation_candidate", candidateId);
  return c.job_id;
}

/** Admin: generate a replacement idea for a candidate (new 1-question job). */
export async function regenerateCandidate(candidateId: string, actor: string): Promise<string> {
  const db = await getDb();
  const c = await db.one<CandidateRow>("select * from generation_candidates where id = $1", [candidateId]);
  if (!c) throw new ApiError(404, "not_found", "Candidate not found.");
  const p = c.proposal;
  const diff = { easy: p.difficulty === "easy" ? 100 : 0, medium: p.difficulty === "medium" ? 100 : 0, hard: p.difficulty === "hard" ? 100 : 0 };
  return createJob(
    {
      quantity: 1,
      categories: [p.category],
      difficulty: diff,
      instructions: `Replace this idea with a different, better-sourced question on a different subject: "${p.prompt}". Problems with it: ${(c.reasons ?? []).join("; ").slice(0, 400)}`,
    },
    actor,
  );
}

/** Admin: turn a rejected candidate into an editable draft question. */
export async function draftFromCandidate(candidateId: string, actor: string): Promise<string> {
  const db = await getDb();
  const c = await db.one<CandidateRow & { question_id: string | null }>("select * from generation_candidates where id = $1", [candidateId]);
  if (!c) throw new ApiError(404, "not_found", "Candidate not found.");
  if (c.question_id) return c.question_id;
  const p = c.proposal;
  const r = await db.one<{ id: string }>(
    `insert into questions (prompt, answer, unit, category, difficulty, scoring_type, tolerance, allow_decimal, allow_negative, explanation,
       source_url, source_title, source_excerpt, reference_period, subject_key, normalized_prompt, status, verification_status,
       verification_notes, provenance, generation_job_id, candidate_id, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'draft','unverified',$17,'ai',$18,$19,$20)
     on conflict do nothing returning id`,
    [
      String(p.prompt ?? "").slice(0, 300), Number(p.answer) || 0, String(p.unit ?? ""), p.category, p.difficulty, p.scoring_type, Number(p.tolerance) || 1.5,
      Boolean(p.allow_decimal), Boolean(p.allow_negative), String(p.explanation ?? "").slice(0, 600),
      c.research?.source_url ?? null, c.research?.source_title ?? null, c.research?.excerpt ?? null, playerPeriodFor(p, c.research),
      normalizeSubject(String(p.subject ?? p.prompt ?? "")), normalizePrompt(String(p.prompt ?? "")),
      JSON.stringify((c.reasons ?? []).map((m) => ({ level: "warning", message: m }))), c.job_id, c.id, actor,
    ],
  );
  if (!r) throw new ApiError(409, "duplicate", "A live question with this wording already exists.");
  await db.query("update generation_candidates set question_id = $2 where id = $1", [candidateId, r.id]);
  await audit(actor, "draft_from_candidate", "question", r.id, { candidateId });
  return r.id;
}

export async function listJobs(limit = 30): Promise<JobRow[]> {
  const db = await getDb();
  return db.query<JobRow>("select * from generation_jobs order by created_at desc limit $1", [limit]);
}

export async function getJob(id: string): Promise<{ job: JobRow; candidates: (CandidateRow & { question_id: string | null; checks: unknown })[] } | null> {
  const db = await getDb();
  const job = await db.one<JobRow>("select * from generation_jobs where id = $1", [id]);
  if (!job) return null;
  const candidates = await db.query<CandidateRow & { question_id: string | null; checks: unknown }>(
    "select * from generation_candidates where job_id = $1 order by batch_index",
    [id],
  );
  return { job, candidates };
}

/** Jobs that need work (for the cron worker). */
export async function runnableJobIds(): Promise<string[]> {
  const db = await getDb();
  return (await db.query<{ id: string }>(
    "select id from generation_jobs where status in ('queued','running') and (lease_until is null or lease_until < now()) order by created_at limit 3",
  )).map((r) => r.id);
}
