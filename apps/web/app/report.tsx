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
  const groups = Array.from(new Set(rows.map((r) => r.Config.Variant))).map(
    (key) => rows.filter((r) => r.Config.Variant === key),
  );
  return (
    <section className="report">
      <div className="row">
        <h3>{rows[0].Config.Name}</h3>
        {["json", "csv", "md"].map((k) => (
          <button key={k} onClick={() => exportReport(rows, k)}>
            {k.toUpperCase()}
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
            {groups.map(([r, ...rest]) => (
              <th key={r.ID}>
                {r.Config.Variant} · {r.Config.Method} · {r.Config.Instances}{" "}
                {r.Config.Instances === 1 ? "app" : "apps"} · n=
                {rest.length + 1}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {fields.map((k) => (
            <tr key={k}>
              <td>{labels[k] ?? k}</td>
              {groups.map((group) => {
                const values = group.map((r) => metric(r, k));
                if (values.some((v) => v === null))
                  return <td key={group[0].ID}>N/A</td>;
                const { mean, sd } = stats(values.filter((v) => v !== null));
                return (
                  <td key={group[0].ID}>
                    {num(mean, 3)}
                    {group.length > 1 ? " ± " + num(sd, 3) : ""}
                  </td>
                );
              })}
            </tr>
          ))}
          {["Cache hit ratio", "Error rate"].map((s, i) => (
            <tr key={s}>
              <td>{s}</td>
              {groups.map((g) => (
                <td key={g[0].ID}>
                  {pct(
                    g.reduce((n, r) => n + (i ? r.Errors : r.Hits), 0),
                    g.reduce((n, r) => n + (i ? r.Completed : r.Lookups), 0),
                  )}
                </td>
              ))}
            </tr>
          ))}
          <tr>
            <td>First response after recovery · ms</td>
            {groups.map((g) => (
              <td key={g[0].ID}>
                {g.map((r) => num(metric(r, "RecoveryMS"), 2)).join(" / ")}
              </td>
            ))}
          </tr>
          {[
            "Gateway",
            ...Array.from(
              new Set(rows.flatMap((r) => r.Nodes.map((n) => n.Name))),
            ),
            "Workers",
          ].map((name) => {
            const samples = rows.map((r) => resourceSample(r, name));
            if (name !== "Gateway" && !samples.some((u) => u && !u.Shared))
              return null;
            return (
              <tr key={name}>
                <td>{name} · CPU / RSS</td>
                {groups.map((g) => (
                  <td key={g[0].ID}>
                    {g
                      .map((r) => usageText(resourceSample(r, name)))
                      .join(" · ")}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      {rows.map((r) => (
        <details key={r.ID}>
          <summary>
            {r.Config.Variant} · {r.State} · {r.ID}
          </summary>
          <pre>{JSON.stringify({ ...r, Events: undefined }, null, 2)}</pre>
        </details>
      ))}
    </section>
  );
}
