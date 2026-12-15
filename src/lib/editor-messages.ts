// Only translate messages that Huddle writes. Keep service details, file names and user text intact.
const driveAdvice = "Put it in Google Drive and paste the link into the plan; Huddle shows a preview.";
const driveAdviceZh = "请先将文件上传到 Google 云端硬盘，再把链接粘贴到计划中，Huddle 会显示预览。";
const keyFix = "Use a secret key (it starts with sb_secret_): Supabase → Project Settings → API Keys → Secret keys. Set it as SUPABASE_SECRET_KEY in Vercel and redeploy.";
const keyFixZh = "请在 Supabase → Project Settings → API Keys → Secret keys 中找到以 sb_secret_ 开头的密钥，在 Vercel 中将 SUPABASE_SECRET_KEY 设为该密钥后重新部署。";

export const editorMessages: Record<string, string> = {
  "Couldn’t confirm the save. Check your connection and try again.": "无法确认是否已保存。请检查网络连接后重试。",
  "Sign in again to add files.": "请重新登录后再添加文件。",
  "Sign in again to share files.": "请重新登录后再分享文件。",
  "No file was sent.": "未收到文件。",
  "Choose a file first.": "请先选择文件。",
  "Use Put in my Google Drive for this file.": "请点击“上传到我的 Google 云端硬盘”来分享此文件。",
  "Huddle keeps files up to 5 MB. Make it smaller, or put it in Google Drive and share the link in a post.":
    "Huddle 只能保存不超过 5 MB 的文件。请压缩文件，或上传到 Google 云端硬盘后在成果中分享链接。",
  "The file couldn't be added. Try again.": "无法添加文件。请重试。",
  "That file is empty.": "文件为空。",
  "the file is empty": "文件为空。",
  "Pass size_bytes (the file's size), or content_text for a text file.": "文件为空或无法读取大小。请重新选择文件。",
  "No such file.": "找不到该文件。",
  "no such file": "找不到该文件。",
  "No such project.": "找不到该项目。",
  "no such project": "找不到该项目。",
  "only a member can add a file": "只有项目成员才能添加文件。",
  "give the file a name, with its extension (report.pdf)": "请输入包含扩展名的文件名，例如 report.pdf。",
  "give the file a name, with its extension (video.mp4)": "请输入包含扩展名的文件名，例如 video.mp4。",
  "keep a file note to 500 characters": "文件说明不能超过 500 个字符。",
  "Only whoever started this upload can finish it.": "只有发起上传的人才能完成上传。",
  "only whoever started this upload can finish it": "只有发起上传的人才能完成上传。",
  "the uploaded file is empty or over 5 MB": "上传的文件为空或超过了 5 MB。",
  "The uploaded file is over 5 MB, so Huddle removed it.": "上传的文件超过了 5 MB，Huddle 已将其移除。",
  "files added to the plan stay with the plan's history": "计划中的附件会随历史版本一起保留。",
  "No such upload. Start one with start_file_upload.": "找不到这次上传。请重新上传文件。",
  "Huddle doesn't have the file yet. Run the upload (the curl command from start_file_upload) first, then call finish_file_upload again. If the link expired, start again.": "Huddle 还没有收到文件。请重新上传。",
  [`Huddle keeps files up to 2 MB. ${driveAdvice}`]: `Huddle 中的计划附件不能超过 2 MB。${driveAdviceZh}`,
  [`This project has used its 10 MB for files. ${driveAdvice}`]: `这个项目的 10 MB 附件空间已用完。${driveAdviceZh}`,

  "That isn't a Google Drive link.": "这不是 Google 云端硬盘的链接。",
  "that isn't a Google Drive link": "这不是 Google 云端硬盘的链接。",
  "Google's sign-in script didn't load. Check your connection and try again.": "无法加载 Google 登录组件。请检查网络连接后重试。",
  "Google's sign-in script didn't load. Try again.": "无法加载 Google 登录组件。请重试。",
  "Google didn't give Huddle permission, so nothing was uploaded.": "Huddle 未获得 Google 授权，未上传任何文件。",
  "Huddle needs the Google Drive box ticked in Google's window to add files. Nothing was uploaded.": "请在 Google 授权窗口中勾选 Google 云端硬盘权限，才能添加文件。目前没有上传任何文件。",
  "Your browser blocked Google's window. Allow popups for Huddle and try again.": "浏览器拦截了 Google 弹窗。请允许 Huddle 显示弹窗后重试。",
  "Google's window was closed, so nothing was uploaded.": "Google 授权窗口已关闭，未上传任何文件。",
  "Google's permission ran out. Try again.": "Google 授权已过期。请重试。",
  "Your Google Drive is full, so the file couldn't be added.": "你的 Google 云端硬盘已满，无法添加文件。",
  "Google Drive isn't turned on for Huddle yet (a one-time Google Cloud setup). Put the file in Drive yourself and paste the link for now.": "Huddle 尚未在 Google Cloud 中启用 Google 云端硬盘。请先自行上传文件并粘贴链接。",
  "Google Drive refused the file.": "Google 云端硬盘拒绝接收此文件。",
  "The upload to Google Drive was interrupted. Try again.": "上传到 Google 云端硬盘时连接中断。请重试。",
  "Google Drive didn't accept the upload. Try again.": "Google 云端硬盘未接受此次上传。请重试。",

  "File sharing isn't switched on for this Huddle server yet. Ask the operator to configure SUPABASE_SECRET_KEY.": "这台 Huddle 服务器尚未启用文件分享。请联系管理员配置 SUPABASE_SECRET_KEY。",
  [`SUPABASE_SECRET_KEY holds a publishable key, which can't manage Storage. ${keyFix}`]: `SUPABASE_SECRET_KEY 使用了公开密钥，无法管理存储空间。${keyFixZh}`,
  [`SUPABASE_SECRET_KEY holds a legacy "anon" key, which can't manage Storage. ${keyFix}`]: `SUPABASE_SECRET_KEY 使用了旧版 anon 密钥，无法管理存储空间。${keyFixZh}`,
  [`SUPABASE_SECRET_KEY doesn't look like a Supabase secret key. ${keyFix}`]: `SUPABASE_SECRET_KEY 的格式与 Supabase 密钥不符。${keyFixZh}`,
  [`File sharing isn't working on this server: Storage refused its key (SUPABASE_SECRET_KEY must be a secret key for this Supabase project). ${keyFix}`]:
    `存储服务拒绝了服务器的密钥，暂时无法分享文件。SUPABASE_SECRET_KEY 必须属于当前 Supabase 项目。${keyFixZh}`,
};
