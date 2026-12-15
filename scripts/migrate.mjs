// Applies supabase/migrations/*.sql in order to DATABASE_URL, once each.
// Local development only; on Supabase use the SQL editor or `supabase db push`.
// Usage: DATABASE_URL=... node scripts/migrate.mjs [--bootstrap]
// It prints which database it used (without the password), what was already
// applied there, and what it applied now, so "applied 0014" can be checked.
import postgres from "postgres";
import { readdir, readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

/** Applies the migrations not yet recorded in huddle_migrations. Returns { applied, skipped } file names. */
export async function migrate(url, { bootstrap = false } = {}) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const sql = postgres(url, { max: 1, onnotice: () => {} });
  try {
    if (bootstrap) await sql.unsafe(await readFile(join(root, "scripts/local-bootstrap.sql"), "utf8"));
    await sql`create table if not exists huddle_migrations (name text primary key, applied_at timestamptz default now())`;
    const dir = join(root, "supabase/migrations");
    const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
    const applied = [], skipped = [];
    for (const f of files) {
      const [done] = await sql`select 1 from huddle_migrations where name = ${f}`;
      if (done) { skipped.push(f); continue; }
      await sql.unsafe(await readFile(join(dir, f), "utf8"));
      // Migrations from 0004 on also record themselves.
      await sql`insert into huddle_migrations (name) values (${f}) on conflict do nothing`;
      console.log(`applied ${f}`);
      applied.push(f);
    }
    return { applied, skipped };
  } finally {
    await sql.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL");
  console.log(`database: ${describeDatabase(process.env.DATABASE_URL)}`);
  const { applied, skipped } = await migrate(process.env.DATABASE_URL, { bootstrap: process.argv.includes("--bootstrap") });
  if (skipped.length) console.log(`already applied there: ${skipped.length} (${skipped[0]} … ${skipped[skipped.length - 1]})`);
  console.log(applied.length ? `applied now: ${applied.join(", ")}` : "applied now: nothing (it was already up to date)");
}

/** user@host:port/database, never the password. */
export function describeDatabase(url) {
  try {
    const u = new URL(url);
    return `${u.username ? `${decodeURIComponent(u.username)}@` : ""}${u.host}${u.pathname}`;
  } catch {
    return "(DATABASE_URL isn't a URL)";
  }
}
