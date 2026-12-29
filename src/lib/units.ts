/**
 * Unit comparison for fact-checking (pure). "88 miles" and "88 km" have the
 * same number but aren't the same fact, so matching numbers aren't enough.
 */

const UNITS: Record<string, { kind: string; words: RegExp }> = {
  mph: { kind: "speed", words: /\b(mph|miles per hour|miles an hour)\b/ },
  kmh: { kind: "speed", words: /\b(km\/h|kph|kmh|kilomet(?:er|re)s per hour)\b/ },
  mile: { kind: "length", words: /\b(miles?|mi)\b/ },
  yard: { kind: "length", words: /\b(yards?|yds?)\b/ },
  foot: { kind: "length", words: /\b(feet|foot|ft)\b/ },
  inch: { kind: "length", words: /\b(inch(?:es)?)\b/ },
  kilometer: { kind: "length", words: /\b(kilomet(?:er|re)s?|km)\b/ },
  meter: { kind: "length", words: /\b(met(?:er|re)s?)\b/ },
  centimeter: { kind: "length", words: /\b(centimet(?:er|re)s?|cm)\b/ },
  millimeter: { kind: "length", words: /\b(millimet(?:er|re)s?|mm)\b/ },
  pound: { kind: "weight", words: /\b(pounds?|lbs?)\b/ },
  ton: { kind: "weight", words: /\b(tons?|tonnes?)\b/ },
  kilogram: { kind: "weight", words: /\b(kilograms?|kilos?|kg)\b/ },
  gram: { kind: "weight", words: /\b(grams?)\b/ },
  milligram: { kind: "weight", words: /\b(milligrams?|mg)\b/ },
  second: { kind: "time", words: /\b(seconds?|secs?)\b/ },
  minute: { kind: "time", words: /\b(minutes?|mins?)\b/ },
  hour: { kind: "time", words: /\b(hours?|hrs?)\b/ },
  day: { kind: "time", words: /\b(days?)\b/ },
  week: { kind: "time", words: /\b(weeks?)\b/ },
  month: { kind: "time", words: /\b(months?)\b/ },
  year: { kind: "time", words: /\b(years?|yrs?)\b/ },
  fahrenheit: { kind: "temperature", words: /(\bfahrenheit\b|°\s*f\b)/ },
  celsius: { kind: "temperature", words: /(\bcelsius\b|\bcentigrade\b|°\s*c\b)/ },
  gallon: { kind: "volume", words: /\b(gallons?|gal)\b/ },
  quart: { kind: "volume", words: /\b(quarts?)\b/ },
  pint: { kind: "volume", words: /\b(pints?)\b/ },
  cup: { kind: "volume", words: /\b(cups?)\b/ },
  liter: { kind: "volume", words: /\b(lit(?:er|re)s?)\b/ },
  milliliter: { kind: "volume", words: /\b(millilit(?:er|re)s?|ml)\b/ },
  dollar: { kind: "money", words: /(\b(dollars?|usd)\b|\$)/ },
  cent: { kind: "money", words: /(\bcents?\b|¢)/ },
};

/** The one measuring unit a label names, or null when it names none or several ("2 hours 4 minutes"). */
function measuringUnit(label: string | null | undefined): string | null {
  // "beats per minute" counts beats, not minutes; speeds are matched as a whole first.
  const t = String(label ?? "").toLowerCase();
  for (const u of ["mph", "kmh"]) if (UNITS[u].words.test(t)) return u;
  const head = t.replace(/\b(per|a|an|each)\b.*$/, "");
  const found = Object.keys(UNITS).filter((u) => UNITS[u].words.test(head));
  return found.length === 1 ? found[0] : null;
}

/** True when both labels name a measuring unit of the same kind and they differ (miles vs. km). */
export function unitsConflict(a: string | null | undefined, b: string | null | undefined): boolean {
  const [x, y] = [measuringUnit(a), measuringUnit(b)];
  return Boolean(x && y && x !== y && UNITS[x].kind === UNITS[y].kind);
}
