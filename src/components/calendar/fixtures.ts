/** Calendar rows for the component tests (the real row shape). */
import type { CalendarEvent } from "./types";

export function calendarEvent(over: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: "aaaaaaaa-0000-4000-8000-000000000001",
    uid: "aaaaaaaa-0000-4000-8000-000000000001@app.example.com",
    sequence: 0,
    title: "Reunião com o contabilista",
    description_md: null,
    location: null,
    starts_at: "2026-12-09T10:00:00.000Z",
    ends_at: "2026-12-09T11:00:00.000Z",
    all_day: false,
    timezone: "Europe/Lisbon",
    remind_at: null,
    reminded_at: null,
    status: "scheduled",
    invite_status: "sent",
    invite_error: null,
    invite_sent_at: "2026-12-07T10:00:00.000Z",
    project_id: null,
    task_id: null,
    created_by: "owner",
    created_at: "2026-12-07T10:00:00.000Z",
    updated_at: "2026-12-07T10:00:00.000Z",
    ...over,
  };
}
