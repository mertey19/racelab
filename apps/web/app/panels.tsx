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
  validMeasurement,
  usageText,
  resourceSample,
  num,
  pct,
  running,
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
        xAxis: {
          data: samples.map((sample) => sample.Elapsed.toFixed(1) + "s"),
        },
        series: [
          { data: samples.map((sample) => Number(sample.Current.toFixed(1))) },
        ],
      });
  }, [samples, light]);
  return <div className="chart" ref={ref} />;
}
type Metric = {
  title: string;
  icon: typeof Gauge;
  color: string;
  unit: string;
  value: (frame: Frame) => number | null;
};
const healthy = (frame: Frame) =>
  frame.Nodes.filter((node) => node.Healthy).length;
const metrics: Metric[] = [
  {
    title: "Throughput",
    icon: Activity,
    color: "#599cff",
    unit: "req/s",
    value: (frame) => frame.Current,
  },
  {
    title: "P95 latency",
    icon: Timer,
    color: "#2dd4e9",
    unit: "ms",
    value: (frame) => (frame.Completed ? frame.P95 : null),
  },
  {
    title: "Error rate",
    icon: CircleAlert,
    color: "#fc8d78",
    unit: "%",
    value: (frame) =>
      frame.Completed ? (100 * frame.Errors) / frame.Completed : null,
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
    value: (frame) =>
      frame.Lookups ? (100 * frame.Hits) / frame.Lookups : null,
  },
  {
    title: "Queue depth",
    icon: Layers3,
    color: "#ad91ff",
    unit: "pending",
    value: (frame) => frame.Pending,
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
export function Metrics({
  frame,
  samples = [],
}: {
  frame: Frame;
  samples?: Frame[];
}) {
  return (
    <div className="metrics">
      {metrics.map(({ title, icon: Icon, color, unit, value }, index) => {
        const reading = index === 0 && !running(frame) ? frame.RPS : value(frame);
        const series = samples
          .slice(-50)
          .map(value)
          .filter((sample) => sample !== null);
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
                {reading == null ? "—" : num(reading, index === 1 ? 2 : 1)}
                {reading != null && unit === "%" ? "%" : ""}
                {index === 3 ? <em> / {frame.Nodes.length}</em> : null}
              </b>
              {reading != null && unit !== "%" && <small>{unit}</small>}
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
      {Object.entries(data).map(([key, value]) => (
        <div key={key}>
          <dt>{key}</dt>
          <dd>{value}</dd>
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
  frame,
  samples,
  light,
}: {
  frame: Frame;
  samples: Frame[];
  light: boolean;
}) {
  const { selected, pick } = useView();
  const node = frame.Nodes.find((instance) => instance.Name === selected);
  const name =
    node?.Name ?? (selected.startsWith("app") ? "Gateway" : selected);
  const recent = frame.Events.filter((event) => !node || event.Node === name)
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
                name === "Redis" && frame.Fault === "redis"
                  ? "Bypassed"
                  : name === "Workers" && frame.Fault === "pause"
                    ? "Paused"
                    : "N/A",
              ...(name === "PostgreSQL"
                ? { Queries: frame.Queries, Remaining: frame.Remaining }
                : name === "Redis"
                  ? { Hits: frame.Hits, Lookups: frame.Lookups }
                  : name === "RabbitMQ" || name === "Workers"
                    ? {
                        Pending: frame.Pending,
                        Processed: frame.Processed,
                        ...(name === "Workers" && frame.Workers
                          ? {
                              Consumers: frame.Workers.Connected,
                              Target: frame.Workers.Target,
                              Limit: frame.Workers.Limit,
                            }
                          : {}),
                      }
                    : { Requests: frame.Completed, Errors: frame.Errors }),
            }}
          />
        )}
        <KV
          data={{
            "CPU / RSS": usageText(resourceSample(frame, name)),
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
        {frame.Nodes.map((instance) => (
          <button
            key={instance.Name}
            aria-pressed={instance.Name === name}
            className="pool"
            onClick={() => pick(instance.Name)}
          >
            <i
              style={{ background: instance.Healthy ? "#34d399" : "#f87171" }}
            />
            {instance.Name}
            <span>
              <b
                style={{
                  width: pct(instance.Total, Math.max(frame.Completed, 1)),
                }}
              />
            </span>
            {num(instance.Total)}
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
          recent.map((event, i) => (
            <p className="mini" key={i}>
              {new Date(event.At).toLocaleTimeString("en-GB")} · {event.Message}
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
function Waterfall({ event }: { event: Entry }) {
  const offset = (timestamp?: string) =>
    timestamp ? Math.max(0, Date.parse(timestamp) - Date.parse(event.At)) : 0;
  const spans: [string, number, number][] = [
    ["Gateway", event.Duration, 0],
    ["Application", event.App, offset(event.AppStart)],
    ["Database", event.DB, offset(event.DBStart)],
    ["Cache", event.Cache, offset(event.CacheStart)],
  ];
  if (event.WorkerStart && validMeasurement(event.WorkerMS))
    spans.push(["Worker", event.WorkerMS, offset(event.WorkerStart)]);
  const scale = Math.max(
    0.001,
    ...spans.map(([, duration, offsetMs]) => duration + offsetMs),
  );
  return (
    <div className="trace">
      <h3>
        {event.Method} · {event.Code} · {event.Message}
      </h3>
      <small>
        {event.At} · Request {event.RequestID} · Trace {event.TraceID}
      </small>
      {spans.map(([label, duration, offsetMs], i) => (
        <div key={label}>
          <span>{label}</span>
          <div>
            <b
              style={{
                marginLeft: pct(offsetMs, scale),
                width: pct(duration, scale),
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
          {num(duration, 2)} ms
        </div>
      ))}
      <small>
        Inclusive durations · {event.Queries} SQL commands · {event.Conflicts}{" "}
        conflicts · {event.Retries} retries{" "}
        {event.RetryAt?.map((retryAt) => "+" + num(retryAt, 2) + " ms ").join(
          " ",
        )}{" "}
        · {event.Sampled ? "Sampled" : "Local timing"} · start offsets use
        service clocks
      </small>
      {event.SQL?.length ? <pre>{event.SQL.join("\n")}</pre> : null}
    </div>
  );
}
export function Console({
  frame,
  trace = false,
}: {
  frame: Frame;
  trace?: boolean;
}) {
  const [tab, setTab] = useState(trace ? 5 : 0),
    [filter, setFilter] = useState(""),
    [pausedEvents, setPausedEvents] = useState<Entry[] | null>(null),
    [open, setOpen] = useState(true),
    [entry, setEntry] = useState<Entry | null>(null);
  const rows = (pausedEvents ?? frame.Events)
    .filter(
      (event) =>
        [
          true,
          event.Code,
          event.Queries || event.Kind === "sql",
          event.Kind === "queue",
          event.Kind === "error",
          event.TraceID,
        ][tab] &&
        JSON.stringify(event).toLowerCase().includes(filter.toLowerCase()),
    )
    .reverse();
  return (
    <section className={"console " + (open ? "" : "closed")}>
      <div className="tabs">
        <SquareTerminal />
        {tabs.map((label, index) => (
          <button
            key={label}
            className={index === tab ? "active" : ""}
            onClick={() => {
              setTab(index);
              setOpen(true);
              setEntry(null);
            }}
          >
            {label}
          </button>
        ))}
        <label>
          <Search />
          <input
            aria-label="Filter logs"
            placeholder="Filter…"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        </label>
        <button
          title="Freeze logs"
          onClick={() => setPausedEvents(pausedEvents ? null : frame.Events)}
        >
          {pausedEvents ? <Play /> : <Pause />}
        </button>
        <button title="Collapse logs" onClick={() => setOpen(!open)}>
          {open ? <ChevronDown /> : <ChevronUp />}
        </button>
      </div>
      {open && (
        <div className="logs">
          {entry ? (
            <>
              <button className="float" onClick={() => setEntry(null)}>
                <X /> Close
              </button>
              <Waterfall event={entry} />
            </>
          ) : (
            <>
              {trace && rows[0] && <Waterfall event={rows[0]} />}
              {rows.map((event, index) => (
                <button
                  disabled={!event.TraceID}
                  className="log"
                  key={index}
                  onClick={() => setEntry(event)}
                >
                  <time>
                    {new Date(event.At).toLocaleTimeString("en-GB", {
                      hour12: false,
                      fractionalSecondDigits: 3,
                      hour: "2-digit",
                      minute: "2-digit",
                      second: "2-digit",
                    })}
                  </time>
                  <b
                    className={
                      event.Kind === "error" || event.Kind === "failure"
                        ? "red"
                        : event.Kind === "queue"
                          ? "purple"
                          : "green"
                    }
                  >
                    {event.Kind}
                  </b>
                  <span>{event.Node || "controller"}</span>
                  <em>
                    {event.Code > 0 && (
                      <code className={event.Code < 400 ? "green" : "red"}>
                        {event.Code}
                      </code>
                    )}
                    {event.Message}{" "}
                    {tab === 2 && event.Queries
                      ? "· " + event.Queries + " SQL"
                      : ""}
                  </em>
                  <span>{event.RequestID.slice(0, 8)}</span>
                  <strong>
                    {event.Code ? num(event.Duration, 2) + " ms" : ""}
                    {event.TraceID && <ArrowUpRight />}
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
