/** Server actions that people other than the owner may call. Every other one is the owner's. */
export const OPEN: Readonly<Record<string, string>> = {
  tasks:
    "createTask updateTask setTaskStatus deleteTask restoreTask bulkUpdateTasks bulkDeleteTasks bulkRestoreTasks createTasks createSubtask updateProjectNotes",
  notes: "createNote updateNote deleteNote listNotes",
  links: "listProjectLinks addProjectLink updateProjectLink deleteProjectLink reorderProjectLinks",
  projects: "renameProject",
  "project-phase": "setProjectPhase listPhaseHistory",
  reports: "listProjectReports getReport",
  attachments:
    "listTaskAttachments createAttachmentUploadUrl commitAttachment addUrlAttachment deleteAttachment signedAttachmentUrl",
  crm: "listProjectPeople searchContacts addNewContactToProject linkContact updateProjectContact unlinkContact updateContact listProjectConversations logInteraction updateInteraction deleteInteraction",
  contacts: "listDirectory getContact getOrganization createOrganization updateOrganization",
  transcript: "getCallTranscript",
  "crm-links": "listPickerProjects listEventLinks",
  calendar: "listCalendarEvents",
  "project-repos": "listProjectRepos",
  money: "getProjectMoney saveProjectMoney saveMoneyLine deleteMoneyLine",
};
