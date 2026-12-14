import postgres from "postgres";
// @ts-expect-error plain JS script
import { migrate } from "../scripts/migrate.mjs";

export const ADMIN_URL = process.env.TEST_ADMIN_URL ?? "postgresql://postgres@127.0.0.1:5432/postgres";
export const TEST_URL = ADMIN_URL.replace(/\/[^/]*$/, "/huddle_test");

export default async function setup() {
  if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(ADMIN_URL).hostname)) {
    throw new Error("Use a disposable local PostgreSQL instance for Huddle tests.");
  }
  const admin = postgres(ADMIN_URL, { max: 1, onnotice: () => {} });
  await admin.unsafe("drop database if exists huddle_test with (force)");
  await admin.unsafe("create database huddle_test");
  await admin.end();
  await migrate(TEST_URL, { bootstrap: true });
}
