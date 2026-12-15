import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { supabaseServer } from "@/lib/supabase/server";
import { ensureProfile } from "@/services/projects";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const nextParam = url.searchParams.get("next") ?? "/";
  const next = nextParam.startsWith("/") && !nextParam.startsWith("//") ? nextParam : "/";
  const retry = `${env.siteUrl}/login?error=1&next=${encodeURIComponent(next)}`;
  if (!code) return NextResponse.redirect(retry);

  const supabase = await supabaseServer();
  const { data, error } = await supabase.auth.exchangeCodeForSession(code);
  if (error || !data.user) return NextResponse.redirect(retry);

  const u = data.user;
  const meta = (u.user_metadata ?? {}) as Record<string, string | undefined>;
  await ensureProfile(
    { userId: u.id, via: "human" },
    { email: u.email ?? "", name: meta.full_name ?? meta.name ?? u.email ?? "Member", avatarUrl: meta.avatar_url ?? meta.picture },
  );
  return NextResponse.redirect(`${env.siteUrl}${next}`);
}
