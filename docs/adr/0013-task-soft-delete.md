# ADR-0013: tasks are soft-deleted

Status: accepted, September 2026

**Decision.** Deleting a task sets `tasks.deleted_at` and offers "Undo" for a few seconds; restoring clears it. Both write an event.
Every read leaves deleted tasks out, and the live graph treats the change like an archive.

**Consequences.** The id and the history survive an undo. Deleted rows are kept; nothing removes them later.
