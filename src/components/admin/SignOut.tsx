"use client";

import { useRouter } from "next/navigation";
import { api } from "@/lib/client/api";
import { supabaseBrowser, supabaseConfigured } from "@/lib/supabase/browser";

export function SignOutButton() {
  const router = useRouter();
  return (
    <button
      type="button"
      className="mt-1 font-semibold text-white underline-offset-4 hover:underline"
      onClick={async () => {
        if (supabaseConfigured) await supabaseBrowser()!.auth.signOut();
        await api("/api/admin/logout", { method: "POST", body: {} }).catch(() => {});
        router.push("/admin/login");
        router.refresh();
      }}
    >
      Sign out
    </button>
  );
}
