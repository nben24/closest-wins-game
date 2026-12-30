import "server-only";
import { QUESTIONS_PER_DAY } from "@/config/game";
import { getDb, type Sql } from "@/lib/db";
import { env } from "@/lib/env";
import { typeOf } from "@/lib/question-types";
import { pickDailySet, pickReplacement, type NearbyQuestion, type PoolQuestion } from "@/lib/scheduler";
import { factIndex, type Fact } from "@/lib/similarity";
import { addDays, challengeNumber, gameDateOf } from "@/lib/time";
import { now } from "@/lib/server/clock";
import { lockSchedule } from "@/lib/server/locks";
import { audit, notifyAdmin } from "@/lib/server/notify";

export interface ChallengeRow {
  id: string;
  challenge_date: string;
  number: number;
  status: "scheduled" | "published";
  is_demo: boolean;
  source: "manual" | "auto" | "reserve";
  published_at: Date | null;
}

export function today(): string {
  return gameDateOf(now());
}

/**
 * SQL for a question's stored type: the type the AI generator chose (kept on
 * its candidate). Questions without one are classified from their wording.
 */
export const STORED_TYPE_SQL = "(select gc.proposal->>'question_type' from generation_candidates gc where gc.id = q.candidate_id)";

type TypedRow = { prompt: string; storedType: string | null; scoringType: string; unit: string; category: string };
/** Published snapshots survive later edits. Include upcoming slots when reserving
 * more questions, but never let a later booking displace an earlier publication. */
async function scheduledFacts(sql: Sql, publishedOnly = false) {
  const rows = await sql.query<Fact>(
    `select coalesce(cq.prompt, q.prompt) as prompt, coalesce(cq.answer, q.answer) as answer,
            q.subject_key as subject
       from challenge_questions cq join questions q on q.id = cq.question_id
      where not $1::boolean or cq.prompt is not null`,
    [publishedOnly],
  );
  return factIndex(rows);
}

/** Count at most one copy of each unused fact, even for emergency refills. */
export async function eligiblePool(sql: Sql, allowDemo = env.allowDemoContent): Promise<PoolQuestion[]> {
  const rows = await sql.query<Omit<PoolQuestion, "type"> & TypedRow & { answer: number }>(
    `select q.id, q.answer, q.prompt, q.category, q.difficulty, q.subject_key as "subjectKey",
            q.scoring_type as "scoringType", q.unit, ${STORED_TYPE_SQL} as "storedType"
       from questions q
      where q.status = 'approved'
        and ($1 or not q.is_demo)
        and not exists (select 1 from challenge_questions cq where cq.question_id = q.id)
      order by q.created_at, q.id`,
    [allowDemo],
  );
  const seen = await scheduledFacts(sql);
  return rows.filter((r) => {
    const fact = { prompt: r.prompt, subject: r.subjectKey, answer: r.answer };
    if (seen.match(fact)) return false;
    seen.add(fact);
    return true;
  }).map((r) => ({ id: r.id, prompt: r.prompt, category: r.category, difficulty: r.difficulty, subjectKey: r.subjectKey, type: typeOf(r) }));
}

async function recentSubjects(sql: Sql, date: string, windowDays = 30): Promise<NearbyQuestion[]> {
  const rows = await sql.query<{ prompt: string; subjectKey: string; date: string } & TypedRow>(
    `select q.prompt, q.subject_key as "subjectKey", dc.challenge_date as date, q.category,
            q.scoring_type as "scoringType", q.unit, ${STORED_TYPE_SQL} as "storedType"
       from challenge_questions cq
       join daily_challenges dc on dc.id = cq.challenge_id
       join questions q on q.id = cq.question_id
      where dc.challenge_date between $1::date and $2::date and dc.challenge_date <> $3::date`,
    [addDays(date, -windowDays), addDays(date, windowDays), date],
  );
  return rows.map((r) => ({ prompt: r.prompt, subjectKey: r.subjectKey, date: String(r.date), category: r.category, type: typeOf(r) }));
}

