/**
 * "New task" opens Triage to write in, not to read: whoever opens the drawer for that says so just
 * before, and the drawer then puts the cursor in the title field. A module variable, because from
 * another page the drawer mounts only after the navigation.
 */
let asked = false;

export function askForNewTask(): void {
  asked = true;
}

/** True once for each ask. */
export function takeNewTaskAsk(): boolean {
  const was = asked;
  asked = false;
  return was;
}
