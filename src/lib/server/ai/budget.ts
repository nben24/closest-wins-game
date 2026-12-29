import "server-only";
import { getDb, type Sql } from "@/lib/db";
import { maxStepUsd, type PaidStep } from "@/lib/server/ai/pricing";
import { AiBillingError, AiBudgetStop, AiError, AiRateLimitError, type CallUsage, type RequestGate } from "@/lib/server/ai/provider";
import { now } from "@/lib/server/clock";
import { lockAiBudget } from "@/lib/server/locks";

/**
 * Spending control for AI calls. Before a request goes out, the most it may
 * cost is written to ai_usage as a held row, under a lock shared by all
 * batches; when the answer arrives the row is replaced by the real usage. The
 * monthly total counts held rows, so requests running side by side, in other
 * batches, or in a batch cancelled a moment ago can't spend the same money.
 * All amounts are estimates (see pricing.ts); the hard stop is the spend limit
 * in the Anthropic Console.
 */

function monthStart(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
}

/** This month's spending, including money held for requests in progress. */
export async function monthlyUsage(sql?: Sql): Promise<{ costUsd: number; proposals: number; calls: number }> {
  const db = sql ?? (await getDb());
  const since = monthStart(now());
  const cost = await db.one<{ c: number; n: number }>(
    "select coalesce(sum(estimated_cost_usd), 0)::float8 as c, count(*)::int as n from ai_usage where created_at >= $1",
    [since],
  );
  const props = await db.one<{ n: number }>("select count(*)::int as n from generation_candidates where created_at >= $1", [since]);
  return { costUsd: cost!.c, calls: cost!.n, proposals: props!.n };
}

/** maxApiCallsPerJob is sized for a 50-question batch; bigger batches get proportionally more. */
export function apiCallCapFor(targetCount: number, setting: number): number {
  return Math.max(setting, Math.ceil((setting * targetCount) / 50));
}

/** The column keeps 4 decimals; round up so tiny calls still count. */
const usd = (x: number) => Math.ceil(Number((x * 1e4).toFixed(4))) / 1e4;

interface PayingJob {
  id: string;
  target_count: number;
  lease_owner: string | null;
}

/** Throws unless this worker may send one more request. Call with the budget lock held. */
async function assertMaySpend(sql: Sql, job: PayingJob, extraUsd: number, issuedInStep: number, holdId: string | null): Promise<void> {
  const j = await sql.one<{ status: string; lease_owner: string | null; api_calls: number }>("select status, lease_owner, api_calls from generation_jobs where id = $1 for update", [job.id]);
  // Cancelled, or another worker took over: finish nothing more.
  if (j?.status !== "running" || j.lease_owner !== job.lease_owner) throw new AiBudgetStop("stopped", "This batch was stopped.");
  const s = (await sql.one<{ cost: number; calls: number }>("select monthly_cost_limit_usd::float8 as cost, max_api_calls_per_job as calls from app_settings where id"))!;
  const cap = apiCallCapFor(job.target_count, s.calls);
  // A new hold reserves its first call; once gated, every issued request is
  // durable, including continuations, refused attempts and abandoned steps.
  const open = (await sql.one<{ n: number }>("select coalesce(sum(greatest(issued_requests, 1)), 0)::int as n from ai_usage where job_id = $1 and held and id is distinct from $2::uuid", [job.id, holdId]))!.n;
  if (j.api_calls + open + issuedInStep >= cap) throw new AiBudgetStop("job_limit", `This job reached its limit of ${cap} API calls.`);
  if (extraUsd <= 0) return;
  const spent = (await monthlyUsage(sql)).costUsd;
  if (spent + extraUsd > s.cost + 1e-9) {
    throw new AiBudgetStop("monthly", `Monthly estimated AI cost limit reached ($${spent.toFixed(2)} of $${s.cost}; the next request could cost $${extraUsd.toFixed(2)}).`);
  }
}

