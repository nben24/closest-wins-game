import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { migrationFiles, type Db } from "@/lib/db";
import { updateSettings } from "@/lib/server/admin/settings";
import { monthlyUsage, paidStep } from "@/lib/server/ai/budget";
import { advanceJob, cancelJob, createJob, setSourceCheckerForTests } from "@/lib/server/ai/pipeline";
import { estimateCostUsd, maxCheckUsd, maxStepUsd } from "@/lib/server/ai/pricing";
import { AiBudgetStop, AiError, ClaudeProvider, setAiProviderForTests, setRetryWaitForTests, type AiProvider, type CallUsage } from "@/lib/server/ai/provider";
import type { Proposal, Research } from "@/lib/server/ai/schemas";
import { fakeClock, freshDb, resetClock } from "./support/db";

/** The monthly limit is an estimate, but within that estimate nothing may run past it. */

const HAIKU = "claude-haiku-5-5";
const OUTPUT = 16_000; // the default maxOutputTokensPerCall
const TOPICS = ["violin strings", "submarine crew", "pancake stack", "zebra stripes", "lighthouse stairs", "crossword clues", "marathon cups", "tulip petals"];
const PLACES = ["harbor", "museum", "school", "ranch", "castle", "library", "stadium", "garden"];
const proposal = (i: number): Proposal => ({
  prompt: `How many ${TOPICS[i]} were counted at the ${PLACES[i]}?`, answer: 40 + i * 17, unit: "things", category: "everyday", difficulty: "medium", scoring_type: "ratio", question_type: "count",
  tolerance: 1.6, allow_decimal: false, allow_negative: false, explanation: "Wow.", subject: TOPICS[i], reference_period: null, why_estimable: "", suggested_source_url: null,
});
const research = (p: Proposal): Research => ({
  verdict: "supported", source_url: "https://example.org/x", source_title: "X", source_type: "primary", excerpt: `The total is ${p.answer} things.`, value_in_source: p.answer, unit_in_source: "things",
  reference_period: null, player_period: null, components: [], combine: "none", matches_wording: true, ambiguity_notes: "", is_ambiguous: false, family_friendly: true,
  suggested_difficulty: "medium", conflicting_sources: false, notes: "",
});
const used = (purpose: string, costUsd: number): CallUsage => ({ purpose, model: HAIKU, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, webSearches: 0, costUsd });

let db: Db;
let clock: ReturnType<typeof fakeClock>;
beforeEach(async () => {
  clock = fakeClock("2026-12-29T06:00:00Z");
  db = await freshDb(false);
  setSourceCheckerForTests(async () => ({ status: "supported", detail: "ok", checkedAt: "" }));
  setRetryWaitForTests(1);
  vi.stubGlobal("fetch", async () => Promise.reject(new Error("no network in tests")));
});
afterEach(async () => {
  setAiProviderForTests(null);
  setSourceCheckerForTests(null);
  vi.unstubAllGlobals();
  resetClock();
  await db.close();
});

const spend = (usd: number) => db.query("insert into ai_usage (purpose, model, estimated_cost_usd, created_at) values ('earlier', 'x', $1, $2)", [usd, clock.now]);
const spent = async () => (await monthlyUsage()).costUsd;
const params = (quantity: number) => ({ quantity, categories: [], difficulty: { easy: 40, medium: 40, hard: 20 }, instructions: "" });
const candidates = () => db.query<{ status: string; attempts: number }>("select status, attempts from generation_candidates order by batch_index");
/** A batch with ideas waiting to be checked. */
async function jobWithIdeas(ideas: number[]): Promise<string> {
  const id = await createJob(params(ideas.length), "admin");
  for (const [k, i] of ideas.entries()) await db.query("insert into generation_candidates (job_id, batch_index, status, proposal, normalized_prompt, created_at) values ($1, $2, 'proposed', $3, $4, $5)", [id, k, JSON.stringify(proposal(i)), proposal(i).prompt.toLowerCase(), clock.now]);
  await db.query("update generation_jobs set proposed_count = 2 * target_count where id = $1", [id]);
  return id;
}
/** A running batch, as paidStep sees it. */
async function runningJob(): Promise<{ id: string; target_count: number; lease_owner: string }> {
  return (await db.one("insert into generation_jobs (params, target_count, status, lease_owner, lease_until) values ('{}', 5, 'running', gen_random_uuid(), $1) returning id, target_count, lease_owner", [new Date(clock.now.getTime() + 120_000)]))!;
}
const step = (job: Awaited<ReturnType<typeof runningJob>>) => ({ job, candidateId: null, model: HAIKU, step: "research" as const, maxTokens: OUTPUT });

