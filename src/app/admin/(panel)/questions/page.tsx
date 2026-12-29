import Link from "next/link";
import { bulkApproveAction } from "@/app/admin/actions";
import { ActionForm } from "@/components/admin/ActionForm";
import { SelectAll } from "@/components/admin/SelectAll";
import { Badge, btnSm, PageHeader, tabCls } from "@/components/admin/ui";
import { CATEGORIES, DIFFICULTIES } from "@/lib/content-checks";
import { formatValue } from "@/lib/format";
import { categoryLabel } from "@/lib/labels";
import { listQuestions, questionCounts } from "@/lib/server/admin/questions";
import { listJobs } from "@/lib/server/ai/pipeline";
import { batchId, formatGameDate, formatGameTime } from "@/lib/time";

const TABS: [string, string][] = [["", "All"], ["review", "Needs review"], ["approved", "Approved"], ["draft", "Drafts"], ["rejected", "Rejected"], ["archived", "Archived"]];
const ORIGIN: Record<string, string> = { ai: "AI", manual: "Added by hand", demo: "Demo" };
const PAGE = 50;

export default async function QuestionsPage(props: PageProps<"/admin/questions">) {
  const sp = await props.searchParams;
  const one = (k: string) => (typeof sp[k] === "string" && sp[k] ? (sp[k] as string) : undefined);
  const page = Math.max(0, Number(one("page") ?? 0) || 0);
  const filter = { q: one("q"), status: one("status"), category: one("category"), difficulty: one("difficulty"), provenance: one("provenance"), batch: one("batch") };
  const [{ rows, total }, jobs, counts] = await Promise.all([listQuestions({ ...filter, limit: PAGE, offset: page * PAGE }), listJobs(60), questionCounts()]);
  const all = Object.values(counts).reduce((a, b) => a + b, 0);
  const href = (over: Record<string, string | undefined>) => {
    const q = new URLSearchParams(Object.entries({ ...filter, ...over }).filter((e): e is [string, string] => Boolean(e[1])));
    return `/admin/questions${q.size ? `?${q}` : ""}`;
  };
  const sel = "min-h-9 rounded-lg border border-line bg-white px-2 text-sm";
  const filtered = Boolean(filter.q || filter.category || filter.difficulty || filter.provenance || filter.batch);
  const canApprove = rows.some((q) => q.status === "review" && !q.is_demo);

  const list = (
    <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-card">
      {canApprove && (
        <li className="flex items-center gap-3 bg-paper px-4 py-2 text-sm text-ink-soft">
          <SelectAll /> Select all waiting for review
        </li>
      )}
      {rows.map((q) => (
        <li key={q.id} className="flex items-start gap-3 px-4 py-3">
          {canApprove && (
            <span className="w-[1.05rem] flex-none pt-0.5">
              {q.status === "review" && !q.is_demo && <input type="checkbox" name="ids" value={q.id} aria-label={`Select ${q.prompt}`} />}
            </span>
          )}
          <div className="min-w-0 flex-1">
            <Link className="font-semibold hover:underline" href={`/admin/questions/${q.id}`}>{q.prompt}</Link>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-soft">
              <Badge>{q.status}</Badge>
              {!q.is_demo && <Badge>{q.verification_status}</Badge>}
              <span>{categoryLabel(q.category)}, {q.difficulty}</span>
              <span>· {ORIGIN[q.is_demo ? "demo" : q.provenance] ?? q.provenance}, {formatGameTime(q.created_at)}</span>
              {q.generation_job_id && <span>· batch <Link className="font-mono underline" href={href({ batch: q.generation_job_id })} title="Show only this batch">{batchId(q.generation_job_id)}</Link></span>}
              {q.used_on && <span>· played {formatGameDate(q.used_on)}</span>}
            </p>
          </div>
          <p className="max-w-32 flex-none text-right text-sm font-semibold tabular-nums sm:max-w-none">{formatValue(q.answer, q.scoring_type)} <span className="font-normal text-ink-soft">{q.unit}</span></p>
        </li>
      ))}
      {rows.length === 0 && <li className="px-4 py-10 text-center text-sm text-ink-soft">{filter.status === "review" && !filtered ? "Nothing is waiting for review." : "No questions match."}</li>}
    </ul>
  );

  return (
    <div className="space-y-4">
      <PageHeader title="Question bank" actions={<><Link href="/admin/questions/new" className="btn-soft">Add by hand</Link><Link href="/admin/generate" className="btn-primary">Generate</Link></>} />
      <nav aria-label="Status" className="-mx-4 flex gap-1 overflow-x-auto px-4 sm:mx-0 sm:px-0">
        {TABS.map(([k, label]) => (
          <Link key={k} href={href({ status: k || undefined })} className={tabCls((filter.status ?? "") === k)} aria-current={(filter.status ?? "") === k ? "page" : undefined}>
            {label} <span className="font-normal tabular-nums opacity-80">{k ? (counts[k] ?? 0) : all}</span>
          </Link>
        ))}
      </nav>
      <form className="flex flex-wrap gap-2" role="search">
        {filter.status && <input type="hidden" name="status" value={filter.status} />}
        <input name="q" type="search" defaultValue={filter.q} placeholder="Search questions" aria-label="Search questions" className={`${sel} min-w-48 flex-1 px-3`} />
        <select name="category" defaultValue={filter.category ?? ""} className={sel} aria-label="Category">
          <option value="">Any category</option>
          {CATEGORIES.map((s) => <option key={s} value={s}>{categoryLabel(s)}</option>)}
        </select>
        <select name="difficulty" defaultValue={filter.difficulty ?? ""} className={sel} aria-label="Difficulty">
          <option value="">Any difficulty</option>
          {DIFFICULTIES.map((s) => <option key={s}>{s}</option>)}
        </select>
        <select name="provenance" defaultValue={filter.provenance ?? ""} className={sel} aria-label="Origin">
          <option value="">Any origin</option>
          {Object.entries(ORIGIN).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select name="batch" defaultValue={filter.batch ?? ""} className={`${sel} max-w-44`} aria-label="Batch">
          <option value="">Any batch</option>
          {jobs.map((j) => (
            <option key={j.id} value={j.id}>{batchId(j.id)} · {formatGameTime(j.created_at)} · {j.target_count} asked{j.trigger === "auto" ? " · automatic" : ""}</option>
          ))}
        </select>
        <button className={btnSm}>Filter</button>
        {filtered && <Link href={href({ q: undefined, category: undefined, difficulty: undefined, provenance: undefined, batch: undefined })} className="self-center px-1 text-sm font-semibold text-ink-soft hover:text-ink">Clear</Link>}
      </form>

      {canApprove ? (
        <ActionForm action={bulkApproveAction} submitLabel="Approve selected" submitClass="btn-primary">
          {list}
          <div className="mt-3 space-y-1.5 text-sm">
            <label className="flex items-start gap-2"><input type="checkbox" name="confirmedSource" className="mt-0.5" /> I opened the source for each selected question and it supports the exact wording, number, unit and period.</label>
            <label className="flex items-start gap-2"><input type="checkbox" name="acknowledgeWarnings" className="mt-0.5" /> I reviewed each question&apos;s warnings.</label>
          </div>
        </ActionForm>
      ) : (
        list
      )}
      {total > PAGE && (
        <div className="flex items-center gap-2 text-sm text-ink-soft">
          {page > 0 && <Link className={btnSm} href={href({ page: String(page - 1) })}>‹ Previous</Link>}
          <span className="tabular-nums">{page * PAGE + 1}–{Math.min(total, (page + 1) * PAGE)} of {total}</span>
          {(page + 1) * PAGE < total && <Link className={btnSm} href={href({ page: String(page + 1) })}>Next ›</Link>}
        </div>
      )}
    </div>
  );
}
