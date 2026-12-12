"use client";
import { useEffect, useRef, useState } from "react";
import {
  Activity,
  ChevronDown,
  ChevronUp,
  Database,
  Pause,
  Play,
  Search,
  Server,
  SquareTerminal,
  Timer,
  CircleAlert,
  Layers3,
  Gauge,
  Zap,
  Boxes,
  SlidersHorizontal,
  ArrowUpRight,
  ArrowUp,
  X,
} from "lucide-react";
import { init, getInstanceByDom, use as registerCharts } from "echarts/core";
import { LineChart } from "echarts/charts";
import { GridComponent, TooltipComponent } from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
import {
  fields,
  exportReport,
  usageText,
  resourceSample,
  num,
  pct,
  running,
  stats,
  useView,
  type Frame,
  type Entry,
} from "./model";
registerCharts([LineChart, GridComponent, TooltipComponent, CanvasRenderer]);

export function Chart({
  samples,
  light,
}: {
  samples: Frame[];
  light: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const style = getComputedStyle(node);
    const muted = style.getPropertyValue("--muted").trim();
    const line = style.getPropertyValue("--line").trim();
    const chart = init(node);
    const obs = new ResizeObserver(() => chart.resize());
    obs.observe(node);
    chart.setOption({
      grid: { top: 8, left: 33, right: 10, bottom: 17 },
      tooltip: { trigger: "axis" },
      xAxis: {
        type: "category",
        data: [],
        axisLabel: { fontSize: 9, color: muted },
      },
      yAxis: {
        type: "value",
        splitNumber: 2,
        axisLabel: { fontSize: 9, color: muted },
        splitLine: { lineStyle: { color: line } },
      },
      series: [
        {
          name: "Requests/s",
          type: "line",
          data: [],
          showSymbol: false,
          color: "#4f8cff",
          areaStyle: { opacity: 0.1 },
          animation: false,
        },
      ],
    });
    return () => {
      obs.disconnect();
      chart.dispose();
    };
  }, [light]);
  useEffect(() => {
    if (ref.current)
      getInstanceByDom(ref.current)?.setOption({
        xAxis: { data: samples.map((s) => s.Elapsed.toFixed(1) + "s") },
        series: [{ data: samples.map((s) => Number(s.Current.toFixed(1))) }],
      });
  }, [samples, light]);
  return <div className="chart" ref={ref} />;
}
type Metric = {
  title: string;
  icon: typeof Gauge;
  color: string;
  unit: string;
  value: (f: Frame) => number | null;
};
const healthy = (f: Frame) => f.Nodes.filter((n) => n.Healthy).length;
const metrics: Metric[] = [
  {
    title: "Throughput",
    icon: Activity,
    color: "#599cff",
    unit: "req/s",
    value: (f) => f.Current,
  },
  {
    title: "P95 latency",
    icon: Timer,
    color: "#2dd4e9",
    unit: "ms",
    value: (f) => (f.Completed ? f.P95 : null),
  },
  {
    title: "Error rate",
    icon: CircleAlert,
    color: "#fc8d78",
    unit: "%",
    value: (f) => (f.Completed ? (100 * f.Errors) / f.Completed : null),
  },
  {
    title: "Instances",
    icon: Server,
    color: "#34d399",
    unit: "online",
    value: healthy,
  },
  {
    title: "Cache hits",
    icon: Zap,
    color: "#f4b85d",
    unit: "%",
    value: (f) => (f.Lookups ? (100 * f.Hits) / f.Lookups : null),
  },
  {
    title: "Queue depth",
    icon: Layers3,
    color: "#ad91ff",
    unit: "pending",
    value: (f) => f.Pending,
  },
];
function Spark({ series, color }: { series: number[]; color: string }) {
  if (series.length < 2) return <div className="spark empty-spark" />;
  const max = Math.max(...series),
    min = Math.min(...series),
    range = Math.max(max - min, max * 0.06, 0.01);
  const points = series.map((v, i) => [
    2 + (156 * i) / (series.length - 1),
    21 - (17 * (v - min)) / range,
  ]);
  const path = "M" + points.map((p) => p.join(",")).join(" L");
  return (
    <svg
      aria-hidden
      className="spark"
      preserveAspectRatio="none"
      viewBox="0 0 160 26"
      style={{ color }}
    >
      <path d={path + " V26 H2 Z"} fill="currentColor" opacity=".09" />
      <path
        d={path}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
export function Metrics({ f, samples = [] }: { f: Frame; samples?: Frame[] }) {
  return (
    <div className="metrics">
      {metrics.map(({ title, icon: Icon, color, unit, value }, i) => {
        const v = i === 0 && !running(f) ? f.RPS : value(f);
        const series = samples
          .slice(-50)
          .map(value)
          .filter((x) => x !== null);
        return (
          <div
            key={title}
            title={
              series.length > 1
                ? title + " · last " + series.length + " samples"
                : title
            }
          >
            <small>
              <Icon style={{ color }} />
              {title}
            </small>
            <div className="figure">
              <b>
                {v == null ? "—" : num(v, i === 1 ? 2 : 1)}
                {v != null && unit === "%" ? "%" : ""}
                {i === 3 ? <em> / {f.Nodes.length}</em> : null}
              </b>
              {v != null && unit !== "%" && <small>{unit}</small>}
            </div>
            <Spark series={series} color={color} />
          </div>
        );
      })}
    </div>
  );
}
export function KV({ data }: { data: Record<string, string | number> }) {
  return (
    <dl>
      {Object.entries(data).map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}
const deps: Record<string, string> = {
  Gateway: "Balancer",
  Balancer: "App pool",
  Clients: "Gateway",
  PostgreSQL: "Outbox",
  Redis: "Catalog",
  RabbitMQ: "Workers",
  Workers: "PostgreSQL",
};
export function Inspector({
  f,
  samples,
  light,
}: {
  f: Frame;
  samples: Frame[];
  light: boolean;
}) {
  const { selected, pick } = useView();
  const node = f.Nodes.find((n) => n.Name === selected);
  const name =
    node?.Name ?? (selected.startsWith("app") ? "Gateway" : selected);
  const recent = f.Events.filter((e) => !node || e.Node === name)
    .slice(-3)
    .reverse();
  return (
    <aside className="inspect" id="inspector">
      <div className="section-title">
        <SlidersHorizontal />
        Inspector
        <button
          className="jump"
          type="button"
          onClick={() =>
            document
              .getElementById("topology")
              ?.scrollIntoView({ block: "start" })
          }
        >
          Topology <ArrowUp />
        </button>
      </div>
      <section>
        <div className="identity">
          <div className="glyph">
            {node ? (
              <Server />
            ) : name === "Redis" || name === "PostgreSQL" ? (
              <Database />
            ) : (
              <Boxes />
            )}
          </div>
          <div>
            <strong>{name}</strong>
            <small>{node ? "Application server" : "Service"}</small>
          </div>
          {node && (
            <span className={"pill " + (node.Healthy ? "green" : "red")}>
              <i />
              {node.Healthy ? "Healthy" : "Unavailable"}
            </span>
          )}
        </div>
        {node ? (
          <>
            <KV
              data={{
                Active: node.Active,
                Requests: num(node.Total),
                Successful: num(node.Success),
                Failed: num(node.Failed),
                "Error rate": pct(node.Failed, node.Total),
                Weight: node.Weight,
              }}
            />
          </>
        ) : (
          <KV
            data={{
              Health:
                name === "Redis" && f.Fault === "redis"
                  ? "Bypassed"
                  : name === "Workers" && f.Fault === "pause"
                    ? "Paused"
                    : "N/A",
              ...(name === "PostgreSQL"
                ? { Queries: f.Queries, Remaining: f.Remaining }
                : name === "Redis"
                  ? { Hits: f.Hits, Lookups: f.Lookups }
                  : name === "RabbitMQ" || name === "Workers"
                    ? {
                        Pending: f.Pending,
                        Processed: f.Processed,
                        ...(name === "Workers" && f.Workers
                          ? {
                              Consumers: f.Workers.Connected,
                              Target: f.Workers.Target,
                              Limit: f.Workers.Limit,
                            }
                          : {}),
                      }
                    : { Requests: f.Completed, Errors: f.Errors }),
            }}
          />
        )}
        <KV
          data={{
            "CPU / RSS": usageText(resourceSample(f, name)),
            Dependencies: deps[name] ?? "PostgreSQL · Redis",
          }}
        />
      </section>
      {node && (
        <section className="latency">
          <h4>
            <Timer />
            Response time
          </h4>
          <div>
            {[
              ["Mean", node.Mean],
              ["P95", node.P95],
              ["P99", node.P99],
            ].map(([label, val]) => (
              <div key={label}>
                <small>{label}</small>
                <div>
                  {node.Success + node.Failed ? num(Number(val), 2) : "—"}{" "}
                  <small>ms</small>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
      <section>
        <h4>
          <Server />
          Instance pool
        </h4>
        {f.Nodes.map((n) => (
          <button
            key={n.Name}
            aria-pressed={n.Name === name}
            className="pool"
            onClick={() => pick(n.Name)}
          >
            <i style={{ background: n.Healthy ? "#34d399" : "#f87171" }} />
            {n.Name}
            <span>
              <b style={{ width: pct(n.Total, Math.max(f.Completed, 1)) }} />
            </span>
            {num(n.Total)}
          </button>
        ))}
      </section>
      {samples.length > 1 && (
        <section>
          <h4>
            <Activity />
            Throughput <small>req/s</small>
          </h4>
          <Chart samples={samples} light={light} />
        </section>
      )}
      <section>
        <h4>
          <SquareTerminal />
          Recent events
        </h4>
        {recent.length ? (
          recent.map((e, i) => (
            <p className="mini" key={i}>
              {new Date(e.At).toLocaleTimeString("en-GB")} · {e.Message}
            </p>
          ))
        ) : (
          <small>No requests recorded</small>
        )}
      </section>
    </aside>
  );
}
const tabs = [
  "Live events",
  "Requests",
  "Database",
  "Queue",
  "Errors",
  "Traces",
];
function Waterfall({ event: e }: { event: Entry }) {
  const offset = (s?: string) =>
    s ? Math.max(0, Date.parse(s) - Date.parse(e.At)) : 0;
  const spans: [string, number, number][] = [
    ["Gateway", e.Duration, 0],
    ["Application", e.App, offset(e.AppStart)],
    ["Database", e.DB, offset(e.DBStart)],
    ["Cache", e.Cache, offset(e.CacheStart)],
  ];
  if (e.WorkerStart)
    spans.push(["Worker", e.WorkerMS ?? 0, offset(e.WorkerStart)]);
  const scale = Math.max(0.001, ...spans.map(([, v, t]) => v + t));
  return (
    <div className="trace">
      <h3>
        {e.Method} · {e.Code} · {e.Message}
      </h3>
      <small>
        {e.At} · Request {e.RequestID} · Trace {e.TraceID}
      </small>
      {spans.map(([k, v, t], i) => (
        <div key={k}>
          <span>{k}</span>
          <div>
            <b
              style={{
                marginLeft: pct(t, scale),
                width: pct(v, scale),
                background: [
                  "#4f8cff",
                  "#34d399",
                  "#22d3ee",
                  "#fbbf24",
                  "#a78bfa",
                ][i],
              }}
            />
          </div>
          {num(v, 2)} ms
        </div>
      ))}
      <small>
        Inclusive durations · {e.Queries} SQL commands · {e.Conflicts} conflicts
        · {e.Retries} retries{" "}
        {e.RetryAt?.map((t) => "+" + num(t, 2) + " ms ").join(" ")} ·{" "}
        {e.Sampled ? "Sampled" : "Local timing"} · start offsets use service
        clocks
      </small>
      {e.SQL?.length ? <pre>{e.SQL.join("\n")}</pre> : null}
    </div>
  );
}
export function Console({ f, trace = false }: { f: Frame; trace?: boolean }) {
  const [tab, set] = useState(trace ? 5 : 0),
    [filter, search] = useState(""),
    [paused, hold] = useState<Entry[] | null>(null),
    [open, expand] = useState(true),
    [entry, inspect] = useState<Entry | null>(null);
  const rows = (paused ?? f.Events)
    .filter(
      (e) =>
        [
          true,
          e.Code,
          e.Queries || e.Kind === "sql",
          e.Kind === "queue",
          e.Kind === "error",
          e.TraceID,
        ][tab] &&
        JSON.stringify(e).toLowerCase().includes(filter.toLowerCase()),
    )
    .reverse();
  return (
    <section className={"console " + (open ? "" : "closed")}>
      <div className="tabs">
        <SquareTerminal />
        {tabs.map((s, i) => (
          <button
            key={s}
            className={i === tab ? "active" : ""}
            onClick={() => {
              set(i);
              expand(true);
              inspect(null);
            }}
          >
            {s}
          </button>
        ))}
        <label>
          <Search />
          <input
            aria-label="Filter logs"
            placeholder="Filter…"
            value={filter}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <button
          title="Freeze logs"
          onClick={() => hold(paused ? null : f.Events)}
        >
          {paused ? <Play /> : <Pause />}
        </button>
        <button title="Collapse logs" onClick={() => expand(!open)}>
          {open ? <ChevronDown /> : <ChevronUp />}
        </button>
      </div>
      {open && (
        <div className="logs">
          {entry ? (
            <>
              <button className="float" onClick={() => inspect(null)}>
                <X /> Close
              </button>
              <Waterfall event={entry} />
            </>
          ) : (
            <>
              {trace && rows[0] && <Waterfall event={rows[0]} />}
              {rows.map((e, i) => (
                <button
                  disabled={!e.TraceID}
                  className="log"
                  key={i}
                  onClick={() => inspect(e)}
                >
                  <time>
                    {new Date(e.At).toLocaleTimeString("en-GB", {
                      hour12: false,
                      fractionalSecondDigits: 3,
                      hour: "2-digit",
                      minute: "2-digit",
                      second: "2-digit",
                    })}
                  </time>
                  <b
                    className={
                      e.Kind === "error" || e.Kind === "failure"
                        ? "red"
                        : e.Kind === "queue"
                          ? "purple"
                          : "green"
                    }
                  >
                    {e.Kind}
                  </b>
                  <span>{e.Node || "controller"}</span>
                  <em>
                    {e.Code > 0 && (
                      <code className={e.Code < 400 ? "green" : "red"}>
                        {e.Code}
                      </code>
                    )}
                    {e.Message}{" "}
                    {tab === 2 && e.Queries ? "· " + e.Queries + " SQL" : ""}
                  </em>
                  <span>{e.RequestID.slice(0, 8)}</span>
                  <strong>
                    {e.Code ? num(e.Duration, 2) + " ms" : ""}
                    {e.TraceID && <ArrowUpRight />}
                  </strong>
                </button>
              ))}
              {!rows.length && (
                <div className="empty">
                  <Activity />
                  Waiting for matching events
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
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
  if (!rows.length)
    return <p>Finish a workload to inspect measured results.</p>;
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
        Mean ± population SD across recorded runs. HTTP acceptance and final
        confirmation are counted separately. Shared host resources can affect
        both variants.
      </p>
      <table>
        <thead>
          <tr>
            <th>Measurement</th>
            {groups.map(([r, ...rest]) => (
              <th key={r.ID}>
                {r.Config.Variant} · {r.Config.Method} · {r.Config.Instances}{" "}
                app(s) · n={rest.length + 1}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {fields.map((k) => (
            <tr key={k}>
              <td>{labels[k] ?? k}</td>
              {groups.map((group) => {
                const { mean, sd } = stats(group.map((r) => r[k] ?? 0));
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
                {g
                  .map((r) =>
                    r.RecoveryMS == null ? "N/A" : num(r.RecoveryMS, 2),
                  )
                  .join(" / ")}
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
