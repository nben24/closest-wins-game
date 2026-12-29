import { afterEach, describe, expect, it, vi } from "vitest";
import { checkSource, excerptInText, htmlToText, passageInText, textMentionsNumber } from "@/lib/server/source-check";

vi.mock("node:dns/promises", () => ({ default: { lookup: async () => [{ address: "93.184.216.34" }] } }));

/** Found by either way of matching, as checkSource does. */
const found = (quote: string, page: string) => excerptInText(quote, page) || passageInText(quote, page);

describe("words and signs that change a number can't be dropped from a quote", () => {
  it.each(["- ", "− ", "−\u00a0", "−\u2009", "-\n\t"])("preserves a separated numeric minus %j", (sign) => {
    const quote = "The average winter temperature in this city is 20 degrees Celsius.";
    const page = quote.replace("20", `${sign}20`);
    expect(found(quote, page)).toBe(false);
    expect(found(page, page)).toBe(true);
    expect(found(quote.replace("20", "-20"), page)).toBe(true);
    expect(textMentionsNumber(page, 20)).toBe(false);
    expect(textMentionsNumber(page, -20)).toBe(true);
    expect(found("20 degrees was the lowest temperature on record", `${sign}20 degrees was the lowest temperature on record`)).toBe(false);
  });

  it.each([
    ["up to", "The famous old bridge tower rises 630 feet above the river", "The famous old bridge tower rises up to 630 feet above the river."],
    ["minus sign", "The lowest temperature ever recorded at the station was 40 degrees", "The lowest temperature ever recorded at the station was -40 degrees."],
    ["unicode minus", "The lowest temperature ever recorded at the station was 40 degrees", "The lowest temperature ever recorded at the station was −40 degrees."],
    ["the word minus", "The lowest temperature ever recorded at the station was 40 degrees", "The lowest temperature ever recorded at the station was minus 40 degrees."],
    ["nearly", "The famous old bridge tower rises 630 feet above the river", "The famous old bridge tower rises nearly 630 feet above the river."],
    ["at least", "The famous old bridge tower rises 630 feet above the river", "The famous old bridge tower rises at least 630 feet above the river."],
    ["maximum", "The famous old bridge tower has a height of 630 feet", "The famous old bridge tower has a maximum height of 630 feet."],
    ["million", "Every year the famous old tower is seen by 12 visitors from abroad", "Every year the famous old tower is seen by 12 million visitors from abroad."],
    ["percent sign", "In the survey the share of people who agreed was 40 overall", "In the survey the share of people who agreed was 40% overall."],
    ["a plus sign", "The famous old bridge tower rises 630 feet above the river", "The famous old bridge tower rises 630+ feet above the river."],
    ["a comparison sign", "The famous old bridge tower rises 630 feet above the river", "The famous old bridge tower rises <630 feet above the river."],
    ["the start of a range", "The famous old bridge tower rises 630 feet above the river", "The famous old bridge tower rises 600-630 feet above the river."],
    ["not", "The famous old bridge tower rises 630 feet above the river", "The famous old bridge tower never rises 630 feet above the river."],
  ])("%s, in the middle", (_what, quote, page) => {
    expect(found(quote, page)).toBe(false);
    expect(found(page, page)).toBe(true); // the full sentence is fine
  });

  it.each([
    ["up to", "630 feet above the river at its highest point", "The tower rises up to 630 feet above the river at its highest point."],
    ["a minus sign", "40 degrees was the lowest temperature on record", "In 1971, -40 degrees was the lowest temperature on record."],
    ["an encoded minus sign", "40 degrees was the lowest temperature on record", htmlToText("<p>In 1971, &minus;40 degrees was the lowest temperature on record.</p>").text],
    ["part of the number", "630 feet of cable were used for the old bridge", "In total 1,630 feet of cable were used for the old bridge."],
    ["decimals", "5 miles is the length of the whole old trail", "About 12.5 miles is the length of the whole old trail."],
    ["not", "true that the tower is 630 feet tall today", "It is not true that the tower is 630 feet tall today."],
  ])("%s, just before it starts", (_what, quote, page) => {
    expect(found(quote, page)).toBe(false);
  });

  it.each([
    ["million", "Last year the attendance at the festival was 12", "Last year the attendance at the festival was 12 million."],
    ["decimals", "The full length of the old trail in miles is 12", "The full length of the old trail in miles is 12.5 today."],
    ["or less", "Visitors must stay within a total of 630 feet", "Visitors must stay within a total of 630 feet or less."],
    ["below zero", "The lowest temperature at the station was 40 degrees", "The lowest temperature at the station was 40 degrees below zero."],
    ["the end of a range", "The height of the tower over the years was 630", "The height of the tower over the years was 630-700 feet."],
    ["part of a word", "The famous tower is as tall as 630 foot", "The famous tower is as tall as 630 footballers."],
  ])("%s, just after it ends", (_what, quote, page) => {
    expect(found(quote, page)).toBe(false);
  });

  it("can't be hidden behind an ellipsis, and fragments keep the page's order", () => {
    const page = "The famous old bridge tower rises up to 630 feet above the river at its peak. The lighthouse nearby is 90 feet tall today.";
    expect(found("The famous old bridge tower rises … 630 feet above the river at its peak", page)).toBe(false);
    expect(found("The famous old bridge tower … The lighthouse nearby is 90 feet tall today.", page)).toBe(true);
    expect(found("The lighthouse nearby is … The famous old bridge tower rises up to 630 feet", page)).toBe(false);
  });

  it("still accepts honest quotes", () => {
    const page = "About our city. The famous old bridge tower, opened in 1965, is also 1,630 feet tall — a national record. Over the years, 630 workers built the lovely tower by hand. It was -40 degrees that day.";
    expect(found("The famous old bridge tower, opened in 1965, is also 1,630 feet tall", page)).toBe(true);
    expect(found("The famous old bridge tower, opened 1965, is 1630 feet tall", page)).toBe(true);
    expect(found("630 workers built the lovely tower by hand.", page)).toBe(true);
    expect(found("In all 630 workers built the tower by hand here", page)).toBe(false); // added words
    expect(found("Over the years, 630 workers built the tower by hand", page)).toBe(true); // "lovely" is nowhere near the number
    expect(found("It was -40 degrees that day.", page)).toBe(true);
    // A second, clean occurrence is enough.
    expect(found("630 feet above the river at its peak", "It rises up to 630 feet above the river at its peak. Height: 630 feet above the river at its peak.")).toBe(true);
  });
});

