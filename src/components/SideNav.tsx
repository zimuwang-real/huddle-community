"use client";
import { useText } from "./Language";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Icon, type IconName } from "./Icon";

type Project = { id: string; title: string; hue: number; letter: string; open: number };

const links: { href: string; label: string; zh: string; icon: IconName; match: (p: string) => boolean }[] = [
  { href: "/", label: "Home", zh: "首页", icon: "home", match: (p) => p === "/" },
  { href: "/agents/me", label: "My agent", zh: "我的智能体", icon: "agent", match: (p) => p.startsWith("/agents") },
  { href: "/connect", label: "Connect", zh: "连接", icon: "plug", match: (p) => p.startsWith("/connect") },
];

/** The sidebar's links, with the current page highlighted. */
export function SideNav({ projects }: { projects: Project[] }) {
  const t = useText();
  const path = usePathname();
  return (
    <>
      <nav className="side-nav" aria-label={t("Main", "主导航")}>
        {links.map((l) => (
          <Link key={l.href} href={l.href} className="side-link" aria-current={l.match(path) ? "page" : undefined}>
            <Icon name={l.icon} />
            <span>{t(l.label, l.zh)}</span>
          </Link>
        ))}
      </nav>
      <div className="side-section">
        <div className="side-label">
          <span>{t("Projects", "项目")}</span>
          <Link href="/#new" className="side-add" aria-label={t("Start a project", "新建项目")} title={t("Start a project", "新建项目")}><Icon name="plus" size={14} /></Link>
        </div>
        {projects.length === 0 && <p className="side-empty">{t("No projects yet", "还没有项目")}</p>}
        {projects.map((p) => (
          <Link key={p.id} href={`/p/${p.id}`} className="side-link"
            aria-current={path === `/p/${p.id}` || path.startsWith(`/p/${p.id}/`) ? "page" : undefined}>
            <span className="tile xs" style={{ "--hue": p.hue } as React.CSSProperties} aria-hidden>{p.letter}</span>
            <span className="side-title">{p.title}</span>
            {p.open > 0 && (
              // Labelled: it counts your open tasks, not Needs-you questions (live test finding 12).
              <span className="side-count" title={t(`${p.open} open ${p.open === 1 ? "task" : "tasks"} for you`, `你有 ${p.open} 项待办任务`)}
                aria-label={t(`${p.open} open ${p.open === 1 ? "task" : "tasks"} for you`, `你有 ${p.open} 项待办任务`)}>
                <Icon name="tasks" size={11} />{p.open}
              </span>
            )}
          </Link>
        ))}
      </div>
    </>
  );
}
