import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@/lib/db";
import { deleteAccount } from "@/lib/server/account";
import { reportProblem } from "@/lib/server/feedback";
import { createGroup, groupDetail, joinGroup, listMyGroups, removeMember } from "@/lib/server/groups";
import { beginRound, getPlayState, submitRound } from "@/lib/server/play";
import { fakeClock, freshDb, makePlayer, resetClock } from "./support/db";

let db: Db;
let clock: ReturnType<typeof fakeClock>;
const DATE = "2026-11-11";
beforeEach(async () => {
  clock = fakeClock(`${DATE}T20:00:00Z`);
  db = await freshDb();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  resetClock();
  await db.close();
});

async function identityOf(playerId: string, isAnonymous = true) {
  const r = await db.one<{ auth_user_id: string }>("select auth_user_id from players where id = $1", [playerId]);
  return { authUserId: r!.auth_user_id, isAnonymous, email: null };
}

async function playAll(player: string) {
  const s = await getPlayState(player);
  for (let p = 1; p <= 5; p++) {
    await beginRound(player, s.challenge!.id, p);
    clock.advance(5000);
    await submitRound(player, s.challenge!.id, p, "5", `g${p}`);
  }
}

const count = async (sql: string, params: unknown[] = []) => (await db.one<{ n: number }>(`select count(*)::int as n from ${sql}`, params))!.n;

describe("deleting an account", () => {
  it("removes everything about the player and nothing about anyone else", async () => {
    const [a, b, c] = [await makePlayer(db), await makePlayer(db), await makePlayer(db)];
    const owned = await createGroup(a, "Lucky", "Guessers");
    const alone = await createGroup(a, "Jolly", "Otters");
    const code = (await groupDetail(a, owned.id, DATE)).inviteCode;
    await joinGroup(b, code);
    await joinGroup(c, code);
    await removeMember(a, owned.id, c);
    await playAll(a);
    await playAll(b);
    await reportProblem(a, DATE, 1, "Looks off");
    const identity = await identityOf(a);

    await deleteAccount(identity);

    for (const t of ["attempts", "group_members", "question_feedback", "prize_codes"]) expect(await count(`${t} where player_id = $1`, [a]), t).toBe(0);
    expect(await count("players where id = $1", [a])).toBe(0);
    expect(await count("audit_log where actor like 'player:%'")).toBe(0);
    expect(await count("groups where id = $1", [alone.id])).toBe(0);
    // The shared group lives on with a new owner, and b's game is untouched.
    expect(await groupDetail(b, owned.id, DATE)).toMatchObject({ isOwner: true, members: [{ playerId: b, role: "owner" }] });
    expect(await listMyGroups(b)).toHaveLength(1);
    expect(await count("rounds")).toBe(5);

    await deleteAccount(identity); // repeating it is harmless
    expect(await count("players")).toBe(2);
  });

  it("also removes a guest's sign-in record, but never an administrator's", async () => {
    await db.exec("create schema auth; create table auth.users (id uuid primary key, is_anonymous boolean not null)");
    const [guest, admin] = [await identityOf(await makePlayer(db)), await identityOf(await makePlayer(db), false)];
    await db.query("insert into auth.users values ($1, true), ($2, false)", [guest.authUserId, admin.authUserId]);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:1");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
    await deleteAccount(guest);
    await deleteAccount(admin);
    expect(await db.query("select id from auth.users")).toEqual([{ id: admin.authUserId }]);
    expect(await count("players")).toBe(0);
  });

  it("still deletes the player and tells the admin when the sign-in record can't be removed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const identity = await identityOf(await makePlayer(db));
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:1");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
    await deleteAccount(identity); // no auth schema here
    expect(await count("players")).toBe(0);
    expect(await count("admin_notifications where kind = 'account_cleanup'")).toBe(1);
  });
});
