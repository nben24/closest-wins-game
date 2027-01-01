import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** The iPhone app signs in with a Supabase access token in the Authorization header. */
const request = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({
  headers: async () => request.headers,
  cookies: async () => ({ getAll: () => [], get: () => undefined, set: () => {} }),
}));

const PLAYER = "11111111-2222-4333-8444-555555555555";
const real = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
const forged = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
let server: http.Server;

function token(key: crypto.KeyObject, claims: Record<string, unknown> = {}): string {
  const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const body = `${part({ alg: "ES256", typ: "JWT", kid: "k1" })}.${part({ sub: PLAYER, is_anonymous: true, iat: now, exp: now + 3600, ...claims })}`;
  return `${body}.${crypto.sign("sha256", Buffer.from(body), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

async function identityFor(authorization?: string) {
  request.headers = new Headers(authorization ? { authorization } : {});
  const { getIdentity } = await import("@/lib/server/identity");
  return getIdentity();
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const jwks = req.url?.endsWith("/.well-known/jwks.json");
    res.writeHead(jwks ? 200 : 401, { "Content-Type": "application/json" });
    res.end(JSON.stringify(jwks ? { keys: [{ ...real.publicKey.export({ format: "jwk" }), kid: "k1", alg: "ES256", use: "sig", key_ops: ["verify"] }] } : {}));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
});
afterAll(() => {
  vi.unstubAllEnvs();
  server.close();
});
beforeEach(() => {
  request.headers = new Headers();
});

describe("bearer token identity", () => {
  it("accepts a token signed by the auth server", async () => {
    expect(await identityFor(`Bearer ${token(real.privateKey)}`)).toEqual({ authUserId: PLAYER, isAnonymous: true, email: null });
  });

  it("rejects forged, expired, malformed and missing tokens", async () => {
    expect(await identityFor(`Bearer ${token(forged.privateKey)}`)).toBeNull();
    expect(await identityFor(`Bearer ${token(real.privateKey, { exp: Math.floor(Date.now() / 1000) - 60 })}`)).toBeNull();
    expect(await identityFor("Bearer not-a-token")).toBeNull();
    expect(await identityFor("Basic abc")).toBeNull();
    expect(await identityFor()).toBeNull();
  });
});
