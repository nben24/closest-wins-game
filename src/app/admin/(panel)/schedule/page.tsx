import { fillScheduleAction, rebuildScheduleAction, scheduleOpAction, voidAction } from "@/app/admin/actions";
import { ActionForm } from "@/components/admin/ActionForm";
import { Badge, btnSm, Folded, inputCls, Notice, PageHeader, Panel } from "@/components/admin/ui";
import { formatValue } from "@/lib/format";
import { categoryLabel } from "@/lib/labels";
import { addDays, formatGameDate } from "@/lib/time";
import { listChallenges } from "@/lib/server/admin/ops";
import { eligiblePool, inventoryStatus, replaceRemovedScheduled, today } from "@/lib/server/challenges";
import { getDb } from "@/lib/db";
import type { ScoringType } from "@/lib/scoring";
import { TYPE_INFO } from "@/lib/question-types";

export default async function SchedulePage() {
  const t = today();
  // Questions rejected elsewhere (review page, SQL editor) are swapped out before showing the schedule.
  const swapped = await replaceRemovedScheduled("admin:schedule-page");
  const db = await getDb();
  const [past, upcoming, inv, pool] = await Promise.all([listChallenges(addDays(t, -7), 7), listChallenges(t, 35), inventoryStatus(), eligiblePool(db)]);
  const types = new Map(
    (await db.query<{ id: string; scoring_type: ScoringType }>("select id, scoring_type from questions")).map((r) => [r.id, r.scoring_type]),
  );
  return (
    <div className="space-y-6">
      <PageHeader title="Schedule">
        {inv.unscheduledApproved} approved questions are ready to schedule, about {Math.floor(inv.unscheduledApproved / 5)} days&apos; worth. Days run on New York time and
        lock when the first player arrives.
      </PageHeader>
      <Panel title="Fill empty days">
        <ActionForm action={fillScheduleAction} submitLabel="Fill empty days" submitClass="btn-primary">
          <div className="flex flex-wrap gap-3">
            <label className="text-sm font-semibold">From<input type="date" name="from" defaultValue={addDays(t, 1)} min={t} className={inputCls} /></label>
            <label className="text-sm font-semibold">Days<input type="number" name="days" defaultValue={14} min={1} max={60} className={inputCls} /></label>
          </div>
          <p className="mt-2 text-sm text-ink-soft">
            Picks 5 varied questions a day: different categories and question types, at most one hard one, and no similar subjects within 30 days.
          </p>
        </ActionForm>
      </Panel>
      <Folded title="Rebuild upcoming days">
        <ActionForm action={rebuildScheduleAction} submitLabel="Rebuild upcoming days" submitClass="btn-soft">
          <p className="text-sm text-ink-soft">
            Re-picks every scheduled day after today using the variety rules above. Today and past days are never touched. Any manual swaps on
            those days are replaced. If there aren&apos;t enough approved questions to rebuild all of them, nothing changes.
          </p>
          <label className="mt-2 flex items-center gap-2 text-sm"><input type="checkbox" name="confirm" /> Replace the upcoming schedule</label>
        </ActionForm>
      </Folded>

      {swapped.replaced > 0 && (
        <Notice tone="warning">
          Just replaced {swapped.replaced} rejected question{swapped.replaced === 1 ? "" : "s"} on upcoming days (marked below).
        </Notice>
      )}
      {swapped.stuck > 0 && (
        <Notice tone="error">
          {swapped.stuck} rejected question{swapped.stuck === 1 ? "" : "s"} couldn&apos;t be replaced: no approved questions left. Generate or approve more.
        </Notice>
      )}
      <h2 className="pt-2 font-display text-lg font-bold">Upcoming</h2>
      {upcoming.length === 0 && <p className="text-sm text-ink-soft">Nothing scheduled.</p>}
      {upcoming.map((c) => (
        <Panel
          key={c.id}
          title={<>{formatGameDate(c.date, { weekday: "long", month: "short", day: "numeric" })} <span className="font-normal text-ink-soft">#{c.number}</span></>}
          actions={
            <span className="flex items-center gap-2">
              <Badge>{c.status}</Badge> {c.isDemo && <Badge tone="demo">demo</Badge>} <span className="text-xs text-ink-soft">{c.source} · {c.attempts} started · {c.completed} done</span>
              {c.status === "scheduled" && c.date > t && (
                <form action={scheduleOpAction}><input type="hidden" name="op" value="unschedule" /><input type="hidden" name="challengeId" value={c.id} /><button className={btnSm}>Unschedule</button></form>
              )}
            </span>
          }
        >
          <ol className="space-y-2 text-sm">
            {c.questions.map((q) => (
              <li key={q.position} className="flex flex-col gap-2 border-t border-line pt-2 first:border-0 first:pt-0 sm:flex-row sm:items-center sm:justify-between">
                <span className="min-w-0 sm:flex-1">
                  <span className="font-semibold">{q.position}. {q.prompt}</span>
                  <span className="block text-xs text-ink-soft"><strong className="text-ink">{formatValue(q.answer, types.get(q.questionId) ?? "ratio")} {q.unit}</strong> · {categoryLabel(q.category)} · {q.difficulty} · {TYPE_INFO[q.type].label}</span>
                  {q.replaced && (
                    <span className="mt-1 block text-xs text-ink-soft">
                      <Badge tone="scheduled">↻ replaced</Badge> was: {q.replaced.prompt}
                    </span>
                  )}
                  {q.status !== "approved" && c.status === "scheduled" && <span className="ml-1"><Badge tone="warning">{`now ${q.status} — re-approve it, or it's swapped out when the day goes live`}</Badge></span>}
                  {q.voided && <span className="ml-1"><Badge tone="rejected">voided</Badge></span>}
                </span>
                {c.status === "scheduled" && pool.length > 0 && (
                  <form action={scheduleOpAction} className="flex gap-1">
                    <input type="hidden" name="op" value="swap" /><input type="hidden" name="challengeId" value={c.id} /><input type="hidden" name="position" value={q.position} />
                    <select name="questionId" className="min-h-9 w-0 flex-1 rounded-lg border border-line bg-white px-2 text-xs sm:w-40 sm:flex-none" aria-label={`Replacement for Q${q.position}`}>
                      {pool.slice(0, 200).map((p) => <option key={p.id} value={p.id}>[{p.difficulty}/{p.category}/{TYPE_INFO[p.type].label}] {p.prompt.slice(0, 60)}</option>)}
                    </select>
                    <button className={btnSm}>Swap</button>
                  </form>
                )}
              </li>
            ))}
          </ol>
          {c.status === "published" && <VoidForm challengeId={c.id} positions={c.questions.filter((q) => !q.voided).map((q) => q.position)} />}
        </Panel>
      ))}

      <h2 className="pt-2 font-display text-lg font-bold">Last 7 days</h2>
      {past.length === 0 && <p className="text-sm text-ink-soft">No games in the last 7 days.</p>}
      {past.map((c) => (
        <Panel key={c.id} title={<>{formatGameDate(c.date)} <span className="font-normal text-ink-soft">#{c.number}</span></>} actions={<span className="text-xs text-ink-soft">{c.attempts} started · {c.completed} done</span>}>
          <ol className="list-decimal pl-5 text-sm">{c.questions.map((q) => <li key={q.position}>{q.prompt} {q.voided && <Badge tone="rejected">voided</Badge>}</li>)}</ol>
          {c.status === "published" && <VoidForm challengeId={c.id} positions={c.questions.filter((q) => !q.voided).map((q) => q.position)} />}
        </Panel>
      ))}
    </div>
  );
}

function VoidForm({ challengeId, positions }: { challengeId: string; positions: number[] }) {
  if (!positions.length) return null;
  return (
    <details className="mt-3 rounded-lg bg-paper p-3 text-sm">
      <summary className="cursor-pointer font-semibold">Correct a mistake (void a question)</summary>
      <ActionForm action={voidAction} submitLabel="Void for everyone" submitClass="btn-primary">
        <input type="hidden" name="challengeId" value={challengeId} />
        <p className="mt-2 text-ink-soft">Published questions can&apos;t be edited. Voiding gives everyone 0 for it, removes it from totals and the daily max, and shows players your reason. This is logged.</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <select name="position" className="min-h-9 rounded-lg border border-line bg-white px-2 py-1">{positions.map((p) => <option key={p} value={p}>Q{p}</option>)}</select>
          <input name="reason" required maxLength={300} placeholder="Reason players will see" className="min-w-64 flex-1 min-h-9 rounded-lg border border-line bg-white px-2 py-1" />
        </div>
        <label className="mt-2 flex items-center gap-2"><input type="checkbox" name="confirm" /> I understand this changes every player&apos;s score for that day.</label>
      </ActionForm>
    </details>
  );
}