class Fake implements AiProvider {
  name = "fake";
  model = HAIKU;
  researched = 0;
  constructor(public onResearch: (p: Proposal) => Promise<number> = async () => 0.01) {}
  propose = async ({ count }: { count: number }) => ({ proposals: Array.from({ length: count }, (_, i) => proposal(i % 8)) as unknown[], usage: [used("propose", 0.001)] });
  research = async (p: Proposal) => {
    this.researched++;
    return { research: research(p), usage: [used("research", await this.onResearch(p))] };
  };
  finalReview = async (p: Proposal) => ({ review: { ok: true, problem: "", explanation: p.explanation }, usage: [used("final_review", 0.001)] });
}

describe("what a request may cost", () => {
  it("covers a full answer at the configured output limit, which the old fixed amount didn't", () => {
    const old = estimateCostUsd(HAIKU, 60_000, 4_000, 2);
    for (const max of [OUTPUT, 64_000]) {
      const actual = estimateCostUsd(HAIKU, 60_000, max, 2);
      expect(old).toBeLessThan(actual);
      expect(maxStepUsd(HAIKU, "research", max)).toBeGreaterThanOrEqual(actual);
      expect(maxCheckUsd(HAIKU, max)).toBeGreaterThan(maxStepUsd(HAIKU, "research", max));
    }
  });

  it("uses the higher rate only for prompts over 100,000 tokens", () => {
    expect(estimateCostUsd(HAIKU, 100_000, 1000, 0)).toBeCloseTo(0.0105);
    expect(estimateCostUsd(HAIKU, 100_001, 1000, 0)).toBeCloseTo(0.0525);
  });
});

describe("the monthly limit", () => {
  it("holds when every check costs as much as it's allowed to ($4.88 of $5 spent, four waiting)", async () => {
    await spend(4.88);
    let peak = 0;
    const fake = new Fake(async () => {
      peak = Math.max(peak, await spent()); // includes what's held right now
      return maxStepUsd(HAIKU, "research", OUTPUT);
    });
    setAiProviderForTests(fake);
    const id = await jobWithIdeas([0, 1, 2, 3]);
    expect(await advanceJob(id, 10_000)).toMatchObject({ status: "paused", pause_reason: "monthly" });
    expect(fake.researched).toBeGreaterThan(0);
    expect(fake.researched).toBeLessThan(4);
    expect(peak).toBeLessThanOrEqual(5);
    expect(await spent()).toBeLessThanOrEqual(5);
    expect((await candidates()).filter((c) => c.status === "proposed").every((c) => c.attempts === 0)).toBe(true);
  });

  it("allows a request that fits exactly, and not one that's a hair over", async () => {
    const max = Math.ceil(maxStepUsd(HAIKU, "research", OUTPUT) * 1e4) / 1e4;
    await spend(5 - max);
    const job = await runningJob();
    await paidStep(step(job), async () => ({ usage: [used("research", 0)] }));
    await spend(0.0001);
    await expect(paidStep(step(job), async () => ({ usage: [] }))).rejects.toMatchObject({ reason: "monthly" });
  });

  it("two batches can't both take the last of it", async () => {
    await spend(5 - maxStepUsd(HAIKU, "research", OUTPUT) * 1.5);
    const jobs = [await runningJob(), await runningJob(), await runningJob()];
    let ran = 0;
    const results = await Promise.allSettled(jobs.map((j) => paidStep(step(j), async () => {
      ran++;
      await new Promise((r) => setTimeout(r, 20));
      return { usage: [used("research", 0.05)] };
    })));
    expect(ran).toBe(1);
    expect(results.filter((r) => r.status === "rejected").map((r) => (r as PromiseRejectedResult).reason)).toEqual([expect.any(AiBudgetStop), expect.any(AiBudgetStop)]);
    expect(await spent()).toBeLessThanOrEqual(5);
  });

  it("notices a limit that was lowered while a step was running", async () => {
    const job = await runningJob();
    await expect(paidStep(step(job), async (gate) => {
      await updateSettings({ monthlyCostLimitUsd: 0.02 }, "admin");
      await gate(maxStepUsd(HAIKU, "research", OUTPUT) * 2, 1);
      return { usage: [] };
    })).rejects.toMatchObject({ reason: "monthly" });
  });

  it("the idea limit holds when two batches write ideas at the same time", async () => {
    await updateSettings({ monthlyQuestionLimit: 5 }, "admin");
    const fake = new Fake();
    let waiting = 0;
    let both!: () => void;
    const together = new Promise<void>((r) => (both = r));
    const propose = fake.propose;
    fake.propose = async (i) => {
      if (++waiting === 2) both();
      await together;
      return propose(i);
    };
    setAiProviderForTests(fake);
    const ids = [await createJob(params(4), "admin"), await createJob(params(4), "admin")];
    await Promise.all(ids.map((id) => advanceJob(id, 10_000)));
    expect((await candidates()).length).toBe(5);
  });
});

