import Link from "next/link";
import type { ReactNode } from "react";

/** Title row at the top of every admin page. */
export function PageHeader({ title, children, actions, back }: { title: ReactNode; children?: ReactNode; actions?: ReactNode; back?: { href: string; label: string } }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        {back && <Link href={back.href} className="mb-1 inline-block text-sm font-semibold text-ink-soft hover:text-ink">‹ {back.label}</Link>}
        <h1 className="font-display text-2xl font-bold tracking-tight sm:text-[1.75rem]">{title}</h1>
        {children && <div className="mt-1 max-w-2xl text-sm text-ink-soft">{children}</div>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 text-sm">{actions}</div>}
    </header>
  );
}

export function Panel({ title, description, children, actions }: { title?: ReactNode; description?: ReactNode; children?: ReactNode; actions?: ReactNode }) {
  return (
    <section className="rounded-xl border border-line bg-card p-4 shadow-[0_1px_2px_rgb(22_26_58/0.04)] sm:p-5">
      {(title || actions) && (
        <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
          <div>
            {title && <h2 className="font-display text-base font-bold">{title}</h2>}
            {description && <p className="mt-0.5 text-sm text-ink-soft">{description}</p>}
          </div>
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

/** A section that stays folded until it's needed. */
export function Folded({ title, children }: { title: ReactNode; children: ReactNode }) {
  return (
    <details className="group rounded-xl border border-line bg-card">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-xl px-4 py-3 text-sm font-semibold hover:bg-paper sm:px-5 [&::-webkit-details-marker]:hidden">
        {title}
        <span aria-hidden="true" className="text-ink-soft transition group-open:rotate-90">›</span>
      </summary>
      <div className="border-t border-line p-4 sm:p-5">{children}</div>
    </details>
  );
}

const TONE: Record<string, string> = {
  good: "bg-mint-soft text-mint",
  info: "bg-sky-soft text-sky",
  warning: "bg-sun-soft text-ink",
  error: "bg-coral-soft text-coral",
  neutral: "bg-plum-soft text-plum",
};
const STATUS: Record<string, { tone: keyof typeof TONE; label?: string }> = {
  approved: { tone: "good" },
  auto_passed: { tone: "good", label: "checks passed" },
  admin_verified: { tone: "good", label: "verified by you" },
  accepted: { tone: "good" },
  completed: { tone: "good" },
  published: { tone: "good", label: "live" },
  review: { tone: "info", label: "needs review" },
  scheduled: { tone: "info" },
  running: { tone: "info" },
  queued: { tone: "info" },
  proposed: { tone: "info", label: "waiting for checks" },
  held: { tone: "warning", label: "set aside" },
  needs_review: { tone: "warning", label: "checks unsure" },
  paused: { tone: "warning" },
  unverified: { tone: "neutral", label: "not checked" },
  ai: { tone: "neutral", label: "written by AI" },
  manual: { tone: "neutral", label: "added by hand" },
  rejected: { tone: "error" },
  failed: { tone: "error" },
  voided: { tone: "error" },
};

/** Status pill. Known statuses get their color and a plain-language label. */
export function Badge({ children, tone }: { children: ReactNode; tone?: string }) {
  const known = typeof children === "string" ? STATUS[children] : undefined;
  const cls = TONE[tone ?? ""] ?? TONE[STATUS[tone ?? ""]?.tone ?? known?.tone ?? "neutral"];
  return <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap ${cls}`}>{known?.label ?? children}</span>;
}

export function Notice({ tone = "info", children }: { tone?: "good" | "info" | "warning" | "error"; children: ReactNode }) {
  return <div className={`rounded-xl px-4 py-3 text-sm ${TONE[tone]}`}>{children}</div>;
}

export function Stat({ label, value, hint, href }: { label: string; value: ReactNode; hint?: ReactNode; href?: string }) {
  const body = (
    <>
      <p className="text-sm font-medium text-ink-soft">{label}</p>
      <p className="mt-1 font-display text-2xl font-bold tabular-nums">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-ink-soft">{hint}</p>}
    </>
  );
  const cls = "block rounded-xl border border-line bg-card p-4";
  return href ? <Link href={href} className={`${cls} transition hover:border-ink-soft`}>{body}</Link> : <div className={cls}>{body}</div>;
}

/** How much of a limit is used. */
export function Meter({ label, value, max, text }: { label: string; value: number; max: number; text: string }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 100;
  return (
    <div>
      <div className="flex justify-between gap-3 text-sm">
        <span className="text-ink-soft">{label}</span>
        <span className="font-semibold tabular-nums">{text}</span>
      </div>
      <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-plum-soft" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={Math.min(value, max)} aria-valuetext={text}>
        <div className={`h-full rounded-full ${pct >= 100 ? "bg-coral" : pct >= 80 ? "bg-sun" : "bg-mint"}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export const inputCls = "mt-1 w-full rounded-lg border border-line bg-white px-3 py-2 text-base font-normal shadow-[inset_0_1px_1px_rgb(22_26_58/0.03)] hover:border-ink-soft/50";
export const btnSm = "inline-flex min-h-9 items-center justify-center rounded-lg border border-line bg-card px-3 text-sm font-semibold text-ink hover:border-ink-soft hover:bg-paper";
/** Tab / segmented-control link. */
export const tabCls = (active: boolean) =>
  `inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 text-sm font-semibold whitespace-nowrap ${active ? "bg-primary text-primary-fg" : "text-ink-soft hover:bg-plum-soft hover:text-ink"}`;
