import { rmSync } from "node:fs";
import postgres from "postgres";
// @ts-expect-error plain JS script
import { migrate } from "../scripts/migrate.mjs";
import { E2E_DB, FAKE_GOOGLE_DIR } from "../playwright.config";

/** A fresh local database and an empty fake Drive for each run. */
export default async function setup() {
  const host = new URL(E2E_DB).hostname;
  if (!["localhost", "127.0.0.1", "::1"].includes(host)) throw new Error(`The e2e database must be local, not ${host}.`);
  const admin = postgres(E2E_DB.replace(/\/[^/]*$/, "/postgres"), { max: 1, onnotice: () => {} });
  await admin.unsafe("drop database if exists huddle_e2e with (force)");
  await admin.unsafe("create database huddle_e2e");
  await admin.end();
  await migrate(E2E_DB, { bootstrap: true });
  rmSync(FAKE_GOOGLE_DIR, { recursive: true, force: true });
}
