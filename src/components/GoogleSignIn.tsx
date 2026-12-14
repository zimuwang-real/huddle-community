import { getText } from "@/lib/language-server";
import { redirect } from "next/navigation";
import { GoogleMark } from "@/components/Icon";
import { env } from "@/lib/env";
import { supabaseServer } from "@/lib/supabase/server";
import { testMode } from "@/lib/testmode";

// Both the home page and a signed-out project link go directly to the account picker.
export async function GoogleSignIn({ target = "/" }: { target?: string }) {
  async function signIn() {
    "use server";
    const supabase = await supabaseServer();
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: "google",
      options: { redirectTo: `${env.siteUrl}/auth/callback?next=${encodeURIComponent(target)}` },
    });
    if (error || !data.url) redirect(`/login?error=1&next=${encodeURIComponent(target)}`);
    redirect(data.url);
  }

  const t = await getText();
  if (testMode()) {
    return <a className="button large" href={`/fake-google/sign-in?next=${encodeURIComponent(target)}`}>
      {t("Choose a local account", "选择本地账号")}
    </a>;
  }
  return (
    <form action={signIn}>
      <button type="submit" className="large"><GoogleMark />{t("Continue with Google", "使用 Google 账号继续")}</button>
    </form>
  );
}
