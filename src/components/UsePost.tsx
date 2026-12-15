import Link from "next/link";
import { Icon } from "./Icon";
import type { Translate } from "@/lib/language";

type Task = {id: string; title: string; state: string};

export function taskPath(project: string, task: string, source?: string) {
  return `/p/${project}/tasks/${task}` + (source ? `?source=${source}` : "");
}

/** A post can feed several parallel tasks. Each owner chooses their own. */
export function UsePost({ tasks, project, source, t }: {
  tasks: Task[]; project: string; source: string; t: Translate;
}) {
  if (!tasks.length) return null;
  const label = t("Use for my task", "用在我的任务中");
  if (tasks.length === 1) return (
    <Link className="use-post small" prefetch={false} href={taskPath(project, tasks[0].id, source)}>
      {label}<Icon name="arrow" size={14} />
    </Link>
  );
  return (
    <details className="choose-task small">
      <summary>{label}</summary>
      {tasks.map(task => <Link key={task.id} className="use-post" prefetch={false}
        href={taskPath(project, task.id, source)}>{task.title}<Icon name="arrow" size={14} /></Link>)}
    </details>
  );
}
