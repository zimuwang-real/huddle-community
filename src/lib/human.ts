import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { env } from "./env";
import { TEST_COOKIE, testMode, testUser } from "./testmode";
import type { Actor } from "./db";
import { supabaseServer } from "./supabase/server";

export interface Human {
  actor: Actor;
  email: string;
  name: string;
  avatarUrl?: string;
}

/**
 * The signed-in person, or null. Cached per request, so the layout and the page
 * share one check. The sign-in token is verified locally against Supabase's
 * public signing key (getClaims) instead of asking Supabase on every page.
 */
export const getHuman = cache(async (): Promise<Human | null> => {
  const devId = env.devUserId;
  if (devId) return { actor: { userId: devId, via: "human" }, email: "dev@localhost", name: "Dev user" };
  if (testMode()) {
    // Fake Google (local simulations only): the made-up person this browser picked.
    const id = (await cookies()).get(TEST_COOKIE)?.value;
    const p = id ? await testUser(id) : null;
    return p ? { actor: { userId: p.id, via: "human" }, email: p.email, name: p.name } : null;
  }

  const supabase = await supabaseServer();
  const { data } = await supabase.auth.getClaims();
  const c = data?.claims;
  if (!c?.sub || c.role !== "authenticated") return null;
  const email = typeof c.email === "string" ? c.email : "";
  const meta = (c.user_metadata ?? {}) as Record<string, string | undefined>;
  return {
    actor: { userId: c.sub, via: "human" },
    email,
    name: meta.full_name ?? meta.name ?? (email || "Member"),
    avatarUrl: meta.avatar_url ?? meta.picture,
  };
});

export async function requireHuman(next = "/"): Promise<Human> {
  const h = await getHuman();
  if (!h) redirect(`/login?next=${encodeURIComponent(next)}`);
  return h;
}
