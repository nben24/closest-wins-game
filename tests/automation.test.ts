import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db";
import { updateSettings } from "@/lib/server/admin/settings";
import { createJob, PARALLEL_CHECKS, setSourceCheckerForTests } from "@/lib/server/ai/pipeline";
import { AiBillingError, isBillingProblem, setAiProviderForTests, type AiProvider, type CallUsage } from "@/lib/server/ai/provider";
import type { Proposal, Research } from "@/lib/server/ai/schemas";
import { autopilotStatus, ensureSupply, runDailyMaintenance, runJobWorker, supplyNeed } from "@/lib/server/automation";
import { flushAdminEmails, setEmailSenderForTests } from "@/lib/server/email";
import { notifyAdmin } from "@/lib/server/notify";
import { fakeClock, freshDb, resetClock } from "./support/db";

const usage = (purpose: string): CallUsage => ({ purpose, model: "fake", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, webSearches: 0, costUsd: 0.001 });
let n = 0;
/** A made-up word unlike the others (letters spread by a hash of the seed). */
function word(seed: number): string {
  let h = Math.imul(seed + 1, 2654435761) >>> 0;
  let out = "";
  for (let i = 0; i < 9; i++) {
    out += String.fromCharCode(97 + (h % 26));
    h = Math.imul(h ^ (h >>> 13), 1540483477) >>> 0;
  }
  return out;
}
/** Always a new, unrelated question. */
function nextProposal(): Proposal {
  const [a, b, c] = [word(n * 3), word(n * 3 + 1), word(n * 3 + 2)];
  n++;
  return {
    prompt: `${a} ${b} ${c}?`, answer: 50 + n * 13, unit: "things", category: "everyday", difficulty: "medium", scoring_type: "ratio",
    question_type: "count", tolerance: 1.6, allow_decimal: false, allow_negative: false, explanation: "Wow.", subject: `${a} ${b}`,
    reference_period: null, why_estimable: "", suggested_source_url: null,
  };
}

class Fake implements AiProvider {
  name = "fake";
  model = "fake";
  /** null = has credits; otherwise the step that runs out. */
  broke: "propose" | "research" | null = null;
  calls = 0;
  useless = false;
  async propose(input: { count: number }) {
    this.calls++;
    if (this.broke === "propose") throw new AiBillingError();
    return { proposals: Array.from({ length: input.count }, () => ({ ...nextProposal(), ...(this.useless ? { category: "nonsense" } : {}) })), usage: [usage("propose")] };
  }
  async finalReview(p: Proposal) {
    return { review: { ok: true, problem: "", explanation: p.explanation }, usage: [usage("final_review")] };
  }
  async research(p: Proposal): Promise<{ research: Research; usage: CallUsage[] }> {
    this.calls++;
    if (this.broke === "research") throw new AiBillingError();
    return {
      research: {
        verdict: "supported", source_url: "https://example.org/x", source_title: "X", source_type: "primary", excerpt: `The total is ${p.answer} things.`,
        value_in_source: p.answer, unit_in_source: "things", reference_period: null, player_period: null, components: [], combine: "none", matches_wording: true,
        ambiguity_notes: "", is_ambiguous: false, family_friendly: true, suggested_difficulty: "medium", conflicting_sources: false, notes: "",
      },
      usage: [usage("research")],
    };
  }
}

let db: Db;
let clock: ReturnType<typeof fakeClock>;
let fake: Fake;
let emails: { subject: string; text: string }[];
beforeEach(async () => {
  clock = fakeClock("2026-12-28T06:00:00Z");
  db = await freshDb(false); // empty bank: nothing left
  fake = new Fake();
  emails = [];
  vi.stubEnv("ADMIN_ALERT_EMAIL", "owner@example.com");
  setAiProviderForTests(fake);
  setSourceCheckerForTests(async () => ({ status: "supported", detail: "ok", checkedAt: "" }));
  setEmailSenderForTests(async ({ subject, text }) => void emails.push({ subject, text }));
});
afterEach(async () => {
  setAiProviderForTests(null);
  setSourceCheckerForTests(null);
  setEmailSenderForTests(null);
  vi.unstubAllEnvs();
  resetClock();
  await db.close();
});

const job = () => db.one<{ id: string; status: string; pause_reason: string | null; target_count: number; accepted_count: number; api_calls: number }>("select * from generation_jobs order by created_at desc limit 1");
const jobCount = async () => (await db.one<{ n: number }>("select count(*)::int as n from generation_jobs"))!.n;
const params = { quantity: 2, categories: [], difficulty: { easy: 40, medium: 40, hard: 20 }, instructions: "" };

