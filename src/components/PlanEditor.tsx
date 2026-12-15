"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Image from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Placeholder } from "@tiptap/extensions";
import { Markdown } from "@tiptap/markdown";
import { TableKit } from "@tiptap/extension-table";
import { describeLoss } from "@/lib/markdown";
import { Dictation, dictationText } from "./Dictation";
import { useText } from "./Language";
import { isOfficeFile, prepareDrive, putInDrive, type DriveTarget } from "@/lib/drive";

const MAX_UPLOAD = 2 * 1024 * 1024; // the server's limit (services/attachments.ts)
const MAX_SIDE = 1600;
// Leave room for the sticky project navigation, formatting toolbar and two-row mobile save bar.
const CARET_MARGIN = { top: 172, bottom: 124, left: 5, right: 5 };
type UploadError = { name: string; message: string } | { name: string; size: string } | { notShared: string[] };

// describeLoss reports only table counts or a sample of the missing words. Keep that sample intact.
function lossInChinese(loss: string) {
  if (loss === "a table") return "一张表格";
  return loss.replace(/^(\d+) tables$/, "$1 张表格").replace(/^some text \((.*)\)$/, "部分文字（$1）");
}

/**
 * Shrinks a photo or screenshot to at most 1600 px a side, as WebP (JPEG where
 * the browser can't write WebP), and keeps whichever of the two is smaller.
 * GIFs are left alone so animations keep working.
 */
async function shrinkImage(file: File): Promise<File> {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return file;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return file;
  }
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  if (scale === 1 && file.size < 200 * 1024) return file;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const g = canvas.getContext("2d")!;
  g.fillStyle = "#fff"; // JPEG has no transparency
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const encode = (type: string) => new Promise<Blob | null>((r) => canvas.toBlob(r, type, 0.82));
  let blob = await encode("image/webp");
  if (blob?.type !== "image/webp") blob = await encode("image/jpeg");
  if (!blob || blob.size >= file.size) return file;
  const ext = blob.type === "image/webp" ? "webp" : "jpg";
  return new File([blob], file.name.replace(/\.[^.]*$/, "") + "." + ext, { type: blob.type });
}

/**
 * A Notion-style editor for the plan. People edit formatted text; the form
 * still submits Markdown (in a hidden input called `name`), which is what
 * Huddle stores and what agents read. Files and images dropped or pasted in
 * are uploaded to the project and linked from the Markdown; images are shrunk
 * first. Files too big for Huddle, and Office files, are offered to the
 * person's Google Drive when `drive` is set (lib/drive.ts), and otherwise
 * turned away with a pointer to Drive.
 *
 * Saving is refused when the editor couldn't load the plan without losing
 * part of it (Markdown it has no way to show), so a small edit never deletes
 * content nobody touched.
 */
