import type { Metadata } from "next";
import Link from "next/link";
import { ContactLink } from "@/components/ContactLink";
import { Shell } from "@/components/Shell";
import { CREATOR, GAME_TITLE } from "@/config/game";

export const metadata: Metadata = { title: "Privacy policy" };

const h2 = "font-display text-xl font-extrabold";

export default function PrivacyPage() {
  return (
    <Shell>
      <article className="space-y-5 text-lg leading-relaxed">
        <header>
          <h1 className="font-display text-3xl font-extrabold">Privacy policy</h1>
          <p className="text-base text-ink-soft">For the {GAME_TITLE} website and iPhone app. Last updated December 31, 2026.</p>
        </header>
        <section className="card space-y-2 p-5">
          <h2 className={h2}>The short version</h2>
          <p>You play as a guest. We don&apos;t ask for your name, email, phone number, birthday or location. There are no ads and no tracking, and we don&apos;t sell your data.</p>
        </section>
        <section className="card space-y-2 p-5">
          <h2 className={h2}>What we store</h2>
          <ul className="list-disc space-y-1 pl-5">
            <li>A random ID that keeps you signed in, and when you first and last played.</li>
            <li>The avatar and nickname you pick from our lists.</li>
            <li>Your guesses, when you made them, and your scores.</li>
            <li>The groups you&apos;re in.</li>
            <li>Thumbs up or down on questions, and the text of any problem you report. Please don&apos;t put personal details in a report.</li>
            <li>A scrambled form of your IP address, kept for a few days to block abuse.</li>
          </ul>
          <p>Your browser or phone also keeps your sign-in, what you were typing and your sound setting.</p>
        </section>
        <section className="card space-y-2 p-5">
          <h2 className={h2}>What other players see</h2>
          <p>
            Your nickname, avatar, scores and rank appear on public leaderboards and in your groups. After people finish a day, they can see the guesses of
            others in their groups, and the closest guesses from everyone. Problem reports are only seen by the person who runs the game.
          </p>
        </section>
        <section className="card space-y-2 p-5">
          <h2 className={h2}>Who helps us run it</h2>
          <p>
            Supabase stores the game&apos;s data and handles guest sign-in. Vercel hosts the website. Like most internet services, they process technical
            details such as your IP address and device type to run and protect their service.
          </p>
          <p>We use Anthropic&apos;s Claude to help write questions. It sees average scores and votes for past questions, never who played.</p>
        </section>
        <section className="card space-y-2 p-5">
          <h2 className={h2}>Keeping and deleting your data</h2>
          <p>
            We keep your game history until you delete it. To delete your account, open <Link href="/profile" className="font-bold underline underline-offset-2">your player</Link> on
            the website, or tap your name in the app, and choose <strong>Delete my account</strong>. Your player, guesses, scores, group memberships and
            feedback are deleted right away. Short-lived logs and backups kept by our providers expire on their own schedule.
          </p>
          <p>If you clear your browser or lose your phone first, we can&apos;t tell which guest was you, so delete your account before you switch.</p>
        </section>
        <section className="card space-y-2 p-5">
          <h2 className={h2}>Children</h2>
          <p>The game is suitable for families. It never asks for personal information, nicknames come from a fixed list, and there is no chat.</p>
        </section>
        <section className="card space-y-2 p-5">
          <h2 className={h2}>Questions and changes</h2>
          <p>{GAME_TITLE} is run by @{CREATOR.handle}. For anything about privacy, <ContactLink />. If this policy changes, we&apos;ll update this page and its date.</p>
        </section>
      </article>
    </Shell>
  );
}