describe("billing errors", () => {
  it("recognizes every way the API reports them, and nothing else", () => {
    expect(isBillingProblem({ status: 402, type: "billing_error", message: "" })).toBe(true);
    expect(isBillingProblem({ status: 429, type: "rate_limit_error", errorCode: "enforced_spend_limit_reached", message: "" })).toBe(true);
    expect(isBillingProblem({ status: 400, type: "invalid_request_error", message: "Your credit balance is too low to access the API." })).toBe(true);
    expect(isBillingProblem({ status: 400, type: "invalid_request_error", message: "You have reached your specified API usage limits." })).toBe(true);
    expect(isBillingProblem({ status: 429, type: "rate_limit_error", message: "Rate limited." })).toBe(false);
    expect(isBillingProblem({ status: 400, type: "invalid_request_error", message: "max_tokens is too large." })).toBe(false);
  });
});

describe("hands-off refill", () => {
  it("generates a week when the bank is empty, schedules it, and clears the alert", async () => {
    await updateSettings({ autoGenerate: true, autoApprove: true, autoSchedule: true }, "admin");
    await runDailyMaintenance();
    const done = (await job())!;
    expect(done).toMatchObject({ status: "completed", target_count: 35 });
    expect(done.accepted_count).toBeGreaterThanOrEqual(35);
    expect(done.accepted_count).toBeLessThanOrEqual(36);
    const days = await db.one<{ n: number }>("select count(*)::int as n from daily_challenges");
    expect(days!.n).toBeGreaterThanOrEqual(4); // the batch went on the schedule the same night
    expect(await db.query("select 1 from admin_notifications where kind = 'inventory_low' and resolved_at is null")).toEqual([]);
    await runDailyMaintenance();
    expect(await jobCount()).toBe(1); // enough left: no second batch
  });

  it("with enough days left, only tops up after two days without new questions", async () => {
    await db.close();
    db = await freshDb(); // demo bank, about 9 days
    await updateSettings({ autoGenerate: true, autoApprove: true }, "admin");
    await db.query("update questions set provenance = 'ai', is_demo = false, source_url = 'https://example.org', source_title = 'x', source_excerpt = 'x', verified_at = now(), created_at = $1", [new Date(clock.now.getTime() - 40 * 3_600_000)]);
    await runJobWorker();
    expect(await jobCount()).toBe(0);
    clock.advance(9 * 3_600_000); // 49 hours since the last new question
    await runJobWorker();
    expect(await jobCount()).toBe(1);
    // Topped up to 4 + 7 days, not by a whole refill.
    expect((await job())!.target_count).toBeLessThan(35);
    expect((await job())!.target_count % 5).toBe(0);
  });

  it("works out how much is needed", () => {
    const at = new Date("2026-12-28T06:00:00Z");
    const need = (o: Partial<Parameters<typeof supplyNeed>[0]>) => supplyNeed({ inventoryDays: 8, waitingForReview: 0, thresholdDays: 4, refillDays: 7, lastGeneratedAt: at, now: at, ...o });
    const old = new Date(at.getTime() - 48 * 3_600_000);
    expect(need({ inventoryDays: 3 })).toEqual({ why: "low", quantity: 35 });
    expect(need({ inventoryDays: 3, waitingForReview: 40 }).quantity).toBe(0);
    expect(need({}).why).toBeNull();
    expect(need({ lastGeneratedAt: old })).toEqual({ why: "stale", quantity: 15 });
    expect(need({ lastGeneratedAt: null })).toEqual({ why: "stale", quantity: 15 });
    expect(need({ lastGeneratedAt: old, inventoryDays: 11 }).why).toBeNull(); // full: nothing to buy
    expect(need({ lastGeneratedAt: old, waitingForReview: 14 }).why).toBeNull();
  });

  it("the 10-minute worker starts a batch itself, but not one after another", async () => {
    await updateSettings({ autoGenerate: true, autoApprove: true }, "admin");
    fake.useless = true; // every idea gets rejected
    await runJobWorker();
    expect(await jobCount()).toBe(1);
    await db.query("update generation_jobs set created_at = $1, updated_at = $1", [clock.now]);
    clock.advance(10 * 60_000);
    await runJobWorker();
    clock.advance(12 * 3_600_000);
    await runJobWorker();
    expect(await jobCount()).toBe(1);
    clock.advance(9 * 3_600_000);
    await runJobWorker();
    expect(await jobCount()).toBe(2);
    expect((await autopilotStatus()).workerOk).toBe(true);
  });

  it("starts only one batch when two runs overlap", async () => {
    await updateSettings({ autoGenerate: true }, "admin");
    await Promise.all([ensureSupply(), ensureSupply(), ensureSupply()]);
    expect(await jobCount()).toBe(1);
  });

  it("picks a failed batch up again after an hour", async () => {
    await updateSettings({ autoGenerate: true, autoApprove: true }, "admin");
    const { jobId } = await ensureSupply();
    await db.query("update generation_jobs set status = 'failed', error = 'boom', created_at = $1, updated_at = $1", [clock.now]);
    clock.advance(30 * 60_000);
    expect(await ensureSupply()).toEqual({ reason: "too_soon" });
    clock.advance(31 * 60_000);
    expect(await ensureSupply()).toEqual({ jobId });
    expect((await job())!.status).toBe("queued");
  });

  it("starts nothing when switched off or over the monthly limit", async () => {
    await runJobWorker();
    await updateSettings({ autoGenerate: true, monthlyQuestionLimit: 0 }, "admin");
    await runJobWorker();
    expect(await jobCount()).toBe(0);
    expect(fake.calls).toBe(0);
  });

  it("without auto-approve, emails that a batch is ready and doesn't pile up more", async () => {
    await updateSettings({ autoGenerate: true }, "admin");
    await runDailyMaintenance();
    expect(await jobCount()).toBe(1);
    expect(emails.at(-1)!.text).toMatch(/3[56] new AI question\(s\) are ready for you to review/);
    clock.advance(86_400_000);
    await runDailyMaintenance();
    expect(await jobCount()).toBe(1);
  });
});

