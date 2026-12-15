import { getText } from "@/lib/language-server";
import { redirect } from "next/navigation";
import { Logo } from "@/components/Icon";
import { GoogleSignIn } from "@/components/GoogleSignIn";
import { getHuman } from "@/lib/human";

function safeNext(next?: string) {
  return next && next.startsWith("/") && !next.startsWith("//") ? next : "/";
}

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string; error?: string }> }) {
  const { next, error } = await searchParams;
  const t = await getText();
  const target = safeNext(next);
  if (await getHuman()) redirect(target);

  return (
    <div className="auth">
      <div className="auth-card">
        <Logo size={40} />
        <h1>{t("Sign in to Huddle", "登录 Huddle")}</h1>
        <p className="muted">{t("Choose the Google account you want to use with your team.", "选择用于小组协作的 Google 账号。")}</p>
        {error && <div className="notice">{t("Sign-in didn't complete. Please try again.", "登录未完成，请重试。")}</div>}
        <GoogleSignIn target={target} />
        <p className="fine">{t("New to Huddle? Signing in creates your account.", "第一次使用 Huddle？登录后会自动创建账号。")}</p>
      </div>
    </div>
  );
}
