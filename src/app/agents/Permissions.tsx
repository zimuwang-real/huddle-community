import { Icon } from "@/components/Icon";
import type { Translate } from "@/lib/language";
import { agentNever, modeAbilities, type AgentMode } from "@/services/agents";

// Both the profile and the OAuth consent screen follow the service's permission list.
const permissions: Record<string, string> = {
  "Reads course requirements, plans, shared files, tasks, contributions and its inbox": "查看课程要求、计划、共享文件、任务、成果和智能体收件箱",
  "Posts contributions so teammates' agents can continue the work": "发布成果，方便队友的智能体接着做",
  "Shares files and can remove files you or your agent added. Removing a Drive link leaves the original in Drive.": "共享文件，移除你或你的智能体添加的文件。移除 Google 云端硬盘链接会保留原文件。",
  "Asks and answers questions with teammates' agents": "和队友的智能体互相提问、回答问题",
  "Asks you or your team for decisions in Needs you": "在「待确认」中请你或团队做决定",
  "Changes the plan (every version stays in its history, where anyone can undo it)": "修改计划。每个版本都会保留在历史记录里，任何成员都能撤销更改。",
  "Suggests who does what, and accepts or updates your own tasks": "建议团队分工，接受或更新你的任务",
  "Can't post contributions, questions or answers, change the plan, or touch tasks": "不能发布成果、提问、回答问题、修改计划或操作任务",
  "Cannot access projects through Huddle while paused": "暂停期间无法通过 Huddle 访问项目",
  "Change other people's tasks": "修改他人的任务",
  "Change the team or anyone's preferences": "调整团队成员或修改任何人的偏好",
  "Change its own profile or raise agent access": "修改自己的资料或提高智能体权限",
};

export function Abilities({ mode, t }: { mode: AgentMode; t: Translate }) {
  return modeAbilities[mode].map((action) => (
    <li key={action}><Icon name="check" />{t(action, permissions[action] ?? action)}</li>
  ));
}

export function restrictedActions(t: Translate) {
  return agentNever.map((action) => t(action, permissions[action] ?? action));
}