/** Create a scheduled (not yet published) challenge for a date if there is none. */
export async function scheduleDate(
  sql: Sql,
  date: string,
  opts: { source: ChallengeRow["source"]; actor: string; emergency?: boolean },
): Promise<ChallengeRow | null> {
  await lockSchedule(sql);
  const existing = await sql.one<ChallengeRow>("select * from daily_challenges where challenge_date = $1", [date]);
  if (existing) return existing;
  const pool = await eligiblePool(sql);
  const picked = pickDailySet(pool, { seed: date, date, recent: await recentSubjects(sql, date), emergency: opts.emergency });
  if (!picked) return null;
  const demoCount = (
    await sql.query<{ n: number }>("select count(*)::int as n from questions where id = any($1::uuid[]) and is_demo", [
      picked.map((p) => p.id),
    ])
  )[0].n;
  const ch = await sql.one<ChallengeRow>(
    `insert into daily_challenges (challenge_date, number, is_demo, source, created_by)
     values ($1, $2, $3, $4, $5) returning *`,
    [date, challengeNumber(date), demoCount > 0, opts.source, opts.actor],
  );
  for (let i = 0; i < picked.length; i++) {
    await sql.query("insert into challenge_questions (challenge_id, position, question_id) values ($1, $2, $3)", [
      ch!.id,
      i + 1,
      picked[i].id,
    ]);
  }
  await audit(opts.actor, "schedule", "daily_challenge", ch!.id, { date, source: opts.source, questions: picked.map((p) => p.id) }, sql);
  return ch;
}

/**
 * Replace scheduled (not yet published) questions that were rejected or
 * archived, right away instead of at publish time, so the schedule always
 * shows the real question. The slot remembers what it replaced. Questions sent
 * back to review are left alone: they can still be re-approved before the day
 * goes live (and are swapped at publish if not). Safe to call any time.
 */
export async function replaceRemovedScheduled(actor = "system"): Promise<{ replaced: number; stuck: number }> {
  const db = await getDb();
  return db.tx(async (sql) => {
    await lockSchedule(sql);
    const slots = await sql.query<{ challenge_id: string; date: string; position: number; question_id: string; difficulty: PoolQuestion["difficulty"] }>(
      `select cq.challenge_id, dc.challenge_date::text as date, cq.position, cq.question_id, q.difficulty
         from challenge_questions cq
         join daily_challenges dc on dc.id = cq.challenge_id
         join questions q on q.id = cq.question_id
        where dc.status = 'scheduled' and q.status in ('rejected', 'archived')
        order by dc.challenge_date, cq.position`,
    );
    if (!slots.length) return { replaced: 0, stuck: 0 };
    let pool = await eligiblePool(sql);
    let replaced = 0;
    let stuck = 0;
    for (const slot of slots) {
      const still = await sql.one<{ question_id: string; status: string }>(
        `select cq.question_id, dc.status from challenge_questions cq join daily_challenges dc on dc.id = cq.challenge_id
          where cq.challenge_id = $1 and cq.position = $2`,
        [slot.challenge_id, slot.position],
      );
      if (!still || still.status !== "scheduled" || still.question_id !== slot.question_id) continue; // published or changed meanwhile
      const day = await sql.query<Omit<PoolQuestion, "type"> & TypedRow>(
        `select q.id, q.prompt, q.category, q.difficulty, q.subject_key as "subjectKey", q.scoring_type as "scoringType", q.unit, ${STORED_TYPE_SQL} as "storedType"
           from challenge_questions cq join questions q on q.id = cq.question_id
          where cq.challenge_id = $1 and cq.position <> $2 and q.status = 'approved'`,
        [slot.challenge_id, slot.position],
      );
      const choice = pickReplacement(pool, {
        difficulty: slot.difficulty,
        day: day.map((r) => ({ id: r.id, prompt: r.prompt, category: r.category, difficulty: r.difficulty, subjectKey: r.subjectKey, type: typeOf(r) })),
        nearby: await recentSubjects(sql, slot.date),
        date: slot.date,
        seed: `${slot.date}:${slot.position}:${slot.question_id}`,
      });
      if (!choice) {
        stuck++;
        continue;
      }
      await sql.query(
        `update challenge_questions set question_id = $3, replaced_question_id = $4, replaced_at = $5 where challenge_id = $1 and position = $2`,
        [slot.challenge_id, slot.position, choice.id, slot.question_id, now()],
      );
      await audit(actor, "auto_replace", "daily_challenge", slot.challenge_id, { date: slot.date, position: slot.position, from: slot.question_id, to: choice.id }, sql);
      pool = pool.filter((q) => q.id !== choice.id);
      replaced++;
    }
    if (stuck) {
      await notifyAdmin("replace_stuck", "error", `${stuck} scheduled question(s) were removed but no approved question can replace them without repeating that day's subjects. Generate or approve more.`, "replace_stuck", sql);
    }
    return { replaced, stuck };
  });
}

/**
 * Publish atomically: verify each scheduled question is still approved (and
 * allowed), replace any that are not from the reserve, snapshot every field
 * players are judged on, then flip the status. After this the database
 * refuses changes to the snapshot.
 */
