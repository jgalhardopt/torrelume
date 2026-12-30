"use client";

/**
 * Who can open this project, on the project itself (ADR-0032 D3). The owner's, and drawn only once there is
 * somebody to give access to (D13): until then the project panel is as it always was.
 */
import { tr } from "@/i18n/people";
import { useCallback, useEffect, useState } from "react";

import { getDirectory } from "@/actions/people";
import { useViewer } from "@/components/people/viewer-context";
import { BUTTON, BUTTON_QUIET, ErrorState, SectionLabel, Skeleton } from "@/components/ui";
import type { Directory, Grant } from "@/lib/people/directory";
import { safeAction } from "@/lib/safe-action";
import { GrantForm } from "./GrantForm";
import { GrantList } from "./GrantList";
import { describeLevels } from "./labels";

export function ProjectAccess({ projectId }: { readonly projectId: string }) {
  const viewer = useViewer();
  const shown = viewer.role === "owner" && Object.keys(viewer.names ?? {}).length > 0;
  return shown ? <AccessSection projectId={projectId} /> : null;
}

function AccessSection({ projectId }: { readonly projectId: string }) {
  const [directory, setDirectory] = useState<Directory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const reload = useCallback(async (): Promise<void> => {
    const result = await safeAction(() => getDirectory());
    if (result.ok) {
      setDirectory(result.directory);
      setError(null);
    } else setError(result.error.message);
  }, []);
  useEffect(() => {
    void (async () => {
      await reload();
    })();
  }, [reload]);

  const subject = (grant: Grant): string =>
    grant.personId !== null
      ? (directory?.people.find((person) => person.id === grant.personId)?.name ?? "")
      : tr("{department} (department)", {
          department: directory?.departments.find((team) => team.id === grant.teamId)?.name ?? "",
        });
  const here = directory?.grants.filter((grant) => grant.projectId === projectId) ?? [];
  const everywhere = directory?.grants.filter((grant) => grant.projectId === null) ?? [];

  return (
    <section data-testid="project-access" className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <SectionLabel as="h3">{tr("Who can open it")}</SectionLabel>
        {directory === null || adding ? null : (
          <button type="button" className={BUTTON_QUIET} onClick={() => setAdding(true)}>
            {tr("Give access")}
          </button>
        )}
      </div>
      {error !== null ? (
        <ErrorState
          title={error}
          action={
            <button type="button" className={BUTTON} onClick={() => void reload()}>
              {tr("Try again")}
            </button>
          }
        />
      ) : directory === null ? (
        <Skeleton lines={2} label={tr("Loading who has access")} />
      ) : (
        <>
          {here.length === 0 && everywhere.length === 0 ? (
            <p className="text-text-muted text-sm">{tr("Only you.")}</p>
          ) : null}
          <GrantList
            directory={directory}
            grants={here}
            title={subject}
            onChanged={() => void reload()}
          />
          {everywhere.length === 0 ? null : (
            <ul className="divide-border/70 divide-y" data-testid="access-everywhere">
              {everywhere.map((grant) => (
                <li key={grant.id} className="py-2">
                  <p className="text-text text-sm font-medium wrap-anywhere">{subject(grant)}</p>
                  <p className="text-text-muted text-xs">
                    {tr("Has every project. Change it in Settings, People.")}{" "}
                    {describeLevels(grant)}
                  </p>
                </li>
              ))}
            </ul>
          )}
          {adding ? (
            <GrantForm
              directory={directory}
              projectId={projectId}
              onCancel={() => setAdding(false)}
              onDone={() => {
                setAdding(false);
                void reload();
              }}
            />
          ) : null}
        </>
      )}
    </section>
  );
}
