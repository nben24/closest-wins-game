import type { Metadata } from "next";
import { GAME_TITLE } from "@/config/game";
import { AdminNav } from "@/components/admin/AdminNav";
import { SignOutButton } from "@/components/admin/SignOut";
import { requireAdminPage } from "@/lib/server/admin/auth";
import { questionCounts } from "@/lib/server/admin/questions";

export const metadata: Metadata = { title: "Admin", robots: { index: false, follow: false } };

export default async function AdminLayout({ children }: LayoutProps<"/admin">) {
  const admin = await requireAdminPage();
  const counts = await questionCounts();
  return (
    <div className="theme-admin text-base">
      <AdminNav
        title={GAME_TITLE}
        reviewCount={counts.review ?? 0}
        footer={
          <div className="flex items-center justify-between gap-2 lg:block">
            <p className="truncate" title={admin.email ?? undefined}>{admin.email}</p>
            <SignOutButton />
          </div>
        }
      />
      <main className="lg:pl-60">
        <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">{children}</div>
      </main>
    </div>
  );
}
