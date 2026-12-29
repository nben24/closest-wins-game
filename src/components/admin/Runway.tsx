import { addDays, formatGameDate } from "@/lib/time";

/**
 * How far the questions reach, drawn as the game's number line: solid days are
 * scheduled, hatched days can be filled from the approved bank, and the needle
 * marks where the questions run out.
 */
export function Runway({ start, scheduled, reserveDays, refillAt, days = 14 }: { start: string; scheduled: string[]; reserveDays: number; refillAt: number; days?: number }) {
  const booked = new Set(scheduled);
  let reserve = reserveDays;
  const cells = Array.from({ length: days }, (_, i) => {
    const date = addDays(start, i);
    if (booked.has(date)) return { date, kind: "scheduled" as const };
    if (reserve > 0) {
      reserve--;
      return { date, kind: "reserve" as const };
    }
    return { date, kind: "empty" as const };
  });
  const firstEmpty = cells.findIndex((c) => c.kind === "empty");
  const end = firstEmpty === -1 ? days : firstEmpty;
  const words = { scheduled: "scheduled", reserve: "can be filled from the bank", empty: "no questions yet" };
  return (
    <figure>
      <div className="relative pt-7">
        <div className="absolute top-0 -translate-x-1/2 text-center" style={{ left: `clamp(2.5rem, ${(end / days) * 100}%, calc(100% - 2.5rem))` }}>
          <span className={`rounded-md px-2 py-0.5 text-xs font-bold whitespace-nowrap ${end < refillAt ? "bg-coral text-white" : "bg-sun text-ink"}`}>{firstEmpty === -1 ? `${days}+ days` : end === 0 ? "Empty" : `${end} day${end === 1 ? "" : "s"}`}</span>
        </div>
        <ol className="flex gap-1" aria-label={`Next ${days} days`}>
          {cells.map((c, i) => (
            <li key={c.date} className="min-w-0 flex-1" title={`${formatGameDate(c.date, { weekday: "short", month: "short", day: "numeric" })}: ${words[c.kind]}`}>
              <span
                className={`block h-7 rounded ${c.kind === "scheduled" ? "bg-mint" : c.kind === "reserve" ? "bg-mint-soft ring-1 ring-mint/40 ring-inset" : "bg-plum-soft"} ${i === end && end > 0 ? "border-l-4 border-sun" : ""}`}
              />
              <span className="sr-only">{formatGameDate(c.date)}: {words[c.kind]}</span>
              <span aria-hidden="true" className={`mt-1 block text-center text-[0.6875rem] text-ink-soft tabular-nums ${i % 2 ? "max-sm:invisible" : ""}`}>{i === 0 ? "Today" : Number(c.date.slice(8))}</span>
            </li>
          ))}
        </ol>
      </div>
      <figcaption className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-soft">
        <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm bg-mint" /> Scheduled</span>
        <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm bg-mint-soft ring-1 ring-mint/40 ring-inset" /> Can be filled from the bank</span>
        <span className="flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm bg-plum-soft" /> No questions yet</span>
      </figcaption>
    </figure>
  );
}
