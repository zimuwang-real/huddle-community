import { getText } from "@/lib/language-server";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { Avatar } from "@/components/Avatar";
import { TEST_COOKIE, testMode, testSql, testUser, upsertTestUser } from "@/lib/testmode";

function safeNext(next?: string | null) {
  return next && next.startsWith("/") && !next.startsWith("//") ? next : "/";
}

async function signInAs(id: string, next: string) {
  (await cookies()).set(TEST_COOKIE, id, { httpOnly: true, sameSite: "lax", path: "/" });
  redirect(safeNext(next));
}

/**
 * A fake Google account picker for simulated users on this computer. Only in
 * test mode (lib/testmode.ts); everywhere else this page doesn't exist.
 */
export default async function FakeGoogleSignIn({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  if (!testMode()) notFound();
  const { next } = await searchParams;
  const t = await getText();
  const people = await testSql()`select id, display_name, email from profiles order by created_at desc limit 40`;

  async function pick(form: FormData) {
    "use server";
    if (!testMode()) notFound();
    const p = await testUser(String(form.get("id") ?? ""));
    if (!p) redirect(`/fake-google/sign-in?next=${encodeURIComponent(safeNext(String(form.get("next"))))}`);
    await signInAs(p.id, String(form.get("next")));
  }

  async function create(form: FormData) {
    "use server";
    if (!testMode()) notFound();
    const name = String(form.get("name") ?? "").trim().slice(0, 80);
    const email = String(form.get("email") ?? "").trim().toLowerCase().slice(0, 120);
    if (!name || !/^[^@\s]+@[^@\s]+$/.test(email)) redirect(`/fake-google/sign-in?next=${encodeURIComponent(safeNext(String(form.get("next"))))}`);
    await signInAs(await upsertTestUser(email, name), String(form.get("next")));
  }

  return (
    <div className="auth">
      <div className="auth-card left">
        <p className="eyebrow">{t("On this computer", "仅限本机")}</p>
        <h1>{t("Choose an account", "选择账号")}</h1>
        <p className="muted">{t("Choose a local profile or make one with a fictional email. Anyone using this local workspace can select these profiles.", "选择一个本地账号，或用虚构的邮箱创建账号。任何使用此本地工作区的人都可以选择这些账号。")}</p>
        <div className="fake-accounts">
          {people.map((p) => (
            <form action={pick} key={p.id as string}>
              <input type="hidden" name="id" value={p.id as string} />
              <input type="hidden" name="next" value={safeNext(next)} />
              <button type="submit" className="fake-account" aria-label={t(`Continue as ${p.display_name}`, `以 ${p.display_name} 的身份继续`)}>
                <Avatar name={p.display_name as string} size="sm" />
                <span><strong>{p.display_name as string}</strong><small>{p.email as string}</small></span>
              </button>
            </form>
          ))}
        </div>
        <details open={people.length === 0}>
          <summary>{t("Use another account", "使用其他账号")}</summary>
          <form action={create} className="fake-new">
            <input type="hidden" name="next" value={safeNext(next)} />
            <label>{t("Name", "姓名")}<input name="name" required placeholder="Ana Lee" /></label>
            <label>{t("Email", "邮箱")}<input name="email" type="email" required placeholder="ana@example.com" /></label>
            <button type="submit">{t("Continue", "继续")}</button>
          </form>
        </details>
      </div>
    </div>
  );
}
