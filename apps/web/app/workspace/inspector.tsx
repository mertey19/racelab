import { ArrowLeft, ChevronRight, SlidersHorizontal, X } from "lucide-react";
import { num, policies, pct, resourceSample } from "../model";
import { type Data, fixed, time } from "./series";
import { Values } from "./summary";
import { Mini } from "./track";

type Props = Data & {
  selected: string;
  pick: (name: string) => void;
  seek: (index: number) => void;
  compact: boolean;
  close: () => void;
};
export function Inspector({
  frames,
  values,
  cursor,
  issues,
  selected,
  pick,
  seek,
  compact,
  close,
}: Props) {
  const f = frames[cursor],
    idx = f.Nodes.findIndex((n) => n.Name === selected),
    node = f.Nodes[idx];
  const usage = resourceSample(f, selected);
  const services = {
    Clients: [
      "Load generator",
      "Requests",
      "Completed",
      [
        ["Concurrency", f.Config.Users],
        ["Pattern", f.Config.Pattern],
      ],
    ],
    Gateway: [
      "API gateway",
      "Requests",
      "Completed",
      [
        ["Latency · P95", fixed(f.P95) + " ms"],
        ["Errors", f.Errors],
      ],
    ],
    Balancer: [
      "Load balancer",
      "Requests",
      "Completed",
      [
        ["Policy", policies[f.Config.Policy as keyof typeof policies]],
        [
          "Online",
          f.Nodes.filter((n) => n.Healthy).length + "/" + f.Nodes.length,
        ],
      ],
    ],
    Redis: [
      "Read cache",
      "Lookups",
      "Lookups",
      [
        ["Hits", num(f.Hits)],
        ["Hit rate", pct(f.Hits, f.Lookups)],
      ],
    ],
    PostgreSQL: [
      "Relational database",
      "SQL queries",
      "Queries",
      [
        ["Worker queries", num(f.WorkerQueries)],
        ["Stock", num(f.Remaining)],
      ],
    ],
    RabbitMQ: [
      "Message broker",
      "Pending",
      "Pending",
      [
        ["Accepted", num(f.Accepted)],
        ["Processed", num(f.Processed)],
      ],
    ],
    Workers: [
      "Queue consumers",
      "Processed",
      "Processed",
      [
        ["Confirmed", num(f.Confirmed)],
        ["Pending", num(f.Pending)],
        ["Connected", f.Workers?.Connected ?? "N/A"],
        ["Target", f.Workers?.Target ?? "N/A"],
        ["Limit", f.Workers?.Limit ?? "N/A"],
      ],
    ],
  } satisfies Record<
    string,
    [
      string,
      string,
      "Completed" | "Lookups" | "Pending" | "Queries" | "Processed",
      [string, string | number][],
    ]
  >;
  const service = services[selected as keyof typeof services];
  const [subtitle, title, metric, rows] = service ?? [
    "Application server",
    "Requests",
    "Completed",
    [],
  ];
  const series = node
    ? values.map((r) => r[idx])
    : frames.map((q, i) =>
        metric === "Pending"
          ? q.Pending
          : (q[metric] - (frames[i - 1]?.[metric] ?? 0)) /
            Math.max(0.001, q.Elapsed - (frames[i - 1]?.Elapsed ?? 0)),
      );
  const total = f.Nodes.reduce((s, n) => s + n.Total, 0);
  const markers = issues.flatMap((t) => [
    { idx: t.start, text: t.node + " " + t.reason, off: true },
    ...(t.open ? [] : [{ idx: t.end, text: t.node + " restored", off: false }]),
  ]);
  return (
    <aside className="inspect">
      <div className="sectionTitle">
        <SlidersHorizontal />
        Inspector
        <button
          title={compact ? "Back to topology" : "Close inspector"}
          onClick={close}
        >
          {compact ? <ArrowLeft /> : <X />}
        </button>
      </div>
      <div className="nodeHead">
        <div className="nodeName">
          {selected}
          {node && (
            <small className={node.Healthy ? "" : "warn"}>
              <em />
              {node.Healthy ? "Online" : "Offline"}
            </small>
          )}
        </div>
        <div className="sub">{subtitle}</div>
      </div>
      <section className="block counting">
        <h3>{title}</h3>
        <div className="count">{num(node?.Total ?? f[metric])}</div>
        <Mini marker={cursor} values={series} />
        <Values
          rows={
            node
              ? [
                  ["Successful", num(node.Success)],
                  ["Failed", num(node.Failed)],
                  ["In flight", node.Active],
                ]
              : rows.map(([k, v]) => [k, v])
          }
        />
      </section>
      {node && (
        <section className="block">
          <h3>Response time</h3>
          <Values
            rows={[
              ["Mean", fixed(node.Mean) + " ms"],
              ["P95", fixed(node.P95) + " ms"],
              ["P99", fixed(node.P99) + " ms"],
            ]}
          />
        </section>
      )}
      {(node || selected === "Gateway" || selected === "Workers") && (
        <section className="block resources">
          <h3>
            {usage?.Shared
              ? "Shared process"
              : selected === "Workers"
                ? "Worker resources"
                : "Process resources"}
          </h3>
          <Values
            rows={[
              [
                "CPU · 100% per core",
                usage ? num(usage.CPUPercent, 1) + "%" : "N/A",
              ],
              [
                "Resident memory",
                usage ? num(usage.RSSBytes / 1048576, 1) + " MiB" : "N/A",
              ],
            ]}
          />
        </section>
      )}
      <section className="block">
        <h3>Instance pool</h3>
        {f.Nodes.map((n) => (
          <button
            className={"node-row " + (n.Name === selected ? "active" : "")}
            key={n.Name}
            onClick={() => pick(n.Name)}
          >
            <em className={n.Healthy ? "" : "bad"} />
            {n.Name}
            <span>
              <u
                style={{ width: (n.Total / Math.max(total, 1)) * 100 + "%" }}
              />
            </span>
            <b>{num(n.Total)}</b>
          </button>
        ))}
      </section>
      {markers.length > 0 && (
        <section className="block incident">
          <h3>Run markers</h3>
          {markers.map((m) => (
            <button
              key={m.idx + m.text}
              onClick={() => {
                seek(m.idx);
                if (compact) window.scrollTo(0, 0);
              }}
            >
              <em className={m.off ? "bad" : ""} />
              {m.text}
              <span>{time(frames[m.idx].Elapsed)} s</span>
              <ChevronRight />
            </button>
          ))}
        </section>
      )}
    </aside>
  );
}
