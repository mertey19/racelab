"use client";
import {
  fields,
  exportReport,
  resourceSample,
  usageText,
  num,
  pct,
  stats,
  type Frame,
  metric,
} from "./model";

const labels: Record<string, string> = {
  RPS: "Throughput · req/s",
  QueueMS: "Queue end-to-end · ms",
  Mean: "Average · ms",
  P50: "P50 · ms",
  P95: "P95 · ms",
  P99: "P99 · ms",
  Recovery: "Recovery lag · ms",
  Elapsed: "Elapsed · s",
  Repeated: "Repeated keys",
  Duplicates: "Duplicate rows",
  Queries: "App SQL commands",
  WorkerQueries: "Worker reservation SQL",
};
export function Report({ rows }: { rows: Frame[] }) {
  if (!rows.length) return <p>Results will appear here when a run ends.</p>;
  const groups = Array.from(new Set(rows.map((run) => run.Config.Variant))).map(
    (key) => rows.filter((run) => run.Config.Variant === key),
  );
  return (
    <section className="report">
      <div className="row">
        <h3>{rows[0].Config.Name}</h3>
        {["json", "csv", "md"].map((format) => (
          <button key={format} onClick={() => exportReport(rows, format)}>
            {format.toUpperCase()}
          </button>
        ))}
      </div>
      <p>
        Values show the mean ± population standard deviation across runs.
        Accepted counts queued orders. Confirmed counts booked seats.
      </p>
      <table>
        <thead>
          <tr>
            <th>Measurement</th>
            {groups.map(([run, ...rest]) => (
              <th key={run.ID}>
                {run.Config.Variant} · {run.Config.Method} ·{" "}
                {run.Config.Instances}{" "}
                {run.Config.Instances === 1 ? "app" : "apps"} · n=
                {rest.length + 1}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {fields.map((field) => (
            <tr key={field}>
              <td>{labels[field] ?? field}</td>
              {groups.map((group) => {
                const values = group.map((run) => metric(run, field));
                if (values.some((value) => value === null))
                  return <td key={group[0].ID}>N/A</td>;
                const { mean, sd } = stats(
                  values.filter((value) => value !== null),
                );
                return (
                  <td key={group[0].ID}>
                    {num(mean, 3)}
                    {group.length > 1 ? " ± " + num(sd, 3) : ""}
                  </td>
                );
              })}
            </tr>
          ))}
          {["Cache hit ratio", "Error rate"].map((label, i) => (
            <tr key={label}>
              <td>{label}</td>
              {groups.map((group) => (
                <td key={group[0].ID}>
                  {pct(
                    group.reduce(
                      (sum, run) => sum + (i ? run.Errors : run.Hits),
                      0,
                    ),
                    group.reduce(
                      (sum, run) => sum + (i ? run.Completed : run.Lookups),
                      0,
                    ),
                  )}
                </td>
              ))}
            </tr>
          ))}
          <tr>
            <td>First response after recovery · ms</td>
            {groups.map((group) => (
              <td key={group[0].ID}>
                {group
                  .map((run) => num(metric(run, "RecoveryMS"), 2))
                  .join(" / ")}
              </td>
            ))}
          </tr>
          {[
            "Gateway",
            ...Array.from(
              new Set(
                rows.flatMap((run) => run.Nodes.map((node) => node.Name)),
              ),
            ),
            "Workers",
          ].map((name) => {
            const samples = rows.map((run) => resourceSample(run, name));
            if (
              name !== "Gateway" &&
              !samples.some((usage) => usage && !usage.Shared)
            )
              return null;
            return (
              <tr key={name}>
                <td>{name} · CPU / RSS</td>
                {groups.map((group) => (
                  <td key={group[0].ID}>
                    {group
                      .map((run) => usageText(resourceSample(run, name)))
                      .join(" · ")}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      {rows.map((run) => (
        <details key={run.ID}>
          <summary>
            {run.Config.Variant} · {run.State} · {run.ID}
          </summary>
          <pre>{JSON.stringify({ ...run, Events: undefined }, null, 2)}</pre>
        </details>
      ))}
    </section>
  );
}
