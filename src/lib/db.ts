import postgres from "postgres";
import { env } from "./env";
import { toHuddleError } from "./errors";

export type Via = "human" | "agent";

/** Who is acting. `via` comes only from the verified credential. */
export interface Actor {
  userId: string;
  via: Via;
  /** OAuth client that issued the agent's token, if any. */
  clientId?: string;
  /** When the agent's token was issued (seconds since epoch). */
  issuedAt?: number;
}

export type Tx = postgres.TransactionSql;

let client: postgres.Sql | null = null;

function db(): postgres.Sql {
  if (!client) {
    client = postgres(env.databaseUrl, {
      max: 5,
      prepare: false, // required by Supabase's transaction pooler
      idle_timeout: 120, // keep the connection while someone reads a page; reconnecting costs a TLS handshake
      onnotice: () => {},
    });
  }
  return client;
}

/** Tests only: point at another database. */
export async function resetDbForTests(url: string) {
  if (client) await client.end();
  process.env.DATABASE_URL = url;
  client = null;
}

export async function closeDb() {
  if (client) await client.end();
  client = null;
}

/**
 * Run `fn` in one transaction as `actor`. Row-level security applies to every
 * query: the transaction switches to the `authenticated` role and carries the
 * actor's id and whether they act as a person or through an agent.
 */
export async function withActor<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const claims = JSON.stringify({
    sub: actor.userId,
    role: "authenticated",
    huddle_via: actor.via,
    client_id: actor.clientId ?? null,
  });
  try {
    const result = await db().begin(async (tx) => {
      // One round trip: the claims and the role (set_config('role', …, true) is `set local role`).
      await tx`select set_config('request.jwt.claims', ${claims}, true),
                      set_config('request.jwt.claim.sub', ${actor.userId}, true),
                      set_config('role', 'authenticated', true)`;
      return fn(tx);
    });
    return result as T;
  } catch (e) {
    throw toHuddleError(e);
  }
}

/**
 * Run `fn` in one transaction as the anonymous role, for the few lookups that
 * happen before Huddle knows who is calling (an agent key). Row-level security
 * gives this role nothing but the functions granted to it.
 */
export async function withAnon<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    const result = await db().begin(async (tx) => {
      await tx.unsafe("set local role anon");
      return fn(tx);
    });
    return result as T;
  } catch (e) {
    throw toHuddleError(e);
  }
}