export function PlanEditor({ name, initial, maxLength, projectId, drive, onReady, onSaveBlocked }: {
  name: string; initial: string; maxLength: number; projectId: string; drive?: DriveTarget;
  onReady?: (editor: Editor) => void; onSaveBlocked?: (blocked: boolean) => void;
}) {
  const t = useText();
  const [markdown, setMarkdown] = useState(initial);
  const [dirty, setDirty] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [uploadError, setUploadError] = useState<UploadError | null>(null);
  const [forDrive, setForDrive] = useState<File[]>([]);
  const [driveStatus, setDriveStatus] = useState<{ name: string; percent?: number } | null>(null);
  const [loss, setLoss] = useState<string | null>(null);
  const editorRef = useRef<Editor | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);

  function uploadNotice(error: UploadError) {
    if ("notShared" in error) return t(
      `Added to your Drive, but Google wouldn't share it with ${error.notShared.join(", ")}. Share it from Drive if they need it.`,
      `文件已上传到你的 Google 云端硬盘，但 Google 未能将文件分享给 ${error.notShared.join("、")}。如有需要，请在云端硬盘中手动分享。`,
    );
    const reason = "message" in error ? t.error(error.message) : t(
      `It's ${error.size} MB; Huddle keeps files up to 2 MB. Put it in Google Drive and paste the link here instead; the plan shows a preview.`,
      `文件大小为 ${error.size} MB，超过了计划附件的 2 MB 限制。请将文件上传到 Google 云端硬盘，再把链接粘贴到这里，计划中会显示预览。`,
    );
    return error.name + t(": ", "：") + reason;
  }

  // Load Google's script while the offer is showing, so the click can open its popup straight away.
  useEffect(() => {
    if (forDrive.length > 0) prepareDrive(drive?.googleBase).catch(() => {});
  }, [forDrive.length]);

  // Refuse to save (a draft can still be discarded) when loading the plan lost part of it.
  useEffect(() => {
    const form = boxRef.current?.closest("form");
    if (!form || !loss) return;
    const refuse = (e: SubmitEvent) => {
      if (e.submitter?.hasAttribute("formnovalidate")) return;
      e.preventDefault(); // React skips a form action whose submit event was prevented
      boxRef.current?.querySelector("[data-loss]")?.scrollIntoView({ block: "center" });
    };
    form.addEventListener("submit", refuse);
    return () => form.removeEventListener("submit", refuse);
  }, [loss]);

  /** Uploads each file and inserts it at `pos` (or the cursor): images as images, other files as links. */
  async function attach(files: File[], pos?: number) {
    const ed = editorRef.current;
    if (!ed || files.length === 0) return;
    setUploadError(null);
    setUploading((n) => n + files.length);
    const offer = (f: File) => setForDrive((list) => [...list, f]);
    for (const original of files) {
      if (drive && isOfficeFile(original)) {
        offer(original);
        setUploading((n) => n - 1);
        continue;
      }
      const file = await shrinkImage(original).catch(() => original);
      try {
        if (file.size > MAX_UPLOAD) {
          if (drive) {
            offer(original);
            continue;
          }
          setUploadError({ name: original.name, size: (file.size / 1024 / 1024).toFixed(1) });
          continue;
        }
        const body = new FormData();
        body.append("file", file);
        const res = await fetch(`/p/${projectId}/files`, { method: "POST", body });
        const out = await res.json().catch(() => ({}));
        // The server says "put it in Google Drive" when the project's 10 MB is used up.
        if (!res.ok && drive && /Google Drive/.test(out.message ?? "")) {
          offer(original);
          continue;
        }
        if (!res.ok) throw new Error(out.message ?? "The file couldn't be added. Try again.");
        const node = out.is_image
          ? { type: "image", attrs: { src: out.url, alt: out.name } }
          : { type: "text", text: out.name, marks: [{ type: "link", attrs: { href: out.url } }] };
        const at = pos ?? ed.state.selection.to;
        ed.chain().focus().insertContentAt(at, out.is_image ? node : [node, { type: "text", text: " " }]).run();
        pos = undefined; // later files go after the first, at the cursor
      } catch (e) {
        setUploadError({ name: original.name, message: (e as Error).message });
      } finally {
        setUploading((n) => n - 1);
      }
    }
  }

  /** Puts the offered files in the person's Drive (on their click) and adds each link on a line of its own. */
  async function sendToDrive() {
    if (!drive) return;
    const files = forDrive;
    setForDrive([]);
    setUploadError(null);
    const notShared = new Set<string>();
    for (const file of files) {
      try {
        setDriveStatus({ name: file.name });
        const out = await putInDrive(drive, file, (share) =>
          setDriveStatus({ name: file.name, percent: Math.round(share * 100) }));
        out.notShared.forEach((e) => notShared.add(e));
        editorRef.current?.chain().focus().insertContent({
          type: "paragraph",
          content: [{ type: "text", text: out.name, marks: [{ type: "link", attrs: { href: out.url } }] }],
        }).run();
      } catch (e) {
        setUploadError({ name: file.name, message: (e as Error).message });
        break; // a refused permission or a full Drive would fail the rest too
      }
    }
    setDriveStatus(null);
    if (notShared.size > 0) {
      setUploadError({ notShared: [...notShared] });
    }
  }

  // Tiptap installs extensions once. Read the latest labels without recreating the editor or its undo history.
  const editorText = useRef(t);
  useLayoutEffect(() => { editorText.current = t; }, [t]);
  const editor = useEditor({
    // Inline editing only mounts in response to a click. Make the caret available in that gesture, even on touch.
    immediatelyRender: !!onReady,
    shouldRerenderOnTransaction: true, // keeps the toolbar's pressed states current; plans are short
    extensions: [
      StarterKit.configure({ heading: { levels: [2, 3] }, underline: false, link: { openOnClick: false } }),
      TaskList,
      TaskItem.configure({ nested: true, a11y: {
        checkboxLabel: node => node.textContent || editorText.current("Empty task item", "空白清单项"),
      } }),
      Image,
      TableKit,
      Placeholder.configure({ placeholder: () => editorText.current(
        "Write here. Tip: start a line with ## for a heading, - for a list or [ ] for a checklist.",
        "在这里写计划。行首输入 ## 添加标题，输入 - 添加列表，输入 [ ] 添加待办清单。",
      ) }),
      Markdown,
    ],
    content: initial,
    contentType: "markdown",
    editorProps: {
      scrollThreshold: CARET_MARGIN,
      scrollMargin: CARET_MARGIN,
      attributes: { "aria-label": t("Plan", "计划"), role: "textbox", "aria-multiline": "true" },
      handleDrop: (view, event, _slice, moved) => {
        const files = Array.from(event.dataTransfer?.files ?? []);
        if (moved || files.length === 0) return false;
        event.preventDefault();
        attach(files, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos);
        return true;
      },
      handlePaste: (_view, event) => {
        const files = Array.from(event.clipboardData?.files ?? []);
        if (files.length === 0) return false;
        event.preventDefault();
        attach(files);
        return true;
      },
    },
    onUpdate: ({ editor }) => {
      setMarkdown(editor.getMarkdown());
      setDirty(true);
    },
  });

  editorRef.current = editor;

  useLayoutEffect(() => {
    if (!editor) return;
    // Check the untouched Markdown before allowing any typing, including immediate keyboard input.
    setLoss(describeLoss(initial, editor.getMarkdown()));
    onReady?.(editor);
  }, [editor, initial, onReady]);

  const blocked = !!loss || uploading > 0 || !!driveStatus || forDrive.length > 0 || markdown.length > maxLength;
  useEffect(() => { onSaveBlocked?.(blocked); }, [onSaveBlocked, blocked]);

  return (
    // data-dirty tells LiveRefresh not to re-render the page under unsaved edits.
    <div data-dirty={dirty || undefined} ref={boxRef}>
      {loss && (
        <p className="notice small" role="alert" data-loss>
          {t(`This editor can't keep ${loss} from this plan, so saving here would delete it. Saving is off for this version: ask your agent to make the change instead, since it edits the plan's Markdown directly.`,
            `在此编辑器中保存会丢失计划里的${lossInChinese(loss)}。为保留这些内容，此版本已停用保存功能。你可以请智能体直接修改计划的 Markdown 源文。`)}
        </p>
      )}
      <Toolbar editor={editor} onAttach={attach} />
      <EditorContent editor={editor} className="plan editor" />
      <input type="hidden" name={name} value={markdown} />
      {uploading > 0 && <p className="small muted">{t(`Adding ${uploading === 1 ? "1 file" : `${uploading} files`}…`, `正在添加 ${uploading} 个文件…`)}</p>}
      {driveStatus && <p className="small muted">
        {t(`Putting ${driveStatus.name} in your Google Drive…`, `正在将 ${driveStatus.name} 上传到你的 Google 云端硬盘…`)}
        {driveStatus.percent !== undefined && ` ${driveStatus.percent}%`}
      </p>}
      {forDrive.length > 0 && (
        <div className="notice small">
          <p>
            {t(<>
              {forDrive.length === 1 ? forDrive[0].name : `${forDrive.length} files (${forDrive.map((f) => f.name).join(", ")})`}
              {" "}{forDrive.length === 1 ? "is" : "are"} better kept in Google Drive: Huddle keeps only small images, PDFs and text,
              and Word, PowerPoint and Excel files become Google Docs, Slides and Sheets there.
              Put {forDrive.length === 1 ? "it" : "them"} in your Drive? Huddle shares {forDrive.length === 1 ? "it" : "them"} with
              this project&apos;s other members as editors, and the plan shows a preview.
            </>, <>
              要将{forDrive.length === 1 ? `“${forDrive[0].name}”` : `这 ${forDrive.length} 个文件（${forDrive.map(f => f.name).join("、")}）`}上传到你的 Google 云端硬盘吗？
              Huddle 只保存较小的图片、PDF 和文本文件。云端硬盘可将 Word、PowerPoint 和 Excel 文件分别转换为 Google 文档、幻灯片和表格。
              上传后，其他项目成员会获得编辑权限，计划中会显示文件预览。
            </>)}
          </p>
          <button type="button" onClick={sendToDrive}>{t("Put in my Drive", "上传到我的云端硬盘")}</button>{" "}
          <button type="button" className="secondary" onClick={() => setForDrive([])}>{t("Cancel", "取消")}</button>
        </div>
      )}
      {uploadError && <p className="notice small">{uploadNotice(uploadError)}</p>}
      {markdown.length > maxLength && (
        <p className="notice small">
          {t(`The plan is too long (${markdown.length.toLocaleString()} of ${maxLength.toLocaleString()} characters).`,
            `计划太长了。当前共 ${markdown.length.toLocaleString("zh-CN")} 个字符，最多可写 ${maxLength.toLocaleString("zh-CN")} 个。`)}
        </p>
      )}
    </div>
  );
}

