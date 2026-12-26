import { describe, expect, it } from "vitest";

import { groupReportSeries, isSuperseded, type ReportVersionMeta } from "./series";

const v = (
  over: Partial<ReportVersionMeta> & Pick<ReportVersionMeta, "id" | "series_id" | "version">,
): ReportVersionMeta => ({
  task_id: null,
  title: "R",
  superseded_by: null,
  author_kind: "agent",
  author_agent_id: null,
  created_at: "2026-11-10T10:00:00Z",
  ...over,
});

describe("groupReportSeries", () => {
  it("groups versions, newest first, the current one being what nothing supersedes", () => {
    const series = groupReportSeries([
      v({
        id: "a1",
        series_id: "a",
        version: 1,
        superseded_by: "a2",
        created_at: "2026-11-09T10:00:00Z",
      }),
      v({ id: "a2", series_id: "a", version: 2, created_at: "2026-11-10T09:00:00Z" }),
      v({ id: "b1", series_id: "b", version: 1, created_at: "2026-11-10T11:00:00Z" }),
    ]);
    expect(series.map((s) => s.seriesId)).toEqual(["b", "a"]);
    const a = series[1];
    expect(a?.latest.id).toBe("a2");
    expect(a?.versions.map((x) => x.id)).toEqual(["a2", "a1"]);
    expect(a && isSuperseded(a.versions[1]!, a)).toBe(true);
    expect(a && isSuperseded(a.versions[0]!, a)).toBe(false);
  });

  it("mid-write (two rows without superseded_by) the highest version is current", () => {
    const [s] = groupReportSeries([
      v({ id: "x1", series_id: "x", version: 1 }),
      v({ id: "x2", series_id: "x", version: 2 }),
    ]);
    expect(s?.latest.id).toBe("x2");
    expect(s && isSuperseded(s.versions[1]!, s)).toBe(true);
  });
});
