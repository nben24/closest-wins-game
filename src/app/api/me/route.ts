import { NextResponse } from "next/server";
import { appMode } from "@/lib/env";
import { deleteAccount } from "@/lib/server/account";
import { route, unauthorized } from "@/lib/server/errors";
import { clearLocalIdentity, getIdentity } from "@/lib/server/identity";
import { currentIdentityAndPlayer, touchPlayer } from "@/lib/server/players";
import { rateLimit } from "@/lib/server/ratelimit";

export const GET = route(async () => {
  const { identity, player } = await currentIdentityAndPlayer();
  if (player) await touchPlayer(player.id);
  return NextResponse.json({
    mode: appMode(),
    hasIdentity: Boolean(identity),
    isAnonymous: identity?.isAnonymous ?? true,
    player: player ? { id: player.id, name: player.name, avatarId: player.avatarId, adjective: player.adjective, noun: player.noun } : null,
  });
});

/** Permanently delete the caller's account. The client then forgets its own session. */
export const DELETE = route(async () => {
  const identity = await getIdentity();
  if (!identity) throw unauthorized();
  await rateLimit(`account-delete:${identity.authUserId}`, 5, 3600);
  await deleteAccount(identity);
  if (appMode() === "local") await clearLocalIdentity();
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
});