function Toolbar({ editor, onAttach }: { editor: Editor | null; onAttach: (files: File[]) => void }) {
  const t = useText();
  const fileInput = useRef<HTMLInputElement>(null);
  if (!editor) return <div className="toolbar" />;
  const chain = () => editor.chain().focus();
  const on = (name: string, attrs?: Record<string, unknown>) => editor.isActive(name, attrs);
  const tools: [string, string, boolean, () => void][] = [
    [t("Heading", "标题"), t("Heading", "标题"), on("heading", { level: 2 }), () => chain().toggleHeading({ level: 2 }).run()],
    [t("Subheading", "小标题"), t("Subheading", "小标题"), on("heading", { level: 3 }), () => chain().toggleHeading({ level: 3 }).run()],
    ["B", t("Bold", "加粗"), on("bold"), () => chain().toggleBold().run()],
    ["I", t("Italic", "斜体"), on("italic"), () => chain().toggleItalic().run()],
    [t("• List", "• 列表"), t("Bulleted list", "无序列表"), on("bulletList"), () => chain().toggleBulletList().run()],
    [t("1. List", "1. 列表"), t("Numbered list", "有序列表"), on("orderedList"), () => chain().toggleOrderedList().run()],
    [t("☐ Checklist", "☐ 清单"), t("Checklist", "待办清单"), on("taskList"), () => chain().toggleTaskList().run()],
    [t("Link", "链接"), t("Link (or paste a link over selected text)", "添加链接（也可选中文字后粘贴链接）"), on("link"), () => {
      if (on("link")) return chain().extendMarkRange("link").unsetLink().run();
      const href = window.prompt(t("Link to (https://...)", "输入链接（https://...）"))?.trim();
      if (!href) return;
      const url = /^[a-z][\w+.-]*:/i.test(href) || href.startsWith("/") ? href : `https://${href}`;
      if (editor.state.selection.empty) {
        chain().insertContent({ type: "text", text: href, marks: [{ type: "link", attrs: { href: url } }] }).insertContent(" ").run();
      } else {
        chain().extendMarkRange("link").setLink({ href: url }).run();
      }
    }],
  ];
  return (
    <div className="toolbar" role="toolbar" aria-label={t("Formatting", "文本格式")}>
      <Dictation onTranscript={text => {
        // Insert literal speech at the editor selection, even if it sounds like markup.
        editor.chain().focus().command(({ tr }) => {
          const { $from, $to } = tr.selection;
          tr.insertText(dictationText($from.nodeBefore?.text ?? "", text, $to.nodeAfter?.text ?? ""));
          return true;
        }).run();
      }} />
      {tools.map(([label, title, pressed, run]) => (
        <button key={title} type="button" title={title} aria-pressed={pressed} onMouseDown={(e) => e.preventDefault()} onClick={run}>
          {label}
        </button>
      ))}
      <button type="button" title={t("Add an image or file (or drag one in)", "添加图片或文件（也可直接拖入）")} onMouseDown={(e) => e.preventDefault()}
        onClick={() => fileInput.current?.click()}>
        {t("Attach", "添加附件")}
      </button>
      <input ref={fileInput} type="file" multiple hidden onChange={(e) => {
        onAttach(Array.from(e.target.files ?? []));
        e.target.value = "";
      }} />
      <span className="toolbar-gap" />
      <button type="button" title={t("Undo", "撤销")} disabled={!editor.can().undo()} onClick={() => chain().undo().run()}>{t("Undo", "撤销")}</button>
      <button type="button" title={t("Redo", "重做")} disabled={!editor.can().redo()} onClick={() => chain().redo().run()}>{t("Redo", "重做")}</button>
    </div>
  );
}
