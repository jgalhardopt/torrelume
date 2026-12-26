"use client";

/**
 * ADR-0027 — the project's "Pessoas" and "Conversas", side by side in the slide-over's
 * identity column. One read of the people feeds both: the call form ticks people from the same
 * list Pessoas shows. Like `ProjectLinks`, the sections load their own rows (no Realtime: only
 * the owner writes these until Atlas does).
 */
import { tr } from "@/i18n/crm";
import { useCallback, useEffect, useState } from "react";

import { listProjectPeople, type ProjectPerson } from "@/actions/crm";

import { ProjectConversations } from "./ProjectConversations";
import { ProjectPeople } from "./ProjectPeople";

export function ProjectCrm({ projectId }: { readonly projectId: string }) {
  const [people, setPeople] = useState<readonly ProjectPerson[]>([]);
  const [load, setLoad] = useState<"loading" | "ready" | "failed">("loading");
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const result = await listProjectPeople(projectId);
      if (!result.ok) {
        setError(result.error.message);
        setLoad((current) => (current === "ready" ? current : "failed"));
        return;
      }
      setError(null);
      setPeople(result.people);
      setLoad("ready");
    } catch {
      setError(tr("Connection failed."));
      setLoad((current) => (current === "ready" ? current : "failed"));
    }
  }, [projectId]);

  useEffect(() => {
    void (async () => {
      await reload();
    })();
  }, [reload]);

  return (
    <>
      <ProjectPeople
        projectId={projectId}
        people={people}
        load={load}
        loadError={error}
        onReload={reload}
      />
      <ProjectConversations projectId={projectId} people={people} />
    </>
  );
}
