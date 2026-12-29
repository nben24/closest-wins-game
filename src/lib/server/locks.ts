import "server-only";
import type { Sql } from "@/lib/db";

/**
 * Transaction-scoped locks for "check, then write" steps that must not
 * interleave. Released automatically at commit/rollback. Take the lock before
 * locking or reading any row the check depends on, so lock order is always the
 * same and the check sees everything already committed.
 */

/** Anything that assigns questions to days: a question may only ever be used once. */
export async function lockSchedule(sql: Sql): Promise<void> {
  await sql.query("select pg_advisory_xact_lock(hashtext('closest-wins:schedule'))");
}

/** Setting money aside for AI calls: the monthly limit is shared by every batch. */
export async function lockAiBudget(sql: Sql): Promise<void> {
  await sql.query("select pg_advisory_xact_lock(hashtext('closest-wins:ai-budget'))");
}

/** Anything that adds or approves bank questions after a duplicate check. */
export async function lockQuestionBank(sql: Sql): Promise<void> {
  await sql.query("select pg_advisory_xact_lock(hashtext('closest-wins:question-bank'))");
}
