import { CREATOR, SUPPORT_EMAIL } from "@/config/game";

/** How to reach whoever runs the game: email when one is configured, GitHub otherwise. */
export function ContactLink({ capitalized = false }: { capitalized?: boolean }) {
  const cls = "font-bold underline underline-offset-2";
  const verb = (s: string) => (capitalized ? s[0].toUpperCase() + s.slice(1) : s);
  return SUPPORT_EMAIL ? (
    <>
      {verb("email")} <a className={cls} href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>
    </>
  ) : (
    <>
      {verb("open")} <a className={cls} href={`${CREATOR.sourceUrl}/issues`} target="_blank" rel="noopener noreferrer">an issue on GitHub</a> (it&apos;s public, so leave out personal details)
    </>
  );
}
