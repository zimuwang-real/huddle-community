"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { prepareDrive, putInDrive, type DriveTarget } from "@/lib/drive";
import { Icon } from "./Icon";
import { useText } from "./Language";

const MAX = 5 * 1024 * 1024; // the server's limit (src/lib/storage.ts)

const mb = (bytes: number) => `${(bytes / 1048576).toFixed(1)} MB`;
type Progress = "starting" | "saving" | { name: string; drive?: boolean; percent?: number };

/**
 * Share a file with the team: the server hands out a signed link, the browser uploads the file
 * straight to Storage (so big files don't pass through the app), and the server then lists it.
 * A file over 5 MB goes, on the person's click, to their own Google Drive (lib/drive.ts), shared
 * with their teammates, and Huddle lists its link (Huddle keeps the text and light files, Drive the rest).
 */
export function ShareFile({ projectId, drive, storageOn = true }: { projectId: string; drive?: DriveTarget; storageOn?: boolean }) {
  const t = useText();
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [note, setNote] = useState("");
  const [big, setBig] = useState<File | null>(null);
  const [busy, setBusy] = useState<Progress | null>(null);
  const [error, setError] = useState<string | number | null>(null);
  const [notShared, setNotShared] = useState<string[]>([]);
  const noteLabel = t("What's in it (optional)", "文件说明（选填）");
  const driveLabel = t("Put in my Google Drive", "上传到我的 Google 云端硬盘");

  function progress(status: Progress) {
    if (status === "starting") return t("Starting…", "正在准备…");
    if (status === "saving") return t("Saving…", "正在保存…");
    if (!status.drive) return t(`Uploading ${status.name}…`, `正在上传 ${status.name}…`);
    return t(`Putting ${status.name} in your Google Drive…`, `正在将 ${status.name} 上传到你的 Google 云端硬盘…`)
      + (status.percent === undefined ? "" : ` ${status.percent}%`);
  }

  async function call(body: object) {
    const res = await fetch(`/p/${projectId}/shared-files`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message ?? "Something went wrong. Please try again.");
    return data;
  }

  function done() {
    if (input.current) input.current.value = "";
    setNote("");
    setBig(null);
    router.refresh();
  }

  /** Files Huddle won't keep itself: over 5 MB, or any file while its own storage is off. */
  const forDrive = (file: File) => file.size > MAX || !storageOn;

  /** On choosing a file: one for Drive gets the offer, and Google's script loads ahead of the click. */
  function chosen() {
    const file = input.current?.files?.[0];
    setError(null);
    setNotShared([]);
    setBig(file && forDrive(file) ? file : null);
    if (file && forDrive(file) && drive) prepareDrive(drive.googleBase).catch(() => {});
  }

  async function share() {
    const file = input.current?.files?.[0];
    if (!file) return setError("Choose a file first.");
    if (forDrive(file)) {
      return setError(drive ? "Use Put in my Google Drive for this file."
        : "Huddle keeps files up to 5 MB. Make it smaller, or put it in Google Drive and share the link in a post.");
    }
    setError(null);
    try {
      setBusy("starting");
      const started = await call({ step: "start", name: file.name, size: file.size, type: file.type, note });
      setBusy({ name: file.name });
      const put = await fetch(started.upload.url, { method: "PUT", headers: started.upload.headers, body: file });
      if (!put.ok) return setError(put.status);
      setBusy("saving");
      await call({ step: "finish", file_id: started.file_id });
      done();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(null);
    }
  }

  async function toDrive() {
    if (!big || !drive) return;
    setError(null);
    setNotShared([]);
    try {
      setBusy({ name: big.name, drive: true });
      const out = await putInDrive(drive, big, (share) =>
        setBusy({ name: big.name, drive: true, percent: Math.round(share * 100) }));
      setBusy("saving");
      await call({ step: "drive", name: big.name, size: big.size, type: big.type, url: out.url, note });
      setNotShared(out.notShared);
      done();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="share-file">
      <label className="small" htmlFor="sf-file">
        {storageOn
          ? t(`Share a file with your team (up to 5 MB${drive ? "; bigger files go to your Google Drive" : ""})`,
            `分享文件给团队（单个文件最多 5 MB${drive ? "，更大的文件可上传到你的 Google 云端硬盘" : ""}）`)
          : t("Share a file with your team (it goes to your Google Drive)", "分享文件给团队（文件将上传到你的 Google 云端硬盘）")}
      </label>
      <input id="sf-file" ref={input} type="file" disabled={!!busy} onChange={chosen} />
      <input id="sf-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} disabled={!!busy}
        placeholder={noteLabel} aria-label={noteLabel} />
      {big && drive ? (
        <>
          {storageOn && (
            <p className="small" style={{ margin: 0 }}>
              {t(`${big.name} is ${mb(big.size)}, over Huddle's 5 MB. It can go in your Google Drive, shared with your teammates as editors, and be listed here.`,
                `${big.name} 的大小为 ${mb(big.size)}，超过了 Huddle 的 5 MB 限制。你可以把文件上传到自己的 Google 云端硬盘。团队成员将获得编辑权限，文件链接会显示在这里。`)}
            </p>
          )}
          <button type="button" className="secondary block" onClick={toDrive} disabled={!!busy}>
            <Icon name="plus" size={14} />{busy ? progress(busy) : driveLabel}
          </button>
        </>
      ) : (
        <button type="button" className="secondary block" onClick={share} disabled={!!busy}>
          <Icon name="plus" size={14} />{busy ? progress(busy) : t("Share file", "分享文件")}
        </button>
      )}
      {error !== null && <p className="warn-text small" role="alert" style={{ margin: 0 }}>
        {typeof error === "number"
          ? t(`The upload didn't go through (${error}). Please try again.`, `文件上传失败（${error}）。请重试。`)
          : t.error(error)}
      </p>}
      {notShared.length > 0 && <p className="warn-text small" role="status" style={{ margin: 0 }}>
        {t(`It's in your Drive and listed here, but Google couldn't share it with ${notShared.join(", ")}. Share it with them in Drive.`,
          `文件已上传到你的 Google 云端硬盘并列在这里，但 Google 未能将文件分享给 ${notShared.join("、")}。请在云端硬盘中手动分享。`)}
      </p>}
    </div>
  );
}
