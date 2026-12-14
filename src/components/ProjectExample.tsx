"use client";

import { useState } from "react";
import { Avatar } from "./Avatar";
import { Icon } from "./Icon";
import { useText } from "./Language";

const views = ["Poster", "Plan", "Tasks"] as const;
type Step = "flagged" | "advice" | "edited" | "reviewed";

function Poster({ edited }: { edited: boolean }) {
  const t = useText();
  return (
    <div className="example-poster" role="group" aria-label={edited ? t("Your updated poster", "你修改后的海报") : t("Your poster draft", "你的海报初稿")}>
      <span>{t("OPEN MIC", "开放麦")}</span>
      <b>{edited ? t("MAIN HALL", "大礼堂") : t("THE QUAD", "校园广场")}</b>
      <time>{t("FRI 8 PM", "周五晚 8 点")}</time>
      <svg viewBox="0 0 144 120" aria-hidden="true" fill="currentColor">
        <circle cx="81" cy="60" r="57" />
        <g fill="none" stroke="var(--cream)" opacity=".4">
          {[31, 36, 41, 46, 51].map(r => <circle key={r} cx="81" cy="60" r={r} />)}
        </g>
        <circle cx="81" cy="60" r="23" fill="var(--cream)" />
        <circle cx="81" cy="60" r="15" fill="var(--orange)" />
        <circle cx="81" cy="60" r="4" />
        <path fill="var(--cream)" d="M31 13Q34 33 51 34Q34 36 31 55Q28 36 11 34Q28 33 31 13ZM16 79Q17 88 26 89Q17 90 16 99Q15 90 6 89Q15 88 16 79Z" />
      </svg>
    </div>
  );
}

/** Only the visitor advances the example. The reply is scripted and no file or agent is accessed. */
export function ProjectExample() {
  const t = useText();
  const labels = { Poster: t("Your poster", "你的海报"), Plan: t("Plan", "计划"), Tasks: t("Tasks", "任务") };
  const [view, setView] = useState<typeof views[number]>("Poster");
  const [step, setStep] = useState<Step>("flagged");
  const edited = step === "edited" || step === "reviewed";
  return (
    <section aria-label={t("Example project", "示例项目")} className="example">
      <img className="flight" src="/flight.svg" alt="" />
      <div className="example-paper">
        <div className="row spread">
          <span className="example-course">{t("Example project · You’re Ben", "示例项目 · 你是 Ben")}</span>
          <span className="example-team"><Avatar name="Ana Lee" /><Avatar name="Ben Ortiz" /></span>
        </div>
        <h2>{t("Open Mic Night", "校园开放麦之夜")}</h2>
        <div role="group" aria-label={t("Explore the example", "浏览示例项目")} className="example-tabs">
          {views.map(label => (
            <button type="button" key={label} aria-pressed={view === label} onClick={() => setView(label)}>{labels[label]}</button>
          ))}
        </div>
        <div className="example-body" aria-live="polite">
          {view === "Plan" && (
            <>
              <strong>{t("Friday at 8 PM", "周五晚 8 点")}</strong>
              <p>{t("Host an open mic for students. Confirm the venue before printing the posters.", "为同学们办一场开放麦。印海报前，先确认活动场地。")}</p>
              <strong>{t("Who does what", "团队分工")}</strong>
              <p>{t("Ana books the space. You design the poster and share a draft in Huddle so Ana can check it.", "Ana 负责预订场地。你负责设计海报，把初稿发到 Huddle 上，请 Ana 核对。")}</p>
            </>
          )}
          {view === "Tasks" && (
            <>
              <div><Avatar name="Ana Lee" /><span><strong>Ana</strong>{t("Book the venue", "预订场地")}</span><span className="pill">{t("Done", "已完成")}</span></div>
              <div><Avatar name="Ben Ortiz" /><span><strong>{t("Ben (you)", "Ben（你）")}</strong>{t("Design the poster", "设计海报")}</span><span className="pill info">{t("In progress", "进行中")}</span></div>
            </>
          )}
          {view === "Poster" && (
            <section className="example-check" aria-label={labels.Poster}>
              <Poster edited={edited} />
              {!edited && (
                <>
                  <strong><Avatar name="Ana Lee" size="sm" />{t("Ana flagged your poster", "Ana 标记了你的海报任务")}</strong>
                  <p>{t("“Rain on Friday! I moved us from The Quad to Main Hall. We still start at 8 PM.”", "“周五有雨，我把场地从校园广场换到了大礼堂。还是晚上 8 点开始。”")}</p>
                </>
              )}
              {step === "advice" && (
                <div className="example-answer">
                  <strong><Icon name="spark" />{t("Your agent · Sample reply", "你的智能体 · 回复示例")}</strong>
                  <p>{t("Based on Ana’s update in Huddle, replace The Quad with Main Hall. Keep Friday at 8 PM.", "根据 Ana 在 Huddle 里发的消息，把“校园广场”改成“大礼堂”，时间保留“周五晚 8 点”。")}</p>
                </div>
              )}
              {step === "edited" && (
                <>
                  <strong><Avatar name="Ben Ortiz" size="sm" />{t("You changed the venue on your poster", "你已修改海报上的场地")}</strong>
                  <p>{t("Mark Ana’s update as reviewed in Huddle so she knows you saw it.", "回到 Huddle，把这条消息标为已核对，让 Ana 知道你看过了。")}</p>
                </>
              )}
              {step === "reviewed" && (
                <>
                  <strong><Icon name="check" />{t("Reviewed by Ben (you)", "Ben（你）已核对")}</strong>
                  <p>{t("Ana can see you reviewed her update. Your team knows where to send people on Friday.", "Ana 能看到你已核对这次变更。现在大家都知道周五要去大礼堂了。")}</p>
                </>
              )}
              <div className="row">
                {step === "flagged" && <button type="button" onClick={() => setStep("advice")}>
                  <Icon name="spark" />{t("Ask my agent to check", "请我的智能体核对")}
                </button>}
                {step === "advice" && <button type="button" onClick={() => setStep("edited")}>
                  {t("I updated my poster file", "我已修改海报文件")}
                </button>}
                {step === "edited" && <button type="button" onClick={() => setStep("reviewed")}>
                  <Icon name="check" />{t("Mark reviewed", "标为已核对")}
                </button>}
                {step !== "flagged" && <button type="button" className="ghost" onClick={() => setStep("flagged")}>
                  <Icon name="history" />{t("Start over", "重新体验")}
                </button>}
              </div>
              {step === "flagged" && <small>{t("Sample reply only. No AI runs in this example.", "这里展示的是示例回复，不会调用 AI。")}</small>}
              {step === "advice" && <small>{t("You edit the file in your own design app.", "请在自己的设计软件里修改海报。")}</small>}
            </section>
          )}
        </div>
      </div>
    </section>
  );
}
