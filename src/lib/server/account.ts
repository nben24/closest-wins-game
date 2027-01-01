import "server-only";
import { getDb } from "@/lib/db";
import { appMode } from "@/lib/env";
import { leaveGroupIn } from "@/lib/server/groups";
import type { Identity } from "@/lib/server/identity";
import { notifyAdmin } from "@/lib/server/notify";

/**
 * Permanently delete the caller's player and everything tied to it: games,
 * guesses, group memberships, feedback and winner codes. Groups they own pass
 * to the next member first, because deleting the owner would delete the group.
 * Safe to repeat.
 */
export async function deleteAccount(identity: Identity): Promise<void> {
  const db = await getDb();
  await db.tx(async (sql) => {
    const player = await sql.one<{ id: string }>("select id from players where auth_user_id = $1", [identity.authUserId]);
    if (!player) return;
    // Groups first, then the player: handing a group over touches the next owner's row, so the other
    // order deadlocks when an owner and the next in line delete their accounts together.
    const groups = await sql.query<{ id: string }>(
      `select id from groups
        where owner_player_id = $1 or id in (select group_id from group_members where player_id = $1)
        order by id for update`,
      [player.id],
    );
    await sql.query("select id from players where id = $1 for update", [player.id]);
    for (const g of groups) await leaveGroupIn(sql, player.id, g.id);
    await sql.query("delete from audit_log where actor = $1 or details->>'memberId' = $2", [`player:${player.id}`, player.id]);
    await sql.query("delete from players where id = $1", [player.id]);
  });

  // The guest sign-in record. Administrators sign in with theirs, so it stays.
  if (appMode() !== "supabase" || !identity.isAnonymous) return;
  try {
    await db.query("delete from auth.users where id = $1 and is_anonymous", [identity.authUserId]);
  } catch (e) {
    // The player's data is already gone, so don't report a failure to them. Someone has to finish the job.
    console.error("[account] couldn't delete a guest sign-in:", e instanceof Error ? `${e.name}: ${e.message}` : "unknown");
    await notifyAdmin(
      "account_cleanup",
      "warning",
      `A player deleted their account, but their guest sign-in record couldn't be removed. Delete user ${identity.authUserId} in Supabase → Authentication → Users.`,
      `account:${identity.authUserId}`,
    );
  }
}
