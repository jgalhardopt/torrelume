import "server-only";

/**
 * May this person use the files of a task? (ADR-0032 D7: the service role never decides.)
 *
 * Files are signed, stored and deleted with the service role, which ignores the row rules. So the
 * question is asked first, in the person's own session: a task or attachment they cannot read is not
 * there, and `may_write_task` says whether they may change the task. A file is removed for good, so
 * a person changes or removes only the ones they added.
 */
import { actorOf } from "@/lib/people/actor";
import type { Person } from "@/lib/supabase/session";
import { createClient } from "@/lib/supabase/server";

export type TaskTarget = { readonly task: string } | { readonly attachment: string };

export async function mayUseTask(
  person: Person,
  target: TaskTarget,
  level: "read" | "write",
): Promise<boolean> {
  if (person.role !== "member") return true;
  const supabase = await createClient();

  let taskId: string;
  if ("task" in target) taskId = target.task;
  else {
    const { data } = await supabase
      .from("task_attachments")
      .select("task_id, created_by")
      .eq("id", target.attachment)
      .maybeSingle();
    if (data === null || (level === "write" && data.created_by !== actorOf(person))) return false;
    taskId = data.task_id;
  }

  if (level === "write") {
    const { data, error } = await supabase.rpc("may_write_task", { p_task_id: taskId });
    return error === null && data === true;
  }
  const { data } = await supabase.from("tasks").select("id").eq("id", taskId).maybeSingle();
  return data !== null;
}
