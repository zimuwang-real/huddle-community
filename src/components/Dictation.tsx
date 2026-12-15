"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useText } from "./Language";
import styles from "./Dictation.module.css";

type Props = { disabled?: boolean; label?: string } & (
  | { targetId: string; onTranscript?: never }
  | { onTranscript: (text: string) => void; targetId?: never }
);

// TypeScript's DOM library includes recognition results, but not the controller.
type Recognition = {
  lang: string;
  interimResults: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult?: (event: { results: SpeechRecognitionResultList }) => void;
  onerror?: (event: { error: string }) => void;
  onend?: () => void;
};
type Engine = new () => Recognition;
function engine() {
  const w = window as Window & { SpeechRecognition?: Engine; webkitSpeechRecognition?: Engine };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

const errors = {
  unavailable: ["This field is no longer available.", "此输入框已无法使用。"],
  tooLong: ["That’s longer than this field allows. Try a shorter phrase.", "内容超出字数限制。请试着说短一些。"],
  timeout: ["Dictation timed out. Try a shorter phrase.", "语音输入超时。请试着说短一些。"],
  blocked: ["Microphone access was blocked. Check your browser permissions.", "无法使用麦克风。请检查浏览器的麦克风权限。"],
  noSpeech: ["No speech detected. Try again in a quieter spot.", "没有听到说话声。请换个安静的地方再试。"],
  failed: ["Dictation is unavailable. Check your microphone and connection.", "语音输入暂时不可用。请检查麦克风和网络连接。"],
  start: ["Couldn’t start dictation. Check your microphone permissions.", "无法启动语音输入。请检查麦克风权限。"],
} as const;

/** Add spaces at word boundaries, leaving punctuation and CJK text alone. */
export function dictationText(before: string, text: string, after: string) {
  const space = (a: string, b: string) => /[\p{Script=Latin}\d]$/u.test(a) && /^[\p{Script=Latin}\d]/u.test(b) ? " " : "";
  return space(before, text) + text + space(text, after);
}

function insert(id: string, text: string): keyof typeof errors | undefined {
  const field = document.getElementById(id);
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) || field.disabled || field.readOnly) {
    return "unavailable";
  }
  const start = field.selectionStart ?? field.value.length;
  const end = field.selectionEnd ?? start;
  const value = dictationText(field.value.slice(0, start), text, field.value.slice(end));
  if (field.maxLength >= 0 && field.value.length - (end - start) + value.length > field.maxLength) {
    return "tooLong";
  }
  field.setRangeText(value, start, end, "end");
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

/** One utterance per gesture. Only text goes into the draft, never directly to a server action. */
export function Dictation({ targetId, onTranscript, label, disabled }: Props) {
  const t = useText();
  const fallback = t("You can also use your keyboard’s dictation feature.", "你也可以使用键盘自带的语音输入功能。");
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useId();
  const current = useRef<Recognition | null>(null);
  const [ready, setReady] = useState(false);
  const [phase, setPhase] = useState<"idle" | "listening" | "finishing">("idle");
  const [preview, setPreview] = useState("");
  const [error, setError] = useState<keyof typeof errors | null>(null);
  const active = phase !== "idle";

  function abort() {
    const session = current.current;
    current.current = null; // ignore even a late result delivered after cancellation
    session?.abort();
    setPhase("idle");
  }

  useEffect(() => {
    setReady(true);
    return () => {
      const session = current.current;
      current.current = null;
      session?.abort();
    };
  }, []);

  useEffect(() => {
    if (!active) return;
    const cancel = () => { abort(); dialog.current?.close(); };
    const hide = () => { if (document.hidden) cancel(); };
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", cancel);
    const timer = window.setTimeout(() => {
      abort();
      setError("timeout");
    }, phase === "finishing" ? 10000 : 60000);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      window.removeEventListener("pagehide", cancel);
      window.clearTimeout(timer);
    };
  }, [active, phase]);

  const Speech = ready && engine();
  function listen() {
    if (!Speech || current.current || document.hidden) return;
    setPreview("");
    setError(null);
    try {
      const session = new Speech();
      current.current = session;
      session.lang = t(navigator.language, "zh-CN");
      session.interimResults = true;
      let final = "";
      session.onresult = ({ results }) => {
        if (current.current !== session) return;
        const phrases = Array.from(results);
        final = phrases.filter(r => r.isFinal).map(r => r[0].transcript).join("").trim();
        setPreview(phrases.map(r => r[0].transcript).join(""));
      };
      session.onerror = ({ error }) => {
        if (current.current !== session) return;
        abort();
        setError(error === "not-allowed" || error === "service-not-allowed" ? "blocked"
          : error === "no-speech" ? "noSpeech" : "failed");
      };
      session.onend = () => {
        if (current.current !== session) return;
        current.current = null;
        setPhase("idle");
        if (!final) return setError("noSpeech");
        const problem = targetId !== undefined && insert(targetId, final);
        if (problem) return setError(problem);
        dialog.current?.close();
        if (targetId !== undefined) document.getElementById(targetId)?.focus();
        else onTranscript(final);
      };
      setPhase("listening");
      session.start();
    } catch {
      abort();
      setError("start");
    }
  }

  return (
    <span className={styles.control} data-dirty={active || undefined}>
      <button type="button" className="ghost small" aria-haspopup="dialog" aria-controls={targetId}
        disabled={disabled || !ready} onClick={() => { setError(null); setPreview(""); dialog.current?.showModal(); }}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
          <rect x="9" y="2" width="6" height="13" rx="3" />
          <path d="M5 11a7 7 0 0 0 14 0M12 18v4M9 22h6" />
        </svg>
        {label ?? t("Dictate", "语音输入")}
      </button>
      {ready && createPortal(
        <dialog className={styles.dialog} ref={dialog} aria-labelledby={title} onCancel={abort}
          onKeyDown={e => e.stopPropagation()}>
          <h2 id={title}>{t("Voice typing", "语音输入")}</h2>
          <p className="small muted">{Speech
            ? t("Your browser may send audio to its speech service. Huddle adds the text to your draft for you to review.",
              "浏览器可能会将音频发送给语音识别服务。Huddle 会把识别出的文字放进草稿，供你检查。")
            : t("This browser doesn’t support voice typing. ", "此浏览器不支持语音输入。") + fallback}</p>
          <div role="status">
            {active && <strong className={styles.live}>{phase === "listening" ? t("Listening…", "正在听…") : t("Finishing…", "正在识别…")}</strong>}
            {preview && <p className={styles.preview}>{preview}</p>}
            {error && <p className="notice small">{t(errors[error][0], errors[error][1])}{t(" ", "")}{fallback}</p>}
          </div>
          <div className={styles.actions}>
            <button className="secondary" type="button" onClick={() => { abort(); dialog.current?.close(); }}>{Speech ? t("Cancel", "取消") : t("Close", "关闭")}</button>
            {Speech && (active
              ? <button type="button" disabled={phase === "finishing"} onClick={() => { setPhase("finishing"); current.current?.stop(); }}>{t("Stop", "停止")}</button>
              : <button type="button" onClick={listen}>{t("Start listening", "开始说话")}</button>)}
          </div>
        </dialog>, document.body)}
    </span>
  );
}
