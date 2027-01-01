import type { Metadata } from "next";
import Link from "next/link";
import { ContactLink } from "@/components/ContactLink";
import { Shell } from "@/components/Shell";
import { GAME_TITLE } from "@/config/game";

export const metadata: Metadata = { title: "Support" };

const link = "font-bold underline underline-offset-2";

const faqs = [
  { q: "When do new questions come out?", a: "Every day at midnight Eastern Time. Everyone gets the same five." },
  { q: "Can I play a day again?", a: "No. Each question counts once, and the timer keeps running if you leave in the middle." },
  { q: "Can I move my player to another phone or browser?", a: "Not yet. Your player belongs to the browser or phone you started on." },
  { q: "I think an answer is wrong.", a: "Finish the day on the website, then report the problem under that question in your results. If we got it wrong, we remove the question from everyone's score." },
  { q: "How do I join a group?", a: "Open Groups and enter the 8-character invite code, or open the invite link you were sent." },
];

export default function SupportPage() {
  return (
    <Shell>
      <article className="space-y-5 text-lg leading-relaxed">
        <h1 className="font-display text-3xl font-extrabold">{GAME_TITLE} support</h1>
        <section className="card space-y-2 p-5">
          <h2 className="font-display text-xl font-extrabold">Contact us</h2>
          <p>Something broken, or a question we don&apos;t answer here? <ContactLink capitalized />.</p>
        </section>
        {faqs.map((f) => (
          <section key={f.q} className="card space-y-1 p-5">
            <h2 className="font-display text-xl font-extrabold">{f.q}</h2>
            <p>{f.a}</p>
          </section>
        ))}
        <section className="card space-y-1 p-5">
          <h2 className="font-display text-xl font-extrabold">How do I delete my account?</h2>
          <p>
            Open <Link href="/profile" className={link}>your player</Link> on the website, or tap your name in the app, then choose{" "}
            <strong>Delete my account</strong>. This is permanent.
          </p>
        </section>
        <p className="text-center text-base"><Link href="/about" className={link}>How scoring works</Link> · <Link href="/privacy" className={link}>Privacy policy</Link></p>
      </article>
    </Shell>
  );
}