describe("money held for requests in progress", () => {
  it.each(["cancel", "takeover"] as const)("doesn't save a final review after %s while it was in flight", async (op) => {
    await updateSettings({ autoApprove: true }, "admin");
    let started!: () => void;
    let finish!: () => void;
    const reviewing = new Promise<void>((r) => (started = r));
    const waiting = new Promise<void>((r) => (finish = r));
    const fake = new Fake();
    const review = fake.finalReview;
    fake.finalReview = async (p) => {
      started();
      await waiting;
      return review(p);
    };
    setAiProviderForTests(fake);
    const id = await jobWithIdeas([0]);
    const run = advanceJob(id, 10_000);
    await reviewing;
    if (op === "cancel") await cancelJob(id, "admin");
    else await db.query("update generation_jobs set lease_owner = gen_random_uuid() where id = $1", [id]);
    finish();
    expect((await run)!.status).toBe(op === "cancel" ? "cancelled" : "running");
    expect(await db.query("select 1 from questions")).toEqual([]);
    expect(await candidates()).toEqual([{ status: "proposed", attempts: 1 }]);
    expect(await db.one("select accepted_count, held_count, api_calls from generation_jobs where id = $1", [id])).toEqual({ accepted_count: 0, held_count: 0, api_calls: 2 });
    expect(await db.query("select 1 from audit_log where action = 'auto_approve'")).toEqual([]);
  });

  it("counts concurrent continuations before either step settles", async () => {
    await updateSettings({ maxApiCallsPerJob: 4 }, "admin");
    const job = await runningJob();
    let issued = 0;
    let first = 0;
    let second = 0;
    let releaseFirst!: () => void;
    let releaseSecond!: () => void;
    const firstRound = new Promise<void>((r) => (releaseFirst = r));
    const secondRound = new Promise<void>((r) => (releaseSecond = r));
    const runs = [0, 1].map(() => paidStep(step(job), async (gate) => {
      const usage: CallUsage[] = [];
      try {
        for (let i = 0; i < 3; i++) {
          await gate((i + 1) * 0.01, i);
          issued++;
          usage.push(used("research", 0.01));
          if (i === 0) { if (++first === 2) releaseFirst(); await firstRound; }
          if (i === 1) { if (++second === 2) releaseSecond(); await secondRound; }
        }
        return { usage };
      } catch (e) {
        if (e instanceof AiError) e.usage = usage;
        throw e;
      }
    }));
    const results = await Promise.allSettled(runs);
    expect(results.map((r) => r.status === "rejected" && r.reason.reason)).toEqual(["job_limit", "job_limit"]);
    expect(issued).toBe(4);
    expect(await db.one("select api_calls from generation_jobs where id = $1", [job.id])).toEqual({ api_calls: 4 });
    expect(await db.query("select 1 from ai_usage where held")).toEqual([]);
  });

  it("a restarted worker counts all requests in an abandoned multi-request hold", async () => {
    await updateSettings({ maxApiCallsPerJob: 5 }, "admin");
    const job = await runningJob();
    let started!: () => void;
    let finish!: () => void;
    const abandoned = new Promise<void>((r) => (started = r));
    const waiting = new Promise<void>((r) => (finish = r));
    const old = paidStep(step(job), async (gate) => {
      for (let i = 0; i < 3; i++) await gate((i + 1) * 0.01, i);
      started();
      await waiting;
      return { usage: Array.from({ length: 3 }, () => used("research", 0.01)) };
    });
    await abandoned;
    expect(await db.one("select issued_requests from ai_usage where held")).toEqual({ issued_requests: 3 });
    clock.advance(3 * 60_000);
    const resumed = (await db.one<typeof job>("update generation_jobs set lease_owner = gen_random_uuid(), lease_until = $2 where id = $1 returning id, target_count, lease_owner", [job.id, new Date(clock.now.getTime() + 120_000)]))!;
    let issued = 0;
    await expect(paidStep(step(resumed), async (gate) => {
      const usage: CallUsage[] = [];
      try {
        for (let i = 0; i < 3; i++) {
          await gate((i + 1) * 0.01, i);
          issued++;
          usage.push(used("research", 0.01));
        }
        return { usage };
      } catch (e) {
        if (e instanceof AiError) e.usage = usage;
        throw e;
      }
    })).rejects.toMatchObject({ reason: "job_limit" });
    expect(issued).toBe(2);
    await expect(paidStep(step(resumed), async () => ({ usage: [] }))).rejects.toMatchObject({ reason: "job_limit" });
    // A late answer may still settle its usage, without counting the requests twice.
    finish();
    await old;
    expect(await db.one("select api_calls from generation_jobs where id = $1", [job.id])).toEqual({ api_calls: 5 });
    expect(await db.query("select 1 from ai_usage where held")).toEqual([]);
  });

  it("migrates legacy holds conservatively without changing costs or automation", async () => {
    await updateSettings({ maxApiCallsPerJob: 8 }, "admin");
    const job = await runningJob();
    await db.query("update generation_jobs set api_calls = 2 where id = $1", [job.id]);
    await db.query("alter table ai_usage drop column issued_requests");
    await db.query("insert into ai_usage (job_id, purpose, model, held, estimated_cost_usd) values ($1, 'research', $2, true, 0.04), ($1, 'research', $2, false, 0.01)", [job.id, HAIKU]);
    const migration = migrationFiles().find((m) => m.name === "20261231110000_ai_issued_requests")!;
    await db.exec(migration.sql);
    expect(await db.query("select held, issued_requests, estimated_cost_usd from ai_usage order by held desc")).toEqual([
      { held: true, issued_requests: 6, estimated_cost_usd: 0.04 },
      { held: false, issued_requests: 0, estimated_cost_usd: 0.01 },
    ]);
    await expect(paidStep(step(job), async () => ({ usage: [] }))).rejects.toMatchObject({ reason: "job_limit" });
    expect(await db.one("select auto_generate, auto_approve, auto_schedule from app_settings where id")).toEqual({ auto_generate: false, auto_approve: false, auto_schedule: false });
  });

  const hanging = () => {
    let finish!: (cost: number) => void;
    let started!: () => void;
    const running = new Promise<void>((r) => (started = r));
    const fake = new Fake(() => new Promise<number>((r) => {
      finish = r;
      started();
    }));
    return { fake, running, finish: (c: number) => finish(c) };
  };

  it("still counts after the batch is cancelled, and is recorded when the answer comes", async () => {
    await updateSettings({ autoApprove: true }, "admin");
    const h = hanging();
    setAiProviderForTests(h.fake);
    const id = await jobWithIdeas([0]);
    const run = advanceJob(id, 10_000);
    await h.running;
    await cancelJob(id, "admin");
    expect(await spent()).toBeGreaterThanOrEqual(maxStepUsd(HAIKU, "research", OUTPUT));
    await spend(5 - (await spent()) - 0.001);
    await expect(paidStep(step(await runningJob()), async () => ({ usage: [] }))).rejects.toMatchObject({ reason: "monthly" });

    h.finish(0.03);
    expect(await run).toMatchObject({ status: "cancelled", estimated_cost_usd: 0.03 });
    expect(await db.query("select purpose, held from ai_usage where job_id = $1", [id])).toEqual([{ purpose: "research", held: false }]); // no final check was bought
    expect(await db.query("select 1 from questions")).toEqual([]);
  });

  it("a failure after cancelling doesn't bring the batch back or raise an alert", async () => {
    let id = "";
    setAiProviderForTests(new Fake(async () => {
      await cancelJob(id, "admin");
      throw new AiError("The API key was rejected.", [], false);
    }));
    id = await jobWithIdeas([0]);
    expect((await advanceJob(id, 10_000))!.status).toBe("cancelled");
    expect(await db.query("select 1 from admin_notifications")).toEqual([]);
  });

  it("stays counted at its maximum when the server dies, until the month is over", async () => {
    const h = hanging();
    setAiProviderForTests(h.fake);
    const run = advanceJob(await jobWithIdeas([0]), 10_000);
    await h.running;
    clock.advance(60 * 60_000); // the lease is long gone
    const max = maxStepUsd(HAIKU, "research", OUTPUT);
    expect(await spent()).toBeCloseTo(max, 3);
    clock.set("2027-01-01T06:00:00Z");
    expect(await spent()).toBe(0);
    h.finish(0.01);
    await run;
  });

  it("a worker that lost its batch to another one buys nothing more", async () => {
    const job = await runningJob();
    let sent = 0;
    await expect(paidStep(step(job), async (gate) => {
      sent++;
      await db.query("update generation_jobs set lease_owner = gen_random_uuid() where id = $1", [job.id]);
      await gate(0.01, 1);
      sent++;
      return { usage: [] };
    })).rejects.toMatchObject({ reason: "stopped" });
    expect(sent).toBe(1);
  });

  it("the batch's own call limit counts requests in progress", async () => {
    await updateSettings({ maxApiCallsPerJob: 2 }, "admin");
    const job = await runningJob();
    const results = await Promise.allSettled([1, 2, 3].map(() => paidStep(step(job), async () => {
      await new Promise((r) => setTimeout(r, 20));
      return { usage: [used("research", 0.01)] };
    })));
    expect(results.filter((r) => r.status === "rejected").map((r) => (r as PromiseRejectedResult).reason.reason)).toEqual(["job_limit"]);
    expect(await db.one("select api_calls from generation_jobs where id = $1", [job.id])).toEqual({ api_calls: 2 });
  });

  it("counts a step that broke unexpectedly at its maximum", async () => {
    await expect(paidStep(step(await runningJob()), async () => Promise.reject(new TypeError("bug")))).rejects.toThrow("bug");
    expect(await spent()).toBeCloseTo(maxStepUsd(HAIKU, "research", OUTPUT), 3);
  });
});

