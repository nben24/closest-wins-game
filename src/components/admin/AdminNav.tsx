"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import { LogoMark } from "@/components/Logo";

const icon = (d: string) => (
  <svg viewBox="0 0 24 24" className="h-5 w-5 flex-none" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={d} />
  </svg>
);

interface Item {
  href: string;
  label: string;
  icon: ReactNode;
  /** Other paths that belong to this section. */
  also?: string;
}

const GROUPS: { label: string | null; items: Item[] }[] = [
  { label: null, items: [{ href: "/admin", label: "Dashboard", icon: icon("M4 13h6V4H4zM14 20h6V4h-6zM4 20h6v-3H4z") }] },
  {
    label: "Questions",
    items: [
      { href: "/admin/questions", label: "Question bank", icon: icon("M5 4h14v16H5zM9 9h6M9 13h6M9 17h3") },
      { href: "/admin/generate", label: "Generate", icon: icon("M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM19 16v4M17 18h4"), also: "/admin/jobs" },
      { href: "/admin/schedule", label: "Schedule", icon: icon("M4 6h16v14H4zM4 10h16M8 3v4M16 3v4") },
    ],
  },
  {
    label: "Players",
    items: [
      { href: "/admin/leaderboard", label: "Leaderboard", icon: icon("M5 20v-7h4v7M10 20V5h4v15M15 20v-10h4v10") },
      { href: "/admin/answers", label: "Answers", icon: icon("M4 5h16v11H9l-5 4zM8 9h8M8 12h5") },
    ],
  },
  { label: null, items: [{ href: "/admin/settings", label: "Settings", icon: icon("M4 7h9M17 7h3M4 17h3M11 17h9M13 7a2 2 0 1 0 4 0a2 2 0 1 0-4 0M7 17a2 2 0 1 0 4 0a2 2 0 1 0-4 0") }] },
];

export function AdminNav({ title, reviewCount, footer }: { title: string; reviewCount: number; footer: ReactNode }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const active = (i: Item) => (i.href === "/admin" ? path === "/admin" : path.startsWith(i.href) || Boolean(i.also && path.startsWith(i.also)));
  return (
    <aside className="z-20 bg-[#12153d] text-white max-lg:sticky max-lg:top-0 lg:fixed lg:inset-y-0 lg:left-0 lg:flex lg:w-60 lg:flex-col">
      <div className="flex items-center justify-between px-4 py-3 lg:px-5 lg:py-5">
        <Link href="/admin" onClick={() => setOpen(false)} className="flex items-center gap-2.5 font-bold">
          <LogoMark className="h-8 w-8" />
          <span className="leading-tight">{title}<span className="block text-xs font-medium text-[#b9bfe8]">Admin</span></span>
        </Link>
        <button type="button" className="rounded-lg border border-white/25 px-3 py-1.5 text-sm font-semibold lg:hidden" aria-expanded={open} aria-controls="admin-menu" onClick={() => setOpen((o) => !o)}>
          {open ? "Close" : "Menu"}
        </button>
      </div>
      <div id="admin-menu" className={`${open ? "flex" : "hidden"} max-h-[calc(100dvh-4rem)] flex-1 flex-col overflow-y-auto px-3 pb-4 lg:flex lg:max-h-none`}>
        <nav aria-label="Admin" className="space-y-5">
          {GROUPS.map((g, i) => (
            <div key={i}>
              {g.label && <p className="mb-1 px-3 text-xs font-semibold text-[#9aa1d6]">{g.label}</p>}
              <ul className="space-y-0.5">
                {g.items.map((it) => {
                  const on = active(it);
                  return (
                    <li key={it.href}>
                      <Link
                        href={it.href}
                        aria-current={on ? "page" : undefined}
                        onClick={() => setOpen(false)}
                        className={`flex min-h-10 items-center gap-3 rounded-lg px-3 text-[0.9375rem] font-medium ${on ? "bg-white/12 text-white" : "text-[#cdd1f2] hover:bg-white/8 hover:text-white"}`}
                      >
                        <span className={on ? "text-[#ffd23f]" : ""}>{it.icon}</span>
                        {it.label}
                        {it.href === "/admin/questions" && reviewCount > 0 && (
                          <span className="ml-auto rounded-full bg-[#ffd23f] px-2 text-xs leading-5 font-bold text-[#12153d] tabular-nums" title={`${reviewCount} waiting for review`}>
                            {reviewCount}
                          </span>
                        )}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>
        <div className="on-stage mt-6 border-t border-white/15 px-3 pt-4 text-sm text-[#cdd1f2] lg:mt-auto">{footer}</div>
      </div>
    </aside>
  );
}
