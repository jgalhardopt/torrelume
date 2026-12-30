import { tr } from "@/i18n/people";
import { PARTS, presetOf, type AccessLevel, type AccessLevels } from "@/lib/people/presets";

import { PART_LABEL } from "./ClosedPart";

type PresetName = ReturnType<typeof presetOf>;

export const LEVEL_LABEL: Readonly<Record<AccessLevel, string>> = {
  none: tr("Closed"),
  read: tr("Read"),
  write: tr("Read and change"),
};

export const PRESET_LABEL: Readonly<Record<PresetName, string>> = {
  lead: tr("Lead"),
  team: tr("Team"),
  accounts: tr("Accounts"),
  reader: tr("Reader"),
  custom: tr("Custom"),
};

export const PRESET_HINT: Readonly<Record<PresetName, string>> = {
  lead: tr("Runs the project: everything but money."),
  team: tr("Works on it: tasks and documents. No clients and no money."),
  accounts: tr("Reads everything and keeps the money."),
  reader: tr("Reads tasks and documents, and changes nothing."),
  custom: tr("Your own choice of parts."),
};

/** "Work: read and change · Documents: read", or that only the base is open. */
export function describeLevels(levels: AccessLevels): string {
  const open = PARTS.filter((part) => levels[part] !== "none").map(
    (part) => `${PART_LABEL[part]}: ${LEVEL_LABEL[levels[part]].toLowerCase()}`,
  );
  return open.length === 0 ? tr("Only the project's own texts") : open.join(", ");
}
