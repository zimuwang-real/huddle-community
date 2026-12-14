import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { env } from "./env";
import { HuddleError } from "./errors";
import type { Actor } from "./db";

let keys: JWTVerifyGetKey | null = null;
let issuerOverride: string | null = null;

function issuer() {
  return issuerOverride ?? `${env.supabaseUrl}/auth/v1`;
}

function getKeys(): JWTVerifyGetKey {
  if (!keys) keys = createRemoteJWKSet(new URL(`${env.supabaseUrl}/auth/v1/.well-known/jwks.json`));
  return keys;
}

/** Tests only: verify against local keys and issuer. */
export function setAgentKeysForTests(k: JWTVerifyGetKey, iss: string) {
  keys = k;
  issuerOverride = iss;
}

/**
 * Accept only OAuth access tokens issued by our Supabase project to an agent
 * client. Browser session tokens have no client_id and are rejected, so a
 * person's login can't be used at the agent endpoint.
 */
export async function verifyAgentToken(token: string): Promise<Actor> {
  let payload;
  try {
    ({ payload } = await jwtVerify(token, getKeys(), {
      issuer: issuer(),
      audience: env.mcpRequiredAudience,
      algorithms: ["RS256", "ES256"],
    }));
  } catch {
    throw new HuddleError("unauthorized", "Invalid or expired token.");
  }
  const sub = payload.sub;
  const clientId = payload.client_id;
  if (typeof sub !== "string" || !sub) throw new HuddleError("unauthorized", "Token has no user.");
  if (typeof clientId !== "string" || !clientId) {
    throw new HuddleError("unauthorized", "Not an agent token. Connect through your AI app's connector settings.");
  }
  return { userId: sub, via: "agent", clientId, issuedAt: typeof payload.iat === "number" ? payload.iat : 0 };
}
