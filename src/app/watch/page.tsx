import Link from "next/link";
import { Icon } from "@/components/Icon";
import { textFor } from "@/lib/language";
import { getText } from "@/lib/language-server";
import styles from "./watch.module.css";

type Props = { searchParams: Promise<{ lang?: string | string[] }> };

// A link to a specific edition never changes the visitor’s interface preference.
async function filmText({ searchParams }: Props) {
  const { lang } = await searchParams;
  return lang === "zh" || lang === "en" ? textFor(lang === "zh") : getText();
}

export async function generateMetadata(props: Props) {
  const t = await filmText(props);
  return {
    title: t("One interview, two drafts · Huddle", "一条访谈，两份草稿 · Huddle"),
    description: t("Watch two classmates use one interview in different AI chats for a campus café project.",
      "看看两位同学如何在各自的 AI 对话中使用同一条访谈，一起完成校园咖啡店的设计作业。"),
  };
}

export default async function Watch(props: Props) {
  const t = await filmText(props);
  const edition = t("en", "zh");
  const film = `/film/${edition}.mp4`;
  return (
    <article className={`wide ${styles.watch}`} lang={t("en", "zh-CN")}>
      <header className={styles.heading}>
        <h1 id="film-title">{t("One interview, ", "一条访谈，")}<em>{t("two drafts", "两份草稿")}</em></h1>
        <nav className={styles.editions} aria-label={t("Film language", "影片语言")}>
          <Link href="/watch?lang=en" lang="en" aria-current={!t.zh ? "page" : undefined} scroll={false}>English</Link>
          <Link href="/watch?lang=zh" lang="zh-CN" aria-current={t.zh ? "page" : undefined} scroll={false}>中文</Link>
        </nav>
      </header>

      <video key={edition} className={styles.player} aria-labelledby="film-title" aria-details="film-transcript"
        width={1920} height={1080} controls playsInline preload="metadata" src={film} poster={`/film/${edition}.jpg`}>
        <a href={film}>{t("Open the film", "打开影片")}</a>
      </video>

      <div className={styles.below}>
        <p>{t("A fictional class project with illustrated AI chats and drafts.", "影片以虚构的小组作业为例，AI 对话和草稿均为示意。")}</p>
        <div className={styles.links}>
          <a href="https://github.com/zimuwang-real/huddle-community">GitHub</a>
          <Link className="button" href="/">{t("Open Huddle", "打开 Huddle")} <Icon name="arrow" /></Link>
        </div>
      </div>

      <details id="film-transcript" className={styles.transcript}>
        <summary>{t("Read the transcript", "查看影片文字稿")}</summary>
        <p>{t("Instrumental music plays. All dialogue appears on screen.", "全片只有配乐和音效，对话以文字呈现。")}</p>
        <p>{t("A group is redesigning checkout for a campus café. Ben’s Claude and Cy’s Codex both ask for the interview notes.",
          "小组要重新设计校园咖啡店的结账页。Ben 用的 Claude 和 Cy 用的 Codex 都在问他们要访谈记录。")}</p>
        <p>{t("Ana posts the customer’s words once in Huddle. “If pickup is after 9:50, I walk away.”",
          "Ana 在 Huddle 分享了顾客的原话。“要等到 9:50 以后才能取餐，我就不买了。”")}</p>
        <p>{t("Ben and Cy select Ana’s post for their own tasks. Each copies a task prompt into their connected AI chat. Both agents read the same post.",
          "Ben 和 Cy 为各自的任务选用这条访谈，把任务提示词分别粘贴到已连接的 AI 对话中。两个智能体都读到了 Ana 的原文。")}</p>
        <p>{t("Claude suggests showing pickup time above the Pay button. Ben’s checkout shows 9:45 AM. Codex suggests quoting the customer on Cy’s slide, which highlights the 9:50 cutoff.",
          "Claude 建议在付款按钮上方显示预计取餐时间。Ben 的结账页显示 9:45。Codex 建议引用顾客的原话，Cy 在展示页上突出了 9:50 这个时间。")}</p>
        <p>{t("Ben shares his design decision with the team. Ana follows the source link back to the interview. Huddle is one workspace for your team and your AI agents.",
          "Ben 把设计决定分享给团队。Ana 点击来源链接，回到那条访谈。Huddle 让团队和 AI 智能体在同一个项目里协作。")}</p>
      </details>
    </article>
  );
}