export async function publishChallenge(sql: Sql, challengeId: string, actor: string): Promise<ChallengeRow> {
  await lockSchedule(sql);
  const ch = await sql.one<ChallengeRow>("select * from daily_challenges where id = $1 for update", [challengeId]);
  if (!ch) throw new Error("challenge not found");
  if (ch.status === "published") return ch;

  // "for share" keeps an admin edit from landing between this approval check and the snapshot below.
  const slots = await sql.query<{ position: number; question_id: string; status: string; is_demo: boolean; answer: number; difficulty: PoolQuestion["difficulty"]; subjectKey: string } & TypedRow>(
    `select cq.position, cq.question_id, q.status, q.is_demo, q.answer, q.difficulty, q.prompt, q.category, q.subject_key as "subjectKey",
            q.scoring_type as "scoringType", q.unit, ${STORED_TYPE_SQL} as "storedType"
       from challenge_questions cq join questions q on q.id = cq.question_id
      where cq.challenge_id = $1 order by cq.position for share of q`,
    [challengeId],
  );
  const allowDemo = env.allowDemoContent;
  // Also check days booked before the all-time filter was introduced.
  const played = await scheduledFacts(sql, true);
  const bad = slots.filter((s) => {
    if (s.status !== "approved" || (s.is_demo && !allowDemo)) return true;
    const fact = { prompt: s.prompt, subject: s.subjectKey, answer: s.answer };
    if (played.match(fact)) return true;
    played.add(fact);
    return false;
  });
  const missingPositions = Array.from({ length: QUESTIONS_PER_DAY }, (_, i) => i + 1).filter(
    (p) => !slots.some((s) => s.position === p),
  );
  if (bad.length || missingPositions.length) {
    let pool = await eligiblePool(sql, allowDemo);
    const keep = slots.filter((s) => !bad.includes(s));
    const need: { position: number; difficulty: PoolQuestion["difficulty"]; old?: string }[] = [
      ...bad.map((b) => ({ position: b.position, difficulty: b.difficulty, old: b.question_id })),
      ...missingPositions.map((p) => ({ position: p, difficulty: "medium" as const })),
    ];
    const day: PoolQuestion[] = keep.map((k) => ({ id: k.question_id, prompt: k.prompt, category: k.category, difficulty: k.difficulty, subjectKey: k.subjectKey, type: typeOf(k) }));
    const nearby = await recentSubjects(sql, ch.challenge_date);
    let repeats = 0;
    for (const n of need) {
      let choice: PoolQuestion | null = null;
      while (pool.length && !choice) {
        const best = pickReplacement(pool, { difficulty: n.difficulty, day, nearby, date: ch.challenge_date, seed: `${ch.challenge_date}:${n.position}:${n.old ?? ""}` });
        // Last resort: a day with two similar questions beats no game at all (the admin is told).
        const pick = best ?? pool.find((q) => q.difficulty === n.difficulty) ?? pool[0];
        pool = pool.filter((q) => q.id !== pick.id);
        // Lock it too, and skip it if it stopped being approved since the pool was read.
        const live = await sql.one<{ status: string }>("select status from questions where id = $1 for share", [pick.id]);
        if (live?.status !== "approved") continue;
        choice = pick;
        if (!best) repeats++;
      }
      if (!choice) {
        await notifyAdmin("publish_failed", "error", `Could not publish ${ch.challenge_date}: no approved replacement question.`, `publish:${ch.challenge_date}`, sql);
        throw new Error("no replacement available");
      }
      if (n.old) await sql.query("delete from challenge_questions where challenge_id = $1 and position = $2", [challengeId, n.position]);
      day.push(choice);
      await sql.query(
        "insert into challenge_questions (challenge_id, position, question_id, replaced_question_id, replaced_at) values ($1, $2, $3, $4, $5)",
        [challengeId, n.position, choice.id, n.old ?? null, n.old ? now() : null],
      );
    }
    await notifyAdmin(
      "publish_replaced",
      "warning",
      `${ch.challenge_date}: ${need.length} scheduled question(s) were ineligible or repeated a fact and were replaced from the reserve.${repeats ? ` ${repeats} of them may repeat a subject from the same day: the reserve had nothing else.` : ""}`,
      undefined,
      sql,
    );
  }

  await sql.query(
    `update challenge_questions cq set
        prompt = q.prompt, answer = q.answer, unit = q.unit, category = q.category, difficulty = q.difficulty,
        scoring_type = q.scoring_type, tolerance = q.tolerance, allow_decimal = q.allow_decimal,
        allow_negative = q.allow_negative, explanation = q.explanation, source_url = q.source_url,
        source_title = q.source_title, reference_period = q.reference_period
       from questions q
      where q.id = cq.question_id and cq.challenge_id = $1`,
    [challengeId],
  );
  const demo = await sql.one<{ d: boolean }>(
    `select coalesce(bool_or(q.is_demo), false) as d from challenge_questions cq join questions q on q.id = cq.question_id where cq.challenge_id = $1`,
    [challengeId],
  );
  const published = await sql.one<ChallengeRow>(
    "update daily_challenges set is_demo = $2, status = 'published', published_at = $3 where id = $1 returning *",
    [challengeId, demo?.d ?? false, now()],
  );
  await audit(actor, "publish", "daily_challenge", challengeId, { date: ch.challenge_date }, sql);
  return published!;
}