describe("running out of credits", () => {
  it("pauses without spoiling the question, emails once, and continues when credits return", async () => {
    fake.broke = "research";
    await createJob(params, "admin");
    await runJobWorker();
    expect(await job()).toMatchObject({ status: "paused", pause_reason: "credits", api_calls: 1 });
    expect(await db.query("select distinct status, attempts from generation_candidates")).toEqual([{ status: "proposed", attempts: 0 }]);
    expect(await db.query("select 1 from questions")).toEqual([]);
    expect(emails.length).toBe(1);
    expect(emails[0].subject).toMatch(/AI credits ran out/);

    const calls = fake.calls;
    clock.advance(10 * 60_000);
    await runJobWorker(); // too soon to try again
    expect(fake.calls).toBe(calls);

    clock.advance(60 * 60_000);
    await runJobWorker(); // tries once, still out
    expect(fake.calls).toBeGreaterThan(calls);
    expect(fake.calls).toBeLessThanOrEqual(calls + PARALLEL_CHECKS);
    expect(emails.length).toBe(1);

    fake.broke = null;
    clock.advance(61 * 60_000);
    await runJobWorker();
    expect((await job())!.status).toBe("completed");
    expect(await db.query("select 1 from admin_notifications where kind = 'ai_credits' and resolved_at is null")).toEqual([]);
  });

  it("continues by itself after a monthly limit is lifted, but not a job stopped by its own limit", async () => {
    await updateSettings({ monthlyCostLimitUsd: 0.0001 }, "admin");
    await db.query("insert into ai_usage (purpose, model, estimated_cost_usd, ok, created_at) values ('propose', 'fake', 1, true, '2026-12-05')");
    await db.query("insert into generation_jobs (params, target_count) values ($1, 2)", [JSON.stringify(params)]);
    await runJobWorker();
    expect(await job()).toMatchObject({ status: "paused", pause_reason: "monthly" });
    clock.set("2027-01-01T06:00:00Z"); // new month
    await updateSettings({ monthlyCostLimitUsd: 5 }, "admin");
    await runJobWorker();
    expect((await job())!.status).toBe("completed");

    await db.query("update generation_jobs set status = 'paused', pause_reason = 'job_limit'");
    await runJobWorker();
    expect((await job())!.status).toBe("paused");
  });
});

describe("alert emails", () => {
  it("combines alerts, sends each once, retries after a failure, and skips minor kinds", async () => {
    await notifyAdmin("job_failed", "error", "It broke.", "a");
    await notifyAdmin("inventory_low", "warning", "Running low.", "b");
    await notifyAdmin("player_report", "warning", "A player reported something.", "c");
    setEmailSenderForTests(async () => {
      throw new Error("down");
    });
    expect(await flushAdminEmails()).toBe(0);
    setEmailSenderForTests(async ({ subject, text }) => void emails.push({ subject, text }));
    clock.advance(10 * 60_000); // the worker's next run
    expect(await flushAdminEmails()).toBe(2);
    expect(await flushAdminEmails()).toBe(0);
    expect(emails.length).toBe(1);
    expect(emails[0].text).toMatch(/It broke[\s\S]*Running low/);
    expect(emails[0].text).not.toMatch(/player/);
  });
});
