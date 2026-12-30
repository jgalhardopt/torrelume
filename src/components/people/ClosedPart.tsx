import { tr } from "@/i18n/people";

import { SectionLabel } from "@/components/ui";
import type { Part } from "@/lib/people/presets";

const LABEL: Readonly<Record<Part, string>> = {
  work: tr("Work"),
  docs: tr("Documents"),
  clients: tr("Clients"),
  money: tr("Money"),
};
export const PART_LABEL = LABEL;

/** A part of a project that the reader was not given. It says so: "0 tasks" would be untrue (ADR-0032 D2). */
export function ClosedPart({ part }: { readonly part: Part }) {
  return (
    <section data-testid={`closed-${part}`} className="space-y-1">
      <SectionLabel as="h3">{LABEL[part]}</SectionLabel>
      <p className="text-text-muted text-sm">
        {tr("You do not have access to this part of the project.")}
      </p>
    </section>
  );
}