/**
 * The challenge players can play for a date: published on demand. Only today
 * or earlier — future challenges are never exposed. If nothing is scheduled
 * for today, a set is assembled from the approved reserve (never from
 * unapproved content) and the admin is notified.
 */
export async function getPlayableChallenge(date: string): Promise<ChallengeRow | null> {
  if (date > today()) return null;
  const db = await getDb();
  const existing = await db.one<ChallengeRow>("select * from daily_challenges where challenge_date = $1", [date]);
  if (existing?.status === "published") return existing;
  // Past dates that were never published stay unplayable.
  if (date !== today()) return null;

  return db.tx(async (sql) => {
    await lockSchedule(sql);
    let ch = await sql.one<ChallengeRow>("select * from daily_challenges where challenge_date = $1", [date]);
    if (!ch) {
      ch = await scheduleDate(sql, date, { source: "reserve", actor: "system", emergency: true });
      if (!ch) {
        await notifyAdmin(
          "no_challenge",
          "error",
          `No challenge could be assembled for ${date}: not enough approved questions in the reserve.`,
          `no_challenge:${date}`,
          sql,
        );
        return null;
      }
      await notifyAdmin("reserve_used", "warning", `Nothing was scheduled for ${date}; it was assembled from the approved reserve.`, `reserve:${date}`, sql);
    }
    if (ch.status !== "published") {
      try {
        ch = await publishChallenge(sql, ch.id, "system");
      } catch {
        return null;
      }
    }
    return ch;
  });
}

/** Schedule every missing date in [from, from + days). */
export async function fillSchedule(
  from: string,
  days: number,
  actor: string,
  source: ChallengeRow["source"] = "manual",
): Promise<{ created: string[]; missing: string[] }> {
  const db = await getDb();
  const created: string[] = [];
  const missing: string[] = [];
  for (let i = 0; i < days; i++) {
    const date = addDays(from, i);
    const result = await db.tx(async (sql) => {
      const before = await sql.one("select 1 from daily_challenges where challenge_date = $1", [date]);
      if (before) return "exists" as const;
      const ch = await scheduleDate(sql, date, { source, actor });
      return ch ? ("created" as const) : ("missing" as const);
    });
    if (result === "created") created.push(date);
    if (result === "missing") missing.push(date);
  }
  return { created, missing };
}

export interface InventoryStatus {
  today: string;
  scheduledAheadDays: number;
  firstUnscheduledDate: string | null;
  unscheduledApproved: number;
  inventoryDays: number;
  reviewQueue: number;
  byCategory: Record<string, number>;
  byDifficulty: Record<string, number>;
}

export async function inventoryStatus(lookaheadDays = 60): Promise<InventoryStatus> {
  const db = await getDb();
  const t = today();
  const scheduled = new Set(
    (
      await db.query<{ d: string }>(
        "select challenge_date as d from daily_challenges where challenge_date >= $1 and challenge_date < $2",
        [t, addDays(t, lookaheadDays)],
      )
    ).map((r) => r.d),
  );
  let consecutive = 0;
  while (scheduled.has(addDays(t, consecutive))) consecutive++;
  const pool = await eligiblePool(db);
  const byCategory: Record<string, number> = {};
  const byDifficulty: Record<string, number> = {};
  for (const q of pool) {
    byCategory[q.category] = (byCategory[q.category] ?? 0) + 1;
    byDifficulty[q.difficulty] = (byDifficulty[q.difficulty] ?? 0) + 1;
  }
  const review = await db.one<{ n: number }>("select count(*)::int as n from questions where status = 'review'");
  return {
    today: t,
    scheduledAheadDays: consecutive,
    firstUnscheduledDate: addDays(t, consecutive),
    unscheduledApproved: pool.length,
    inventoryDays: scheduled.size + Math.floor(pool.length / QUESTIONS_PER_DAY),
    reviewQueue: review?.n ?? 0,
    byCategory,
    byDifficulty,
  };
}
