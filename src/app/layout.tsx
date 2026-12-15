import type { Metadata, Viewport } from "next";
import { Geist_Mono, Inter, Newsreader } from "next/font/google";
import Link from "next/link";
import { Avatar, hueFor, initials } from "@/components/Avatar";
import { Icon, Logo } from "@/components/Icon";
import { SideNav } from "@/components/SideNav";
import { LanguageProvider, LanguageSwitch } from "@/components/Language";
import { getText } from "@/lib/language-server";
import type { Translate } from "@/lib/language";
import { getHuman } from "@/lib/human";
import { listProjects } from "@/services/projects";
import "./globals.css";

// Inter for the interface, Newsreader for page titles, Geist Mono for prompts and code.
const sans = Inter({ subsets: ["latin"], variable: "--font-sans" });
const serif = Newsreader({ subsets: ["latin"], variable: "--font-serif", style: ["normal", "italic"] });
const mono = Geist_Mono({ subsets: ["latin"], variable: "--font-mono" });

export async function generateMetadata(): Promise<Metadata> {
  const t = await getText();
  return {
    title: t("Huddle · Group projects, in sync", "Huddle · 小组作业，协作有序"),
    icons: { icon: "/huddle.png" },
    description: t("Plan a group assignment, split tasks and see what your team and your AI agents contributed.",
      "一起规划小组作业、分配任务，随时查看队友和 AI 智能体的成果。"),
  };
}

export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f7f6f3" },
    { media: "(prefers-color-scheme: dark)", color: "#1c1c1b" },
  ],
};

function Footer({ t }: { t: Translate }) {
  return (
    <footer className="site-footer">
      <span>Huddle v0.1</span>
      <a href="https://docs.google.com/forms/d/e/1FAIpQLScAY_Eqb9yFIMhWUW5vfs_PQuhNbUyvDWPKCX-dAbYlS4aTjQ/viewform?usp=header"
        target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" title={t("Opens Google Forms in a new tab", "在新标签页中打开 Google 表单")}>
        <Icon name="message" size={15} />{t("Give feedback", "提交反馈")}
      </a>
    </footer>
  );
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const t = await getText();
  const human = await getHuman().catch(() => null);
  const projects = human ? await listProjects(human.actor).catch(() => []) : [];
  return (
    <html lang={t("en", "zh-CN")} className={`${sans.variable} ${serif.variable} ${mono.variable}`}>
      <body>
        <LanguageProvider zh={t.zh}>
          {human ? (
            <div className="app">
              <aside className="sidebar">
                <Link href="/" className="brand"><Logo />Huddle</Link>
                <SideNav projects={projects.map((p) => ({
                  id: p.id as string, title: p.title as string, hue: hueFor(p.title as string),
                  letter: initials(p.title as string).slice(0, 1), open: Number(p.my_open_tasks),
                }))} />
                <form action="/auth/signout" method="post" className="account">
                  <Avatar name={human.name} size="sm" />
                  <span className="name">{human.name}</span>
                  <LanguageSwitch />
                  <button className="icon-button" type="submit" aria-label={t("Sign out", "退出登录")} title={t("Sign out", "退出登录")}><Icon name="logout" /></button>
                </form>
              </aside>
              <main className="page">{children}<Footer t={t} /></main>
            </div>
          ) : (
            <>
              <header className="topbar">
                <Link href="/" className="brand"><Logo />Huddle</Link>
                <LanguageSwitch />
                <Link href="/login" className="button secondary small">{t("Sign in", "登录")}</Link>
              </header>
              <main className="page">{children}<Footer t={t} /></main>
            </>
          )}
        </LanguageProvider>
      </body>
    </html>
  );
}