describe("the real provider, with a fake API", () => {
  let sent: { body: { messages: unknown[]; max_tokens: number } }[];
  type Reply = { stop?: string; text?: string; input?: number; output?: number; searches?: number; iterations?: { input_tokens: number; output_tokens: number }[] } | { status: number; type: string; message?: string } | Error;
  const api = (...replies: Reply[]) => {
    sent = [];
    vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
      sent.push({ body: JSON.parse(init.body) });
      const r = replies[Math.min(sent.length, replies.length) - 1];
      if (r instanceof Error) throw r;
      if ("status" in r) return new Response(JSON.stringify({ type: "error", error: { type: r.type, message: r.message ?? "x" } }), { status: r.status, headers: { "content-type": "application/json" } });
      return new Response(JSON.stringify({
        id: "msg_1", type: "message", role: "assistant", model: HAIKU, stop_reason: r.stop ?? "end_turn", stop_sequence: null, content: [{ type: "text", text: r.text ?? "" }],
        usage: { input_tokens: r.input ?? 1000, output_tokens: r.output ?? 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, server_tool_use: { web_search_requests: r.searches ?? 0 }, iterations: r.iterations ?? null },
      }), { status: 200, headers: { "content-type": "application/json" } });
    });
    return new ClaudeProvider("test-key", HAIKU);
  };
  const good = JSON.stringify(research(proposal(0)));
  const rows = () => db.query<{ purpose: string; ok: boolean; held: boolean; estimated_cost_usd: number; error: string | null }>("select purpose, ok, held, estimated_cost_usd, error from ai_usage where purpose <> 'earlier' order by purpose, estimated_cost_usd desc");

  it("doesn't continue paused research that no longer fits, but records what it used", async () => {
    const first = estimateCostUsd(HAIKU, 60_000, OUTPUT, 2);
    await spend(5 - maxCheckUsd(HAIKU, OUTPUT) - 0.001);
    setAiProviderForTests(api({ stop: "pause_turn", text: "…", input: 60_000, output: OUTPUT, searches: 2 }, { text: good }));
    const id = await jobWithIdeas([0]);
    expect(await advanceJob(id, 10_000)).toMatchObject({ status: "paused", pause_reason: "monthly" });
    expect(sent.length).toBe(1);
    expect(await rows()).toMatchObject([{ purpose: "research", held: false, estimated_cost_usd: expect.closeTo(first, 3) }]);
    expect(await spent()).toBeLessThanOrEqual(5);
    expect(await candidates()).toEqual([{ status: "proposed", attempts: 1 }]); // has to be paid for again, so it uses up a try
  });

  it("continues when there's room, and records every request", async () => {
    setAiProviderForTests(api({ stop: "pause_turn", text: "…", searches: 2 }, { text: good, searches: 1 }));
    expect((await advanceJob(await jobWithIdeas([0]), 10_000))!).toMatchObject({ status: "completed", api_calls: 2, web_searches: 3 });
    expect(sent.length).toBe(2);
    expect(sent[1].body.messages.length).toBe(2);
  });

  it("records research that was paid for when the reformat after it fails", async () => {
    const provider = api({ text: "no json here", input: 50_000, output: 5000 }, { text: "still none" });
    const job = await runningJob();
    await expect(paidStep(step(job), (gate) => provider.research(proposal(0), OUTPUT, gate))).rejects.toThrow(/invalid JSON/);
    expect((await rows()).map((r) => r.purpose)).toEqual(["research", "research_reformat"]);
    expect(await db.one("select api_calls from generation_jobs where id = $1", [job.id])).toEqual({ api_calls: 2 });
  });

  it("sends a request that timed out only once, and counts it at its maximum", async () => {
    const provider = api(Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }));
    await expect(paidStep(step(await runningJob()), (gate) => provider.research(proposal(0), OUTPUT, gate))).rejects.toThrow(/didn't answer/);
    expect(sent.length).toBe(1);
    const [row] = await rows();
    expect(row).toMatchObject({ ok: false, held: false, error: expect.stringMatching(/may have cost/) });
    expect(row.estimated_cost_usd).toBeGreaterThan(estimateCostUsd(HAIKU, 60_000, OUTPUT, 2));
  });

  it.each<[string, Reply, number]>([
    ["overloaded", { status: 529, type: "overloaded_error" }, 3],
    ["rate limited", { status: 429, type: "rate_limit_error" }, 3],
    ["unreachable", Object.assign(new Error("refused"), { code: "ECONNREFUSED" }), 3],
    ["out of credits", { status: 402, type: "billing_error" }, 1],
    ["rejected", { status: 400, type: "invalid_request_error" }, 1],
  ])("%s: tries a limited number of times and costs nothing", async (_what, reply, tries) => {
    const provider = api(reply);
    const gate = vi.fn(async () => {});
    await expect(paidStep(step(await runningJob()), (g) => provider.research(proposal(0), OUTPUT, async (usd, n) => {
      await gate();
      await g(usd, n);
    }))).rejects.toBeInstanceOf(AiError);
    expect(sent.length).toBe(tries);
    expect(gate).toHaveBeenCalledTimes(tries); // every try was checked first
    expect(await rows()).toEqual([]);
  });

  it("recovers from a short outage without counting it", async () => {
    const provider = api({ status: 500, type: "api_error" }, { text: good });
    const r = await paidStep(step(await runningJob()), (gate) => provider.research(proposal(0), OUTPUT, gate));
    expect(r.usage.length).toBe(1);
    expect((await rows()).length).toBe(1);
  });

  it("prices each prompt of a web research request by its own length", async () => {
    const cost = async (reply: Reply) => (await api(reply).research(proposal(0), OUTPUT)).usage[0].costUsd;
    const parts = [{ input_tokens: 50_000, output_tokens: 1000 }, { input_tokens: 70_000, output_tokens: 1000 }];
    const short = estimateCostUsd(HAIKU, 50_000, 1000, 0) + estimateCostUsd(HAIKU, 70_000, 1000, 0);
    expect(await cost({ text: good, input: 120_000, output: 2000, iterations: parts })).toBeCloseTo(short);
    // Without a breakdown that adds up: as one long prompt, so never too low.
    expect(await cost({ text: good, input: 120_000, output: 2000 })).toBeCloseTo(estimateCostUsd(HAIKU, 120_000, 2000, 0));
    expect(await cost({ text: good, input: 130_000, output: 2000, iterations: parts })).toBeCloseTo(estimateCostUsd(HAIKU, 130_000, 2000, 0));
  });
});
