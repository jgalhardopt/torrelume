/**
 * The old slide-over control classes, now thin re-exports of the
 * kit in `@/components/ui`. They used to be 10–11 px mono capitals; every screen that still
 * imports them from here (boards, regions, the canvas edge editor, sentinel, settings, share)
 * gets the kit's sentence-case, 36 px controls without an import change. New code imports from
 * `@/components/ui` directly.
 */
export { BUTTON, BUTTON_DANGER, BUTTON_PRIMARY, BUTTON_QUIET, FIELD } from "@/components/ui";

/** A field label: the kit's `FIELD_LABEL` (the `label` utility as a block). */
export { FIELD_LABEL as LABEL } from "@/components/ui";

/** The label over a group: the `label` utility, what `SectionLabel` renders. */
export const SECTION_TITLE = "label";
