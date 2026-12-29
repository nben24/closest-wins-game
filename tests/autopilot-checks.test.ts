import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Db } from "@/lib/db";
import { wordingChecks } from "@/lib/content-checks";
import { updateSettings } from "@/lib/server/admin/settings";
import { advanceJob, checksToStart, createJob, decide, PARALLEL_CHECKS, relaxedBlockers, setSourceCheckerForTests, sourceCorrection, sourceExactAnswer } from "@/lib/server/ai/pipeline";
import { AiBillingError, AiRateLimitError, setAiProviderForTests, type AiProvider, type CallUsage } from "@/lib/server/ai/provider";
import { maxCheckUsd } from "@/lib/server/ai/pricing";
import type { FinalReview, Proposal, Research } from "@/lib/server/ai/schemas";
import { passageInText, type SourceCheck } from "@/lib/server/source-check";
import { unitsConflict } from "@/lib/units";
import { fakeClock, freshDb, resetClock } from "./support/db";

/** Checks that matter once nobody reads questions before they go live. */

const usage = (purpose: string): CallUsage => ({ purpose, model: "fake", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, webSearches: 0, costUsd: 0.01 });
const ok: SourceCheck = { status: "supported", detail: "ok", checkedAt: "" };

const proposal = (over: Partial<Proposal> = {}): Proposal => ({
  prompt: "How many feet tall is the Gateway Arch in St. Louis?", answer: 630, unit: "feet", category: "geography", difficulty: "medium",
  scoring_type: "ratio", question_type: "distance", tolerance: 1.6, allow_decimal: false, allow_negative: false, explanation: "It's as wide as it is tall.",
  subject: "gateway arch height", reference_period: null, why_estimable: "", suggested_source_url: null, ...over,
});
const research = (over: Partial<Research> = {}): Research => ({
  verdict: "supported", source_url: "https://example.org/arch", source_title: "Arch", source_type: "primary", excerpt: "The Arch is 630 feet tall.",
  value_in_source: 630, unit_in_source: "feet", reference_period: null, player_period: null, components: [], combine: "none", matches_wording: true,
  ambiguity_notes: "", is_ambiguous: false, family_friendly: true, suggested_difficulty: "medium", conflicting_sources: false, notes: "", ...over,
});

const TOPICS = ["violin strings", "submarine crew", "pancake stack", "zebra stripes", "lighthouse stairs", "crossword clues", "marathon cups", "tulip petals"];
const several = (n: number) => TOPICS.slice(0, n).map((t, i) => proposal({ prompt: `How many ${t} were counted at the ${["harbor", "museum", "school", "ranch", "castle", "library", "stadium", "garden"][i]}?`, subject: t, answer: 40 + i * 17, unit: "things", question_type: "count" }));

class Fake implements AiProvider {
  name = "fake";
  model = "fake";
  researched: string[] = [];
  running = 0;
  peak = 0;
  independent: number | null = null;
  crossCalls = 0;
  reviewed: number[] = [];
  researchCost = 0.01;
  onResearch: (p: Proposal) => Partial<Research> | Error = (p) => ({ value_in_source: p.answer, unit_in_source: p.unit, excerpt: `The page says ${p.answer} here.` });
  onReview: (p: Proposal) => Partial<FinalReview> | Error = () => ({});
  constructor(public proposals: Proposal[]) {}
  async propose(input: { count: number }) {
    return { proposals: this.proposals.splice(0, input.count), usage: [usage("propose")] };
  }
  async research(p: Proposal) {
    this.researched.push(p.subject);
    this.peak = Math.max(this.peak, ++this.running);
    await new Promise((r) => setTimeout(r, 10));
    this.running--;
    const r = this.onResearch(p);
    if (r instanceof Error) throw r;
    return { research: research(r), usage: [{ ...usage("research"), costUsd: this.researchCost }] };
  }
  async crossCheck() {
    this.crossCalls++;
    return { answer: this.independent, usage: [usage("cross_check")] };
  }
  async finalReview(p: Proposal) {
    this.reviewed.push(p.answer);
    const r = this.onReview(p);
    if (r instanceof Error) throw r;
    return { review: { ok: true, problem: "", explanation: p.explanation, ...r }, usage: [usage("final_review")] };
  }
}

describe("units", () => {
  it("tells apart units of the same kind", () => {
    expect(unitsConflict("miles", "km")).toBe(true);
    expect(unitsConflict("pounds", "kg")).toBe(true);
    expect(unitsConflict("minutes", "hours")).toBe(true);
    expect(unitsConflict("feet", "ft")).toBe(false);
    expect(unitsConflict("mph", "miles per hour")).toBe(false);
    expect(unitsConflict("mph", "km/h")).toBe(true);
    expect(unitsConflict("beats", "beats per minute")).toBe(false);
    expect(unitsConflict("minutes", "2 hours 4 minutes")).toBe(false); // names both: can't tell
    expect(unitsConflict("strings", null)).toBe(false);
  });

  it("the right number in the wrong unit is never accepted", () => {
    const r = research({ unit_in_source: "meters" });
    expect(decide(proposal(), r, ok, []).status).toBe("held");
    expect(relaxedBlockers(proposal(), r).join(" ")).toMatch(/meters/);
    expect(sourceExactAnswer(proposal({ answer: 625 }), r)).toBeNull();
  });
});