/** Replace the held row by what the step really used. */
async function settle(holdId: string, job: PayingJob, candidateId: string | null, usage: CallUsage[], error: string | null, countFailure: boolean): Promise<void> {
  const db = await getDb();
  await db.tx(async (sql) => {
    // Transfer issued calls from the hold to the job atomically with respect
    // to gates; otherwise a gate could read the old counter and no hold.
    await lockAiBudget(sql);
    const hold = await sql.one<{ created_at: Date; issued_requests: number }>("delete from ai_usage where id = $1 returning created_at, issued_requests", [holdId]);
    if (!hold) return;
    for (const u of usage) {
      await sql.query(
        `insert into ai_usage (job_id, candidate_id, purpose, model, input_tokens, output_tokens, cache_read_tokens, web_searches, estimated_cost_usd, ok, error, created_at)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [
          job.id, candidateId, u.purpose, u.model, u.inputTokens, u.outputTokens, u.cacheReadTokens, u.webSearches, usd(u.costUsd),
          !error && !u.unconfirmed, u.unconfirmed ? "No answer received; counted at the most it may have cost." : error, hold?.created_at ?? now(),
        ],
      );
    }
    const sum = usage.reduce((a, u) => ({ i: a.i + u.inputTokens, o: a.o + u.outputTokens, w: a.w + u.webSearches, c: a.c + usd(u.costUsd) }), { i: 0, o: 0, w: 0, c: 0 });
    await sql.query(
      `update generation_jobs set api_calls = api_calls + $2, input_tokens = input_tokens + $3, output_tokens = output_tokens + $4,
         web_searches = web_searches + $5, estimated_cost_usd = estimated_cost_usd + $6, updated_at = now() where id = $1`,
      // Providers without a gate (test doubles) retain usage-based counting.
      // Gated attempts count even when the service refused or never answered.
      [job.id, Math.max(hold.issued_requests, usage.length, countFailure ? 1 : 0), sum.i, sum.o, sum.w, sum.c],
    );
  });
}

/**
 * Run one paid step: hold its maximum cost, run it, record what it used. The
 * step gets a gate to call before every request, which raises the hold when
 * needed and throws AiBudgetStop when there's no room for another one.
 */
export async function paidStep<T extends { usage: CallUsage[] }>(
  o: { job: PayingJob; candidateId: string | null; model: string; step: PaidStep; maxTokens: number },
  run: (gate: RequestGate) => Promise<T>,
): Promise<T> {
  const db = await getDb();
  let held = usd(maxStepUsd(o.model, o.step, o.maxTokens));
  const holdId = await db.tx(async (sql) => {
    await lockAiBudget(sql);
    await assertMaySpend(sql, o.job, held, 0, null);
    return (await sql.one<{ id: string }>(
      "insert into ai_usage (job_id, candidate_id, purpose, model, estimated_cost_usd, ok, error, held, created_at) values ($1, $2, $3, $4, $5, false, 'In progress', true, $6) returning id",
      [o.job.id, o.candidateId, o.step, o.model, held, now()],
    ))!.id;
  });
  const gate: RequestGate = async (totalUsd) => {
    const total = usd(totalUsd);
    await db.tx(async (sql) => {
      await lockAiBudget(sql);
      const hold = await sql.one<{ issued_requests: number }>("select issued_requests from ai_usage where id = $1 and held for update", [holdId]);
      if (!hold) throw new AiBudgetStop("stopped", "This batch was stopped.");
      await assertMaySpend(sql, o.job, total - held, hold.issued_requests, holdId);
      await sql.query("update ai_usage set estimated_cost_usd = greatest(estimated_cost_usd, $2), issued_requests = issued_requests + 1 where id = $1", [holdId, total]);
    });
    held = Math.max(held, total);
  };
  let result: T;
  try {
    result = await run(gate);
  } catch (e) {
    // Anything we don't recognize may have been billed.
    const known = e instanceof AiError;
    const usage = known ? e.usage : [{ purpose: o.step, model: o.model, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, webSearches: 0, costUsd: held, unconfirmed: true }];
    const refused = e instanceof AiBillingError || e instanceof AiRateLimitError || e instanceof AiBudgetStop;
    await settle(holdId, o.job, o.candidateId, usage, refused ? null : known ? e.message : "Unexpected error", !refused);
    throw e;
  }
  await settle(holdId, o.job, o.candidateId, result.usage, null, false);
  return result;
}
