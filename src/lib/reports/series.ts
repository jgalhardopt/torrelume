/**
 * Report versions grouped into series for the project card's "Relatórios" tab.
 *
 * Every version is its own row (migration 041): `series_id` groups them, `version` counts them and
 * `superseded_by` points from an old version to the one that replaced it. The current version is
 * the one nothing supersedes; when the data is mid-write (two rows without `superseded_by`), the
 * highest version wins, so the tab never shows an older text as current.
 */
export interface ReportVersionMeta {
  readonly id: string;
  readonly series_id: string;
  readonly version: number;
  readonly task_id: string | null;
  readonly title: string;
  readonly superseded_by: string | null;
  readonly author_kind: "owner" | "agent";
  readonly author_agent_id: string | null;
  readonly created_at: string;
}

export interface ReportSeries<T extends ReportVersionMeta = ReportVersionMeta> {
  readonly seriesId: string;
  /** The current version. */
  readonly latest: T;
  /** Every version, newest first. */
  readonly versions: readonly T[];
}

export function groupReportSeries<T extends ReportVersionMeta>(
  reports: readonly T[],
): ReportSeries<T>[] {
  const bySeries = new Map<string, T[]>();
  for (const report of reports) {
    const bucket = bySeries.get(report.series_id);
    if (bucket === undefined) bySeries.set(report.series_id, [report]);
    else bucket.push(report);
  }

  const series: ReportSeries<T>[] = [];
  for (const [seriesId, rows] of bySeries) {
    const versions = [...rows].sort((a, b) => b.version - a.version);
    const current = versions.filter((row) => row.superseded_by === null);
    const latest = current[0] ?? versions[0];
    if (latest === undefined) continue;
    series.push({ seriesId, latest, versions });
  }

  // The series whose current version is newest comes first.
  return series.sort(
    (a, b) =>
      Date.parse(b.latest.created_at) - Date.parse(a.latest.created_at) ||
      a.seriesId.localeCompare(b.seriesId),
  );
}

/** A version is superseded when something replaced it (or a newer version exists in its series). */
export function isSuperseded(version: ReportVersionMeta, series: ReportSeries): boolean {
  return version.superseded_by !== null || version.id !== series.latest.id;
}
