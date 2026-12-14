"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { env } from "@/lib/env";
import { HuddleError } from "@/lib/errors";
import { requireHuman } from "@/lib/human";
import { supabaseServer } from "@/lib/supabase/server";
import { testMode } from "@/lib/testmode";
import { acceptInvite } from "@/services/projects";

export async function joinProjectAction(token: string, shownUserId: string) {
  const path = `/join/${encodeURIComponent(token)}`;
  const human = await requireHuman(path);
  // Another tab may have changed accounts since the invitation was opened.
  if (human.actor.userId !== shownUserId) {
    revalidatePath("/", "layout");
    redirect(path);
  }

  let projectId: string;
  try {
    projectId = await acceptInvite(human.actor, token);
  } catch (e) {
    return e instanceof HuddleError ? e.message : "This invite link didn't work.";
  }
  revalidatePath("/", "layout");
  redirect(`/p/${projectId}`);
}

export async function switchAccountAction(token: string) {
  const path = `/join/${encodeURIComponent(token)}`;
  await requireHuman(path);
  const next = encodeURIComponent(path);
  if (testMode()) redirect(`/fake-google/sign-in?next=${next}`);

  const supabase = await supabaseServer();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: {
      redirectTo: `${env.siteUrl}/auth/callback?next=${next}`,
      queryParams: { prompt: "select_account" },
    },
  });
  if (error || !data.url) redirect(`${path}?switchFailed=1`);
  redirect(data.url);
}
