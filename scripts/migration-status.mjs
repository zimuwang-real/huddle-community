// Shows which supabase/migrations files are applied to DATABASE_URL, from
// its huddle_migrations table. Read-only. Uses .env.local if DATABASE_URL
// isn't set. Check that this points at your own database.
// Usage: npm run db:status
import postgres from "postgres";
import { readdir } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
if (!process.env.DATABASE_URL) {
  try { process.loadEnvFile(join(root, ".env.local")); } catch { /* no .env.local */ }
}
if (!process.env.DATABASE_URL) throw new Error("Set DATABASE_URL or add it to .env.local");

const files = (await readdir(join(root, "supabase/migrations"))).filter((f) => f.endsWith(".sql")).sort();
const sql = postgres(process.env.DATABASE_URL, { max: 1, prepare: false, onnotice: () => {} });
try {
  const host = new URL(process.env.DATABASE_URL).hostname;
  const rows = await sql.begin("read only", async (tx) => {
    const [t] = await tx`select to_regclass('public.huddle_migrations') is not null as exists`;
    return t.exists ? tx`select name, applied_at from huddle_migrations` : null;
  });
  console.log(`Database: ${host}`);
  if (!rows) {
    console.log("No huddle_migrations table yet. Apply 0004_migration_record.sql to start the record.");
  } else {
    const applied = new Map(rows.map((r) => [r.name, r.applied_at]));
    for (const f of files) {
      const at = applied.get(f);
      console.log(`${at ? "applied    " : "NOT APPLIED"}  ${f}${at ? `  (${at.toISOString().slice(0, 10)})` : ""}`);
    }
    for (const name of applied.keys()) if (!files.includes(name)) console.log(`unknown      ${name}  (recorded, but not in this checkout)`);
  }
} finally {
  await sql.end();
}
