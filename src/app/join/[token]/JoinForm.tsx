"use client";
import { useText } from "@/components/Language";
import { useActionState } from "react";

type Props = {
  email: string;
  joinAction: () => Promise<string>;
  switchAction: () => Promise<void>;
  switchFailed: boolean;
};

export function JoinForm({ email, joinAction, switchAction, switchFailed }: Props) {
  const t = useText();
  const [error, join, pending] = useActionState(joinAction, null);
  if (error) {
    return (
      <>
        <h1>{t("Can't join", "无法加入项目")}</h1>
        <p role="alert">{t.error(error)}</p>
        <p className="muted small">{t("Ask your teammate for a new invite link.", "请让队友发一个新的邀请链接。")}</p>
        <a className="button secondary" href="/">{t("Go to your projects", "查看你的项目")}</a>
      </>
    );
  }
  return (
    <>
      <h1>{t("Join your team?", "加入小组项目？")}</h1>
      <p style={{ overflowWrap: "anywhere" }}>{t("You’re signed in as ", "当前登录账号为 ")}<strong>{email}</strong>{t(".", "。")}</p>
      {switchFailed && <div className="notice" role="alert">{t("Couldn’t switch accounts. Please try again.", "切换账号失败，请重试。")}</div>}
      <form action={join} className="form-actions">
        <button type="submit" className="large" disabled={pending}>{pending ? t("Joining…", "正在加入…") : t("Join project", "加入项目")}</button>
        <button type="submit" className="secondary large" formAction={switchAction} disabled={pending}>{t("Use another account", "使用其他账号")}</button>
      </form>
      <p className="fine"><a href="/#new">{t("Start your own project", "创建自己的项目")}</a></p>
    </>
  );
}
