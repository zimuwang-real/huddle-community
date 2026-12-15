import postgres from "postgres";
import { randomUUID } from "node:crypto";
import { resetDbForTests, type Actor } from "@/lib/db";
import { ensureProfile } from "@/services/projects";

export const TEST_URL = (process.env.TEST_ADMIN_URL ?? "postgresql://postgres@127.0.0.1:5432/postgres")
  .replace(/\/[^/]*$/, "/huddle_test");

export const superuser = postgres(TEST_URL, { max: 1, onnotice: () => {} });

export async function useTestDb() {
  process.env.SITE_URL = "https://huddle.test";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://auth.huddle.test";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test";
  await resetDbForTests(TEST_URL);
}

export interface Person { name: string; human: Actor; agent: Actor }

export async function makePerson(name: string): Promise<Person> {
  const id = randomUUID();
  await superuser`insert into auth.users (id, email) values (${id}, ${name.toLowerCase() + "@example.com"})`;
  const human: Actor = { userId: id, via: "human" };
  await ensureProfile(human, { email: `${name.toLowerCase()}@example.com`, name });
  return { name, human, agent: { userId: id, via: "agent", clientId: `client-${name}` } };
}
