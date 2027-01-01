"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { IdentityPicker, Onboarding } from "@/components/Onboarding";
import { Shell, Spinner } from "@/components/Shell";
import { setSoundEnabled, soundEnabled } from "@/lib/client/sound";
import { useSession } from "@/lib/client/session";

export default function ProfilePage() {
  const router = useRouter();
  const { status, me, setMe, deleteAccount } = useSession();
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [sound, setSound] = useState(false);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read local preference
    setSound(soundEnabled());
  }, []);
  if (status === "loading") return <Shell><Spinner /></Shell>;
  if (!me) return <Shell hideNav><Onboarding /></Shell>;
  const remove = async () => {
    if (!confirm(`Delete ${me.name}? Your scores, history and groups will be gone for good. This can't be undone.`)) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteAccount();
      router.push("/");
    } catch (e) {
      setDeleteError(e instanceof Error ? e.message : "Something went wrong.");
      setDeleting(false);
    }
  };
  return (
    <Shell>
      <div className="space-y-6">
        <h1 className="font-display text-3xl font-extrabold">Your player</h1>
        <IdentityPicker
          key={me.id}
          initial={me}
          cta="Save changes"
          onDone={(m) => {
            setMe(m);
            setSaved(true);
          }}
        />
        {saved && <p role="status" className="text-center font-semibold text-mint">Saved!</p>}

        <section className="card space-y-3 p-5">
          <h2 className="font-display text-xl font-extrabold">Settings</h2>
          <label className="flex min-h-12 items-center justify-between gap-3 text-lg font-semibold">
            Sound effects
            <input
              type="checkbox"
              className="h-7 w-7 accent-coral"
              checked={sound}
              onChange={(e) => {
                setSound(e.target.checked);
                setSoundEnabled(e.target.checked);
              }}
            />
          </label>
        </section>

        <section className="card space-y-2 p-5 text-base">
          <h2 className="font-display text-xl font-extrabold">About your guest account</h2>
          <p>You play as a guest — no email, no password. Your scores and groups are tied to <strong>this browser</strong>.</p>
          <p className="text-ink-soft">
            If you clear this site&apos;s data, use private browsing, or switch devices, you&apos;ll start fresh as a new player.
          </p>
          <p className="flex flex-wrap">
            <Link href="/about" className="btn-ghost -ml-3">How it works</Link>
            <Link href="/privacy" className="btn-ghost">Privacy</Link>
            <Link href="/support" className="btn-ghost">Support</Link>
          </p>
        </section>

        <section className="card space-y-2 p-5 text-base">
          <h2 className="font-display text-xl font-extrabold">Delete my account</h2>
          <p className="text-ink-soft">Permanently removes your player, scores, history and group memberships. Groups you own pass to another member.</p>
          {deleteError && <p role="alert" className="font-semibold text-coral">{deleteError}</p>}
          <button type="button" className="btn-soft w-full text-coral" disabled={deleting} onClick={remove}>
            {deleting ? "Deleting…" : "Delete my account"}
          </button>
        </section>
      </div>
    </Shell>
  );
}
