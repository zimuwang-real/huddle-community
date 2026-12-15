import { agentMessages } from "./agent-messages";
import { editorMessages } from "./editor-messages";

// Server actions and the connector share services. Translate only known UI errors at display time.
const messages: Record<string, string> = {
  ...agentMessages,
  ...editorMessages,
  "Something went wrong. Please try again.": "出错了，请重试。",
  "You don't have permission to do that.": "你没有权限执行此操作。",
  "Not found.": "找不到该内容。",
  "Someone changed it at the same time. Read it again and retry.": "其他人刚刚修改了内容，请查看最新版本后重试。",
  "That already exists.": "该内容已存在。",
  "It refers to something that isn't in this project.": "引用的内容不在此项目中。",
  "Some input was missing, too long or malformed.": "请检查是否有遗漏、内容过长或格式不正确。",
  "You are not a member of this project.": "你不是这个项目的成员。",
  "you are not a member of this project": "你不是这个项目的成员。",
  "this invite link is invalid or expired": "邀请链接无效或已过期。",
  "This invite link didn't work.": "无法通过此邀请链接加入。",
  "Give the project a title (up to 200 characters).": "请填写项目名称，最多 200 个字符。",
  "Give it a title (up to 200 characters).": "请填写标题，最多 200 个字符。",
  "Add a file or paste text, not both at once.": "请在上传文件和粘贴文本之间选择一种方式。",
  "Paste some text or choose a file.": "请粘贴文本或选择一个文件。",
  "That file is over 4 MB. Upload a smaller file or paste the relevant part.": "文件超过 4 MB。请上传较小的文件，或粘贴相关内容。",
  "Couldn't read that PDF. Try another copy, or paste its text instead.": "无法读取这份 PDF。请更换文件，或直接粘贴文本。",
  "Upload a PDF or a text file (.txt, .md, .csv). For Word or Google Docs, export as PDF or paste the text.": "请上传 PDF 或文本文件（.txt、.md、.csv）。如使用 Word 或 Google 文档，请导出为 PDF 或直接粘贴文本。",
  "That file has no text Huddle can read (it may be a scanned image). Paste the text instead.": "文件中没有可读取的文本，可能是扫描件。请直接粘贴文本。",
  "That item was already removed.": "该内容已移除。",
  "Keep each preference under 500 characters.": "每项偏好最多 500 个字符。",
  "Keep the notes under 1,000 characters.": "备注最多 1,000 个字符。",
  "Huddle couldn’t confirm the planning request. Check its status before retrying.": "无法确认规划请求是否已送达，请先查看请求状态再重试。",
  "This project has no current plan.": "这个项目还没有计划。",
  "The plan can't be empty.": "计划不能为空。",
  "The plan is too long (50,000 characters max).": "计划过长，最多 50,000 个字符。",
  "Someone saved a new version of the plan while you were editing. Copy your changes, reload the page, and add them to the new version.": "你编辑时，队友保存了新版计划。请先复制你的改动，再刷新页面，把改动添加到新版本中。",
  "That plan version doesn't exist.": "找不到这个版本的计划。",
  "That version is already the current plan.": "这个版本已经是当前计划。",
  "Reload the plan to get its current version.": "请刷新页面，获取最新计划。",
  "Couldn’t save your plan. Please try again.": "无法保存计划，请重试。",
  "Pick an answer or write your own.": "请选择一个答案或自行填写。",
  "Pick a date.": "请选择日期。",
  "Pick a time, or leave it empty for the end of the day.": "请选择时间。留空表示当天结束时截止。",
  "Pick a date for that time.": "请为这个时间选择日期。",
  "That isn't a date.": "日期无效。",
  "Choose Accept or Decline for a task first.": "请先选择接受或拒绝一项任务。",
  "Each task you keep needs a title (up to 200 characters).": "请为每项保留的任务填写标题，最多 200 个字符。",
  "A task's details are too long.": "任务详情过长。",
  "That owner isn't a member of this project.": "这位负责人不是项目成员。",
  "Someone reviewed these suggestions at the same time. Reload and try again.": "其他人已处理这些建议，请刷新后重试。",
  "Only the person a task is for can accept or decline it.": "只有被分配这项任务的人才能接受或拒绝它。",
  "This task was already accepted or declined. Reload to see it.": "该任务已被接受或拒绝，请刷新查看。",
  "Give the task a title (up to 200 characters).": "请填写任务标题，最多 200 个字符。",
  "Task not found.": "找不到任务。",
  "Task not found in this project.": "此项目中没有这项任务。",
  "Someone changed this task at the same time. Reload and try again.": "其他人刚刚修改了这项任务，请刷新后重试。",
  "this task is already yours": "这项任务已经由你负责。",
  "this task is already finished": "这项任务已经完成。",
  "this task isn't being handed to you (or the offer was taken back, or someone else took it)": "无法接手此任务。可能已撤回、被其他人接手或交给了其他人。",
  "you haven't asked to take this task over": "你还没有申请接手这项任务。",
};

export function translateError(message: string) {
  if (typeof message !== "string") return messages["Something went wrong. Please try again."];
  if (Object.hasOwn(messages, message)) return messages[message];
  return message
    .replace(/^Google Drive refused the file: /, "Google 云端硬盘拒绝接收此文件。")
    .replace(/^only (.+) \(who added it\) or their agent can remove this file$/, "只有上传者 $1 或其智能体可以移除此文件。")
    .replace(/^this project has used (\d+) MB of its 250 MB for shared files\.?( Remove files the team no longer needs \(the Files section on the project page\), or share a link instead\.)?$/, "共享文件已用 $1 MB，总容量为 250 MB。请在项目的文件区移除不再需要的文件，或分享链接。")
    .replace(/^Claude answered with error (\d+)\. Try again in a minute\.$/, "Claude 返回错误 $1。请稍等一分钟再试。")
    .replace(/^That's ([\d,]+) characters; the limit is ([\d,]+)\. Split it or keep the relevant part\.$/, "共 $1 个字符，上限为 $2。请拆分内容或只保留相关部分。")
    .replace(/^That's (\d+) changes in the last minute, the most Huddle allows\. Wait a minute and try again\.$/, "过去一分钟内已更改 $1 次，达到上限。请稍等一分钟再试。")
    .replace(/^That's (\d+) changes in the last day, the most Huddle allows\. Try again tomorrow\.$/, "过去一天内已更改 $1 次，达到上限。请明天再试。");
}
