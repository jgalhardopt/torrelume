/**
 * Where a search hit goes.
 *
 * A task hit used to link to `/?view=list&q=<title>`, which searched for the title instead of
 * opening the task. The slide-over deep link is `?project=<id>&task=<id>`; an inbox task has no
 * project, so it keeps the list-search fallback where its title is the only handle.
 */

export interface SearchTaskLink {
  readonly id: string;
  readonly title: string;
  readonly project_id: string | null;
}

export function searchTaskHref(task: SearchTaskLink): string {
  if (task.project_id === null) {
    return `/?view=list&q=${encodeURIComponent(task.title)}`;
  }
  return `/?project=${task.project_id}&task=${task.id}`;
}