describe("a number counts only with its own sign", () => {
  it.each([
    ["it was -40 degrees", 40, false],
    ["it was −40 degrees", 40, false],
    ["it was - 12.5 degrees", 12.5, false],
    ["it was − 12.5 degrees", -12.5, true],
    ["it was minus 40 degrees", 40, false],
    ["it was minus ten degrees", 10, false],
    ["it was -40 degrees", -40, true],
    ["it was minus 40 degrees", -40, true],
    ["282 feet below sea level", -282, true],
    ["40 percent of people live below the hill", -40, false],
    ["covid-19 spread", -19, false],
    ["from 1990-95", 95, true],
    ["from 1990 - 95", 95, true],
    ["from 1990 - 95", -95, false],
    ["the arch—630 feet tall", 630, true],
    ["-40 at night and 40 by day", 40, true],
  ])("%j has %i: %s", (text, n, expected) => {
    expect(textMentionsNumber(text, n)).toBe(expected);
  });
});

describe("the whole source check", () => {
  afterEach(() => vi.unstubAllGlobals());
  const page = (html: string) => vi.stubGlobal("fetch", async () => new Response(html, { headers: { "content-type": "text/html" } }));

  it("reports the reproduced cases as not found", async () => {
    page("<p>The famous old bridge tower rises <b>up to</b> 630 feet above the river.</p><p>The lowest temperature ever recorded at the station was &minus;40 degrees.</p>");
    const check = async (quote: string, n: number) => (await checkSource("https://example.org/x", quote, n)).status;
    expect(await check("The famous old bridge tower rises 630 feet above the river", 630)).toBe("excerpt_not_found");
    expect(await check("The lowest temperature ever recorded at the station was 40 degrees", 40)).toBe("excerpt_not_found");
    // An honest quote doesn't make the wrong sign right.
    expect(await check("The lowest temperature ever recorded at the station was -40 degrees", 40)).toBe("number_not_in_excerpt");
    expect(await check("The lowest temperature ever recorded at the station was -40 degrees", -40)).toBe("supported");
  });

  it("preserves a minus separated by HTML whitespace through the full source check", async () => {
    page("<p>The average winter temperature in this city is &minus;&nbsp;20 degrees Celsius.</p>");
    const positive = "The average winter temperature in this city is 20 degrees Celsius.";
    expect((await checkSource("https://example.org/x", positive, 20)).status).toBe("excerpt_not_found");
    const negative = positive.replace("20", "− 20");
    expect((await checkSource("https://example.org/x", negative, 20)).status).toBe("number_not_in_excerpt");
    expect((await checkSource("https://example.org/x", negative, -20)).status).toBe("supported");
  });
});
