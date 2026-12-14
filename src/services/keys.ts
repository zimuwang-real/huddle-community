import { createHash, randomBytes } from "node:crypto";
import { withActor, withAnon, type Actor } from "@/lib/db";
import { HuddleError } from "@/lib/errors";

// Personal agent keys: the credential inside a connect prompt. A person makes
// one on the page; their agent sends it as its bearer token at /mcp.

export const KEY_PREFIX = "hk_";
const keyClient = (id: string) => `huddle-key:${id}`;
const hash = (key: string) => createHash("sha256").update(key, "utf8").digest("hex");

export function isAgentKey(token: string) {
  return token.startsWith(KEY_PREFIX);
}

/** Creates a key for the signed-in person. Returns the raw key; only its hash is stored. */
export async function createAgentKey(actor: Actor, label = "Connect prompt") {
  if (actor.via !== "human") throw new HuddleError("forbidden", "Only you, signed in on the page, can create a connect key.");
  const key = KEY_PREFIX + randomBytes(32).toString("base64url");
  const id = await withActor(actor, async (tx) => {
    const [row] = await tx`select create_agent_key(${hash(key)}, ${label.slice(0, 60)}) as id`;
    return row.id as string;
  });
  return { id, key };
}

/** The person's keys, newest first, with when each was last used. */
export async function listAgentKeys(actor: Actor) {
  return withActor(actor, async (tx) => tx`
    select k.id, k.label, k.created_at, k.last_used_at, k.revoked_at, c.app_name
    from agent_keys k
    left join agent_connections c on c.user_id = k.user_id and c.oauth_client_id = ${"huddle-key:"} || k.id
    where k.user_id = ${actor.userId} and k.revoked_at is null
    order by k.created_at desc`);
}

export async function revokeAgentKey(actor: Actor, keyId: string) {
  if (actor.via !== "human") throw new HuddleError("forbidden", "Only you, signed in on the page, can revoke a connect key.");
  await withActor(actor, async (tx) => { await tx`select revoke_agent_key(${keyId})`; });
}

/** The agent a key belongs to, or an unauthorized error if it's unknown or revoked. */
export async function actorForKey(key: string): Promise<Actor> {
  const [row] = await withAnon((tx) => tx`select * from agent_key_owner(${hash(key)})`);
  if (!row) throw new HuddleError("unauthorized", "This Huddle key was revoked or doesn't exist. Make a new connect prompt on Huddle's Connect page.");
  return {
    userId: row.user_id as string,
    via: "agent",
    clientId: keyClient(row.key_id as string),
    issuedAt: Math.floor(new Date(row.created_at as Date).getTime() / 1000),
  };
}