describe("quotes copied with small slips", () => {
  const page = "Visitors love it. The Gateway Arch, finished in 1965, is 630 feet tall and also 630 feet wide at its base, which makes it the tallest monument in the country. Trams run daily. The visitor center has 45 parking spots.";
  it("finds the passage despite a dropped word", () => {
    expect(passageInText("The Gateway Arch, finished 1965, is 630 feet tall and 630 feet wide at its base", page)).toBe(true);
  });
  it("never matches swapped, changed or merged facts", () => {
    const tower = "The old stone tower is 400 feet tall and 630 feet wide at the base.";
    expect(passageInText("The old stone tower is 630 feet tall and 400 feet wide at the base", tower)).toBe(false);
    expect(passageInText("The old stone tower is 400 feet wide at the base", tower)).toBe(false); // skips over a number
    expect(passageInText("The old stone tower is 400 feet deep and 630 feet wide at the base", tower)).toBe(false);
    expect(passageInText("The old stone tower is 400 feet tall at the base", "The old stone tower is not 400 feet tall at the base")).toBe(false);
  });
  it("needs every number, the same sense, and enough words", () => {
    expect(passageInText("The Gateway Arch, finished in 1965, is 603 feet tall and 603 feet wide at its base", page)).toBe(false);
    expect(passageInText("The Gateway Arch, finished in 1965, is not 630 feet tall and 630 feet wide at its base", page)).toBe(false);
    expect(passageInText("The tallest monument has 45 trams and visitors run wide parking center spots daily in the country", page)).toBe(false);
    expect(passageInText("630 feet tall", page)).toBe(false);
  });
});

it("flags a question that contains its own answer", () => {
  const q = { prompt: "How many wheels does an 18-wheeler truck roll on?", answer: 18, scoringType: "absolute" as const, unit: "wheels", category: "everyday", sourceExcerpt: null, referencePeriod: null };
  expect(wordingChecks(q).map((c) => c.code)).toContain("answer_in_prompt");
  expect(wordingChecks({ ...q, answer: 10 }).map((c) => c.code)).not.toContain("answer_in_prompt");
});

it("starts fewer checks at once as a limit gets close, and none that don't fit", () => {
  expect(checksToStart(4, 3, 0.03, 100)).toBe(4);
  expect(checksToStart(4, 0.07, 0.03, 100)).toBe(2);
  expect(checksToStart(4, 0.01, 0.03, 100)).toBe(0);
  expect(checksToStart(4, 3, 0.03, 15)).toBe(2);
  expect(checksToStart(4, 3, 0.03, 5)).toBe(1);
});

it("only takes a very different number from clean evidence", () => {
  const wrong = proposal({ answer: 900 });
  expect(sourceCorrection(wrong, research())).toBe(630);
  expect(sourceCorrection(proposal(), research())).toBeNull(); // already right
  expect(sourceCorrection(wrong, research({ conflicting_sources: true }))).toBeNull();
  expect(sourceCorrection(wrong, research({ verdict: "unclear" }))).toBeNull();
  expect(sourceCorrection(wrong, research({ unit_in_source: "meters" }))).toBeNull();
  expect(sourceCorrection(proposal({ answer: 900, question_type: "team_stats" }), research())).toBeNull();
});

