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
  const frame = frames[cursor],
    nodeIndex = frame.Nodes.findIndex((instance) => instance.Name === selected),
    node = frame.Nodes[nodeIndex];
  const usage = resourceSample(frame, selected);
  const services = {
    Clients: [
      "Load generator",
      "Requests",
      "Completed",
      [
        ["Concurrency", frame.Config.Users],
        ["Pattern", frame.Config.Pattern],
      ],
    ],
    Gateway: [
      "API gateway",
      "Requests",
      "Completed",
      [
        ["Latency · P95", fixed(frame.P95) + " ms"],
        ["Errors", frame.Errors],
      ],
    ],
    Balancer: [
      "Load balancer",
      "Requests",
      "Completed",
      [
        ["Policy", policies[frame.Config.Policy as keyof typeof policies]],
        [
          "Online",
          frame.Nodes.filter((instance) => instance.Healthy).length +
            "/" +
            frame.Nodes.length,
        ],
      ],
    ],
    Redis: [
      "Read cache",
      "Lookups",
      "Lookups",
      [
        ["Hits", num(frame.Hits)],
        ["Hit rate", pct(frame.Hits, frame.Lookups)],
      ],
    ],
    PostgreSQL: [
      "Relational database",
      "SQL queries",
      "Queries",
      [
        ["Worker queries", num(frame.WorkerQueries)],
        ["Stock", num(frame.Remaining)],
      ],
    ],
    RabbitMQ: [
      "Message broker",
      "Pending",
      "Pending",
      [
        ["Accepted", num(frame.Accepted)],
        ["Processed", num(frame.Processed)],
      ],
    ],
    Workers: [
      "Queue consumers",
      "Processed",
      "Processed",
      [
        ["Confirmed", num(frame.Confirmed)],
        ["Pending", num(frame.Pending)],
        ["Connected", frame.Workers?.Connected ?? "N/A"],
        ["Target", frame.Workers?.Target ?? "N/A"],
        ["Limit", frame.Workers?.Limit ?? "N/A"],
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
    ? values.map((nodeRates) => nodeRates[nodeIndex])
    : frames.map((sample, i) =>
        metric === "Pending"
          ? sample.Pending
          : (sample[metric] - (frames[i - 1]?.[metric] ?? 0)) /
            Math.max(0.001, sample.Elapsed - (frames[i - 1]?.Elapsed ?? 0)),
      );
  const total = frame.Nodes.reduce((sum, instance) => sum + instance.Total, 0);
  const markers = issues.flatMap((issue) => [
    { idx: issue.start, text: issue.node + " " + issue.reason, off: true },
    ...(issue.open
      ? []
      : [{ idx: issue.end, text: issue.node + " restored", off: false }]),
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
        <div className="count">{num(node?.Total ?? frame[metric])}</div>
        <Mini marker={cursor} values={series} />
        <Values
          rows={
            node
              ? [
                  ["Successful", num(node.Success)],
                  ["Failed", num(node.Failed)],
                  ["In flight", node.Active],
                ]
              : rows.map(([label, value]) => [label, value])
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
        {frame.Nodes.map((instance) => (
          <button
            className={
              "node-row " + (instance.Name === selected ? "active" : "")
            }
            key={instance.Name}
            onClick={() => pick(instance.Name)}
          >
            <em className={instance.Healthy ? "" : "bad"} />
            {instance.Name}
            <span>
              <u
                style={{
                  width: (instance.Total / Math.max(total, 1)) * 100 + "%",
                }}
              />
            </span>
            <b>{num(instance.Total)}</b>
          </button>
        ))}
      </section>
      {markers.length > 0 && (
        <section className="block incident">
          <h3>Run markers</h3>
          {markers.map((marker) => (
            <button
              key={marker.idx + marker.text}
              onClick={() => {
                seek(marker.idx);
                if (compact) window.scrollTo(0, 0);
              }}
            >
              <em className={marker.off ? "bad" : ""} />
              {marker.text}
              <span>{time(frames[marker.idx].Elapsed)} s</span>
              <ChevronRight />
            </button>
          ))}
        </section>
      )}
    </aside>
  );
}
