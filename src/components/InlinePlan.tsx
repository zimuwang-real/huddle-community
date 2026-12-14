"use client";
import Link from "next/link";
import { useRef, useState, useTransition, type MouseEvent, type ReactNode } from "react";
import type { Editor } from "@tiptap/react";
import { savePlanAction } from "@/app/actions";
import type { DriveTarget } from "@/lib/drive";
import { Icon } from "./Icon";
import { useText } from "./Language";
import { PlanEditor } from "./PlanEditor";
import styles from "./InlinePlan.module.css";

type Props = {
  projectId: string; version: number; body: string; changeSummary: string | null;
  template: boolean; drive?: DriveTarget; draft: ReactNode; children: ReactNode;
};

const blocks = "p,h1,h2,h3,h4,h5,h6,li,td,th,pre";

// Screen coordinates change when the toolbar appears or a folded plan expands.
// Carry the text offset within the clicked block across to the matching editor node.
function caretAtClick(e: MouseEvent<HTMLDivElement>) {
  const block = (e.target as Element).closest(blocks);
  if (!block) return null;
  const text = block.textContent.trim();
  const matches = Array.from(e.currentTarget.querySelectorAll(blocks)).filter(el => el.textContent.trim() === text);
  const pos = document.caretPositionFromPoint?.(e.clientX, e.clientY);
  const prefix = document.createRange();
  prefix.selectNodeContents(block);
  if (pos && block.contains(pos.offsetNode)) {
    prefix.setEnd(pos.offsetNode, pos.offset);
  } else {
    // Older Safari exposes a Range instead of a CaretPosition.
    const range = document.caretRangeFromPoint?.(e.clientX, e.clientY);
    if (range && block.contains(range.startContainer)) prefix.setEnd(range.startContainer, range.startOffset);
  }
  return { text, index: matches.indexOf(block), offset: prefix.toString().trimStart().length };
}

function placeCaret(editor: Editor, caret: ReturnType<typeof caretAtClick>) {
  let at = 1;
  if (caret) {
    let index = 0;
    editor.state.doc.descendants((node, pos) => {
      if (node.isTextblock && node.textContent.trim() === caret.text && index++ === caret.index) {
        at = pos + 1 + Math.min(caret.offset, node.content.size);
      }
    });
  }
  editor.commands.setTextSelection(at);
  editor.view.focus();
  editor.commands.scrollIntoView();
}

type Edit = { body: string; version: number; focus: (editor: Editor) => void };

export function InlinePlan({ projectId, version, body, changeSummary, template, drive, draft, children }: Props) {
  const t = useText();
  const [edit, setEdit] = useState<Edit | null>(null);
  const [error, setError] = useState("");
  const [blocked, setBlocked] = useState(false);
  const [saving, startSaving] = useTransition();
  const trigger = useRef<HTMLButtonElement>(null);

  function begin(e?: MouseEvent<HTMLDivElement>) {
    if (e && ((e.target as Element).closest("a,summary,input,button,.embed") || window.getSelection()?.isCollapsed === false)) return;
    const caret = e ? caretAtClick(e) : null;
    // Freeze both values while editing. A refresh must never advance the base version of unsaved text.
    setEdit({ body, version, focus: editor => placeCaret(editor, caret) });
    setError("");
  }

  function close() {
    setEdit(null);
    requestAnimationFrame(() => trigger.current?.focus());
  }

  return (
    <section id="plan" className="panel">
      <div className="panel-head">
        <h2><Icon name="plan" />{t("Plan", "计划")} <span className="pill quiet" aria-live="polite" title={changeSummary ?? undefined}>v{version}</span></h2>
        <span className="row-gap">
          {!edit && <button className="ghost small" type="button" ref={trigger} onClick={() => begin()}>{t("Click to edit", "点击编辑")}</button>}
          <Link className="button ghost small" href={`/p/${projectId}/plan`}><Icon name="history" size={14} />{t("History", "历史版本")}</Link>
        </span>
      </div>
      {draft}
      {!edit ? (
        <div className={`plan ${styles.read}`} onClick={begin}>
          {template && <p className="small muted">{t("Use this outline or replace it with your own plan.", "你可以沿用这份提纲，也可以直接写下自己的计划。")}</p>}
          {children}
        </div>
      ) : (
        <form className={styles.form} aria-label={t("Edit plan", "编辑计划")} data-dirty inert={saving}
          onKeyDown={e => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
              e.preventDefault();
              e.currentTarget.requestSubmit();
            }
          }}
          onSubmit={e => {
            if (e.defaultPrevented) return;
            e.preventDefault();
            if (saving || blocked) return;
            const form = new FormData(e.currentTarget);
            startSaving(async () => {
              try {
                const result = await savePlanAction(form);
                if (result.error) setError(result.error);
                else close();
              } catch {
                setError("Couldn’t confirm the save. Check your connection and try again.");
              }
            });
          }}>
          <input type="hidden" name="project_id" value={projectId} />
          <input type="hidden" name="based_on" value={edit.version} />
          <PlanEditor name="body" initial={edit.body} maxLength={50000} projectId={projectId} drive={drive}
            onReady={edit.focus} onSaveBlocked={setBlocked} />
          <div className={styles.footer}>
            {error && <div role="alert" className="notice small">{t.error(error)}</div>}
            <div className={styles.actions}>
              <input name="summary" maxLength={300} aria-label={t("What changed, in one line (optional)", "用一句话说明改动（选填）")}
                placeholder={t("What changed? (optional)", "改了什么？（选填）")} />
              <span className="row-gap">
                <button type="button" className="ghost" onClick={close}>{t("Cancel", "取消")}</button>
                <button type="submit" disabled={saving || blocked} aria-keyshortcuts="Control+s Meta+s" title={t("Save (⌘S or Ctrl+S)", "保存（⌘S 或 Ctrl+S）")}>
                  {saving ? t("Saving…", "正在保存…") : t("Save new version", "保存新版本")}
                </button>
              </span>
            </div>
          </div>
        </form>
      )}
    </section>
  );
}