describe("with a database", () => {
  let db: Db;
  beforeEach(async () => {
    fakeClock("2026-12-29T06:00:00Z");
    db = await freshDb(false);
    setSourceCheckerForTests(async () => ok);
    await updateSettings({ autoApprove: true }, "admin");
  });
  afterEach(async () => {
    setAiProviderForTests(null);
    setSourceCheckerForTests(null);
    resetClock();
    await db.close();
  });
  const run = async (fake: Fake, quantity = 1) => {
    setAiProviderForTests(fake);
    const id = await createJob({ quantity, categories: [], difficulty: { easy: 40, medium: 40, hard: 20 }, instructions: "" }, "admin");
    return (await advanceJob(id, 10_000))!;
  };
  const questions = () => db.query<{ status: string; answer: number; explanation: string }>("select status, answer, explanation from questions");
  const reasons = async () => (await db.query<{ reasons: string[] }>("select reasons from generation_candidates")).flatMap((r) => r.reasons).join(" ");

  it("fact-checks several questions side by side", async () => {
    await updateSettings({ monthlyCostLimitUsd: 100 }, "admin"); // the fake model counts as the priciest one
    const fake = new Fake(several(8));
    const job = await run(fake, 7);
    expect(fake.peak).toBe(PARALLEL_CHECKS);
    expect(job).toMatchObject({ status: "completed", accepted_count: 8 });
    expect(new Set(fake.researched).size).toBe(8);
  });

  it("never researches two copies of the same idea at once", async () => {
    const fake = new Fake([proposal(), proposal({ prompt: "What is the height in feet of the St. Louis Gateway Arch?" })]);
    const job = await run(fake);
    expect(fake.researched.length).toBe(1);
    expect(job).toMatchObject({ accepted_count: 1, rejected_count: 1 });
  });

  it("two batches can't spend the same last bit of budget", async () => {
    // There's room for one check of this (unknown, so priciest) model, not two.
    await updateSettings({ monthlyCostLimitUsd: Math.ceil(maxCheckUsd("fake", 16_000) * 1.2) }, "admin");
    const fake = new Fake(several(2));
    setAiProviderForTests(fake);
    const params = { quantity: 1, categories: [], difficulty: { easy: 40, medium: 40, hard: 20 }, instructions: "" };
    const ids = [await createJob(params, "admin"), await createJob(params, "admin")];
    const jobs = await Promise.all(ids.map((id) => advanceJob(id, 10_000)));
    expect(fake.peak).toBeLessThanOrEqual(1);
    // The second one either waited for the first to finish or paused; tests/ai-budget.test.ts forces the overlap.
    for (const j of jobs) expect(["completed", "paused"]).toContain(j!.status);
    expect(await db.query("select 1 from ai_usage where held")).toEqual([]);
  });

  it("slows down on a rate limit without spoiling the question", async () => {
    await updateSettings({ monthlyCostLimitUsd: 100 }, "admin");
    const fake = new Fake(several(4));
    let limited = 2;
    const normal = fake.onResearch;
    fake.onResearch = (p) => (limited-- > 0 ? new AiRateLimitError() : normal(p));
    const job = await run(fake, 3);
    expect(job).toMatchObject({ status: "completed", accepted_count: 4, held_count: 0 });

    const stuck = new Fake([proposal()]);
    stuck.onResearch = () => new AiRateLimitError();
    const waiting = await run(stuck);
    expect(waiting.status).toBe("running"); // picked up by the next worker run
    expect(stuck.researched.length).toBe(2);
    expect(await db.query("select attempts from generation_candidates where status = 'proposed'")).toEqual([{ attempts: 0 }]);
  });

  it("the final check can stop a question or fix its reveal text", async () => {
    const stopped = new Fake([proposal()]);
    stopped.onReview = () => ({ ok: false, problem: "The quote is about the width." });
    expect((await run(stopped)).held_count).toBe(1);
    expect((await questions())[0].status).toBe("review");
    expect(await reasons()).toMatch(/Final check: The quote is about the width/);
    await db.query("delete from generation_candidates");
    await db.query("delete from questions");

    const fixed = new Fake([proposal({ explanation: "At 900 feet, it's huge." })]);
    fixed.onReview = () => ({ explanation: "It's 630 feet tall and just as wide." });
    await run(fixed);
    expect(await questions()).toEqual([{ status: "approved", answer: 630, explanation: "It's 630 feet tall and just as wide." }]);
  });

  it("holds the question when the final check fails or returns unusable text", async () => {
    const empty = new Fake([proposal()]);
    empty.onReview = () => ({ explanation: " " });
    expect((await run(empty)).held_count).toBe(1);
  });

  it("skips the final check when a person reviews anyway", async () => {
    await updateSettings({ autoApprove: false }, "admin");
    const fake = new Fake([proposal()]);
    await run(fake);
    expect(fake.reviewed).toEqual([]);
    expect((await questions())[0].status).toBe("review");
  });

  it("corrects a wrong answer only when the page and a blind double-check agree", async () => {
    const wrong = (independent: number) => {
      const f = new Fake([proposal({ answer: 900 })]);
      f.onResearch = () => ({});
      f.independent = independent;
      return f;
    };
    const unsure = wrong(900);
    expect((await run(unsure)).held_count).toBe(1);
    await db.query("delete from generation_candidates");
    await db.query("delete from questions");

    const agreed = wrong(625);
    await run(agreed);
    expect(agreed.reviewed).toEqual([630]);
    expect(await questions()).toMatchObject([{ status: "approved", answer: 630 }]);
    expect(await reasons()).toMatch(/writer had proposed 900/);
  });

  it("keeps research it already paid for when credits run out before the final check", async () => {
    const fake = new Fake([proposal()]);
    fake.onReview = () => new AiBillingError();
    const job = await run(fake);
    expect(job).toMatchObject({ status: "paused", pause_reason: "credits" });
    expect(await questions()).toEqual([]);

    fake.onReview = () => ({});
    await db.query("update generation_jobs set status = 'queued'");
    await advanceJob(job.id, 10_000);
    expect(fake.researched.length).toBe(1);
    expect((await questions())[0].status).toBe("approved");
  });

  it("waits, rather than wasting the question, when the monthly limit lands mid-check", async () => {
    const fake = new Fake([proposal()]);
    const normal = fake.onResearch;
    fake.onResearch = (p) => {
      fake.researchCost = 5; // this one turns out to use up the month
      return normal(p);
    };
    const job = await run(fake);
    expect(job).toMatchObject({ status: "paused", pause_reason: "monthly", held_count: 0 });
    expect(fake.reviewed).toEqual([]);
    expect(await db.query("select status, attempts from generation_candidates")).toEqual([{ status: "proposed", attempts: 0 }]);
  });
});
