import { redirect } from "next/navigation";
import { Abilities, restrictedActions } from "@/app/agents/Permissions";
import { Logo } from "@/components/Icon";
import { requireHuman } from "@/lib/human";
import { getText } from "@/lib/language-server";
import { supabaseServer } from "@/lib/supabase/server";

// Supabase's OAuth server sends people here when an AI app (Claude, Codex)
// asks to act for them in Huddle.
export default async function ConsentPage({ searchParams }: { searchParams: Promise<{ authorization_id?: string }> }) {
  const t = await getText();
  const { authorization_id: authId } = await searchParams;
  if (!authId) return <p>{t("This page needs an authorization request from your AI app.", "请先从 AI 应用发起授权请求，再打开此页。")}</p>;
  await requireHuman(`/oauth/consent?authorization_id=${encodeURIComponent(authId)}`);

  const supabase = await supabaseServer();
  const { data, error } = await supabase.auth.oauth.getAuthorizationDetails(authId);
  if (error || !data) {
    return (
      <div className="auth">
        <div className="auth-card">
          <Logo size={40} />
          <h1>{t("Request expired", "请求已过期")}</h1>
          <p className="muted">{t("Go back to your AI app and connect Huddle again.", "请返回 AI 应用，重新连接 Huddle。")}</p>
        </div>
      </div>
    );
  }
  const details = data as { redirect_url?: string; redirect_uri?: string; client?: { name?: string }; scope?: string };
  if (details.redirect_url && !details.client) redirect(details.redirect_url); // already approved earlier

  async function decide(form: FormData) {
    "use server";
    const supabase = await supabaseServer();
    const approve = form.get("decision") === "approve";
    const res = approve
      ? await supabase.auth.oauth.approveAuthorization(authId!, { skipBrowserRedirect: true })
      : await supabase.auth.oauth.denyAuthorization(authId!, { skipBrowserRedirect: true });
    const url = (res.data as { redirect_url?: string } | null)?.redirect_url;
    if (res.error || !url) redirect(`/oauth/consent?authorization_id=${encodeURIComponent(authId!)}`);
    redirect(url);
  }

  const app = details.client?.name ?? t("An AI app", "此 AI 应用");
  // Any program can register under any name, so say where the name came from and where Huddle sends you back (live test finding 10).
  let returnHost: string | null = null;
  try { returnHost = details.redirect_uri ? new URL(details.redirect_uri).host : null; } catch { returnHost = null; }
  const n = restrictedActions(t).map((x) => x.charAt(0).toLowerCase() + x.slice(1));
  const never = t(`${n.slice(0, -1).join(", ")}, or ${n.at(-1)}`, n.join("、"));
  return (
    <div className="auth">
    <div className="auth-card left">
      <Logo size={40} />
      <h1>{t(`Let ${app} use Huddle for you?`, `允许 ${app} 代你使用 Huddle 吗？`)}</h1>
      <p className="muted small" style={{ marginTop: -4 }}>
        {details.client?.name && t(`“${app}” is the name the app gave itself. Huddle can't check it. `, `「${app}」是该应用自行提供的名称，Huddle 无法核实。`)}
        {returnHost && t(
          <>After you decide, you go back to <strong>{returnHost}</strong>.</>,
          <>选择后，你将返回 <strong>{returnHost}</strong>。</>,
        )}
        {t(" Allow it only if you just started connecting Huddle from your AI app.", "只有在你刚刚从 AI 应用发起连接时，才应选择「允许」。")}
      </p>
      <p className="muted" style={{ marginBottom: 12 }}>{t(
        "With Active access, the app can do the following in your projects. Your personal setting and each project’s access limit both apply.",
        "在「可读写」模式下，应用可在项目中执行以下操作。你的个人设置和各项目的权限限制都会生效。",
      )}</p>
      <ul className="ability-list" style={{ marginBottom: 18 }}>
        <Abilities mode="active" t={t} />
      </ul>
      <p className="muted small">
        {t(
          <>Everything it does is labelled as coming from your agent. It can&apos;t {never}. You can disconnect it at any time on Huddle&apos;s <a href="/connect#apps">Connect page</a>.</>,
          <>应用的所有操作都会注明由你的智能体执行。它不能{never}。你可随时在 Huddle 的<a href="/connect#apps">连接页面</a>断开连接。</>,
        )}
      </p>
      <form action={decide} className="form-actions" style={{ flexWrap: "nowrap" }}>
        <button type="submit" name="decision" value="deny" className="secondary large" style={{ flex: 1 }}>{t("Cancel", "取消")}</button>
        <button type="submit" name="decision" value="approve" className="large" style={{ flex: 1 }}>{t("Allow", "允许")}</button>
      </form>
    </div>
    </div>
  );
}
