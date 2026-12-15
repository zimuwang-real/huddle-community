"use client";

import { useRouter } from "next/navigation";
import { createContext, useContext, useTransition, type ReactNode } from "react";
import { LANGUAGE_COOKIE, textFor } from "@/lib/language";

const Language = createContext(textFor(false));

export function LanguageProvider({ zh, children }: { zh: boolean; children: ReactNode }) {
  return <Language.Provider value={textFor(zh)}>{children}</Language.Provider>;
}

export function useText() {
  return useContext(Language);
}

export function LanguageSwitch() {
  const t = useText();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  function changeLanguage() {
    const next = t("zh", "en");
    document.cookie = `${LANGUAGE_COOKIE}=${next}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
    // Refresh the server-rendered labels in place, retaining the URL and unsaved editor state.
    startTransition(() => router.refresh());
  }
  return (
    <button type="button" className="language-switch" lang={t("zh-CN", "en")}
      title={t("切换到简体中文", "Switch to English")} disabled={pending} onClick={changeLanguage}>
      {t("中文", "English")}
    </button>
  );
}
