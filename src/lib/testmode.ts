import { createHash } from "node:crypto";
import postgres from "postgres";

/**
 * Test mode: a fake Google for simulated users on this computer. People sign
 * in by picking a made-up account (/fake-google/sign-in), and big files go to
 * a fake Google Drive (/fake-google/...).
 *
 * It only switches on when HUDDLE_TEST_MODE=1, the database and the site are
 * both on this computer, and the code isn't running on Vercel. The live site's
 * database is Supabase, so it can't switch on there even if the setting leaks.
 */
export function testMode(env: Record<string, string | undefined> = process.env): boolean {
  if (env.HUDDLE_TEST_MODE !== "1" || env.VERCEL) return false;
  return isLocal(env.DATABASE_URL) && isLocal(env.SITE_URL);
}

function isLocal(url: string | undefined) {
  try {
    return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(new URL(url ?? "").hostname);
  } catch {
    return false;
  }
}

/** The cookie that says which made-up person this browser is. */
export const TEST_COOKIE = "huddle_test_user";

/** The same id for the same email, so the scenario runner and the sign-in page agree. */
export function testUserId(email: string) {
  const h = createHash("sha256").update(`huddle-test:${email.trim().toLowerCase()}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

let client: postgres.Sql | null = null;

/** A direct database connection, for the fake Google only. Refuses outside test mode. */
export function testSql(): postgres.Sql {
  if (!testMode()) throw new Error("Test mode is off.");
  client ??= postgres(process.env.DATABASE_URL!, { max: 2, prepare: false, onnotice: () => {} });
  return client;
}

/** Creates (or renames) a made-up person, as Google sign-in would. */
export async function upsertTestUser(email: string, name: string) {
  const id = testUserId(email);
  const sql = testSql();
  await sql`insert into auth.users (id, email) values (${id}, ${email}) on conflict (id) do nothing`;
  await sql`insert into profiles (id, display_name, email) values (${id}, ${name}, ${email})
            on conflict (id) do update set display_name = excluded.display_name`;
  return id;
}

export async function testUser(id: string): Promise<{ id: string; name: string; email: string } | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const [p] = await testSql()`select id, display_name, email from profiles where id = ${id}`;
  return p ? { id: p.id, name: p.display_name, email: p.email ?? "" } : null;
}
