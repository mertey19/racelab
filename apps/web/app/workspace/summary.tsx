import {
  ArrowUpRight,
  Clock3,
  Ticket,
  Unplug,
  CircleCheck,
  TriangleAlert,
} from "lucide-react";
import { memo, type ReactNode } from "react";
import { num, methods, running, type Frame } from "../model";
import { Mini } from "./track";
import { type Data, colors, time, duration, fixed } from "./series";
export function Brand() {
  return (
    <svg className="logo" viewBox="0 0 38 29" aria-hidden>
      <path
        d="M9 4h7l-3 7H6zM23 4h7l-3 7h-7zM13 11h7l-3 7h-7zM27 11h7l-3 7h-7zM3 18h7l-3 7H0zM17 18h7l-3 7h-7z"
        fill="currentColor"
      />
    </svg>
  );
}
export function Values({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <div className="values">
      {rows.map(([label, value], index) => (
        <div key={index}>
          <span>{label}</span>
          <b>{value}</b>
        </div>
      ))}
    </div>
  );
}
const waves = Array.from({ length: 30 }, (_, i) => {
  const t = i / 29;
  return (
    Array.from({ length: 166 }, (_, k) => {
      const x = k * 2.05;
      const a = 39 * Math.exp(-Math.pow((x - 106 - 67 * t) / 45, 2)),
        b = 41 * Math.exp(-Math.pow((x - 228 + 28 * t) / 35, 2));
      const y =
        64 +
        63 * t +
        4 * Math.sin(0.025 * x + t * 5) -
        a * (1.2 - 0.4 * t) -
        b * (0.51 + t * 0.67) +
        Math.sin(x / 12 - t * 3) * 4;
      return (k ? " L" : "M") + x.toFixed(1) + " " + y.toFixed(1);
    }).join("") + "L335 145H0Z"
  );
});
const Stub = memo(function Stub({
  name,
  started,
  id,
}: {
  name: string;
  started: string;
  id: string;
}) {
  const stripes = id
    .replaceAll("-", "")
    .split("")
    .map((v) => (parseInt(v, 16) + 16).toString(2))
    .join("");
  return (
    <div className="stub">
      <div className="stubTitle">
        <span>
          <Brand />
          RaceLab
        </span>
        <b>
          {id
            ? new Date(started)
                .toLocaleDateString("en-GB", {
                  day: "2-digit",
                  month: "short",
                  year: "numeric",
                })
                .toUpperCase()
            : "LOCAL LAB"}
        </b>
      </div>
      <div className="stubName">{name}</div>
      <svg viewBox="0 0 332 120" className="print" aria-hidden>
        <rect width="332" height="120" fill="#ff6435" />
        {waves.map((d, i) => (
          <path
            key={i}
            d={d}
            stroke="#191a17"
            strokeWidth={1.12}
            fill="#ff6435"
          />
        ))}
        <path
          d="M11 12h6m-3-3v6M315 12h6m-3-3v6M11 107h6m-3-3v6M315 107h6m-3-3v6"
          stroke="#191a17"
        />
      </svg>
      <div className="tear" />
      <div className="code">
        <svg
          className="barcode"
          viewBox={"0 0 " + (stripes.length + 4) + " 27"}
          preserveAspectRatio="none"
          aria-hidden
        >
          {stripes
            .split("")
            .map((c, i) =>
              c === "1" ? (
                <rect
                  key={i}
                  x={i}
                  width={1.05}
                  height={27}
                  fill="currentColor"
                />
              ) : null,
            )}
        </svg>
        <b>{id ? "#" + id.slice(0, 8).toUpperCase() : "READY"}</b>
      </div>
    </div>
  );
});
function Inventory({ run }: { run: Frame }) {
  const stock = run.Config.Stock,
    sold = run.Confirmed;
  // Cap the drawing cost for large stocks. Each block covers the same fraction of inventory.
  const cells = Math.min(2000, stock),
    cols = Math.min(80, Math.max(1, Math.ceil(Math.sqrt(cells * 3.2))));
  const rows = Math.ceil(cells / cols),
    paths = ["", ""];
  for (let i = 0; i < cells; i++) {
    const col = i % cols,
      row = Math.floor(i / cols);
    const x = col * 4 + Math.floor(col / 20) * 5,
      y = row * 4 + Math.floor(row / 5) * 3;
    paths[i * stock < sold * cells ? 0 : 1] +=
      "M" + x + " " + y + "h2.8v2.8H" + x + "Z";
  }
  const queued = run.Config.Method === "queue";
  return (
    <aside className="right stock">
      <h3>
        <Ticket />
        Ticket inventory
      </h3>
      <Stub name={run.Config.Name} started={run.Started} id={run.ID} />
      <div className="balance">
        <div>
          <b>{num(sold)}</b> / {num(stock)}
        </div>
        <span>{stock ? fixed((100 * sold) / stock, 1) + "%" : "—"}</span>
      </div>
      {cells > 0 && (
        <svg
          className="seating"
          viewBox={
            "0 0 " +
            (4 * cols + 5 * Math.floor((cols - 1) / 20)) +
            " " +
            (4 * rows + 3 * Math.floor((rows - 1) / 5))
          }
          aria-label={num(sold) + " tickets sold out of " + num(stock)}
        >
          <path d={paths[0]} fill="var(--hot)" />
          <path d={paths[1]} fill="var(--rail)" />
        </svg>
      )}
      <Values
        rows={[
          [
            <>
              <em className="sold" />
              Confirmed
            </>,
            num(sold),
          ],
          [
            <>
              <em className="vacant" />
              Remaining
            </>,
            num(run.Remaining),
          ],
          [
            "Oversold",
            <span key="oversold" className={run.Oversold ? "warning" : ""}>
              {num(run.Oversold)}
            </span>,
          ],
        ]}
      />
      <div className="outcome">
        {run.Oversold > 0 ? (
          <>
            <TriangleAlert />
            {num(run.Oversold)} sales over capacity
          </>
        ) : queued ? (
          <>
            <CircleCheck />
            {num(run.Processed)} of {num(run.Accepted)} queued orders processed
          </>
        ) : (
          <>
            <Ticket />
            {methods[run.Config.Method as keyof typeof methods]}
          </>
        )}
      </div>
    </aside>
  );
}
type Props = Data & {
  compact: boolean;
  inspect: (i: number, name: string) => void;
  open: (name: string) => void;
};
function RateChart({ frames, values, compact, issues }: Props) {
  const w = compact ? 320 : 920,
    H = 243,
    left = compact ? 30 : 44,
    right = w - 15,
    base = H - 28,
    scale = right - left;
  const start = frames[0].Seq > 1 ? frames[0].Elapsed : 0;
  const span = Math.max(0.001, frames.at(-1)!.Elapsed - start);
  const max = Math.max(
    1,
    ...values.map((row) => row.reduce((v, n) => v + n, 0)),
  );
  const step = Math.pow(10, Math.floor(Math.log10(max / 3)));
  const top = 3 * Math.ceil(max / 3 / step) * step;
  const X = (t: number) => left + ((t - start) / span) * scale,
    Y = (v: number) => base - (179 * v) / top;
  const point = (j: number, i: number) =>
    X(frames[i].Elapsed).toFixed(1) +
    "," +
    Y(values[i].slice(0, j).reduce((t, v) => t + v, 0)).toFixed(1);
  const area = (j: number) =>
    "M" +
    frames.map((_, i) => point(j + 1, i)).join(" ") +
    "L" +
    frames
      .map((_, i) => point(j, i))
      .reverse()
      .join(" ") +
    "Z";
  const tick =
    [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200].find(
      (n) => n >= span / 7,
    ) ?? 600;
  const ticks = Array.from(
    { length: Math.min(9, Math.floor(span / tick) + 1) },
    (_, i) => start + tick * i,
  );
  return (
    <svg
      className="profile"
      viewBox={"0 0 " + w + " " + H}
      preserveAspectRatio="none"
      aria-label="Request rate by application server"
    >
      {[0, 1, 2, 3].map((i) => (
        <g key={i}>
          <path
            d={"M" + left + " " + Y((top * i) / 3) + "H" + right}
            stroke="var(--rail)"
            strokeDasharray="3 3"
          />
          <text
            className="tick"
            x={left - 9}
            y={Y((top * i) / 3) + 4}
            textAnchor="end"
          >
            {num((top * i) / 3, 1)}
          </text>
        </g>
      ))}
      {ticks.map((t) => (
        <text
          key={t}
          x={X(t)}
          y={base + 21}
          textAnchor="middle"
          className="tick"
        >
          {num(t, 2)}s
        </text>
      ))}
      {frames[0].Nodes.map((n, j) => (
        <path
          key={n.Name}
          d={area(j)}
          fill={colors[j]}
          stroke="var(--bg)"
          strokeWidth={0.65}
        />
      ))}
      {issues.map((issue, index) => {
        const a = X(frames[issue.start].Elapsed),
          b = X(frames[issue.end].Elapsed),
          half = compact ? 26 : 85;
        const middle = Math.max(
          left + half,
          Math.min(right - half, (a + b) / 2),
        );
        return (
          <g key={issue.start}>
            <rect
              x={a}
              y={24}
              width={Math.max(0, b - a)}
              height={base - 24}
              fill="var(--hot)"
              opacity=".07"
            />
            <path
              d={"M" + a + " 11V" + base + "M" + b + " 11V" + base}
              stroke="var(--hot)"
              strokeDasharray="4 3"
            />
            {index === 0 && (
              <>
                <path d={"M" + a + " 11H" + b} stroke="var(--hot)" />
                <rect
                  x={middle - half}
                  width={2 * half}
                  height={22}
                  fill="var(--bg)"
                />
                <text x={middle} y={15} textAnchor="middle" className="marker">
                  {!compact && issue.node + " " + issue.reason + " · "}
                  {duration(frames, issue)}
                </text>
              </>
            )}
          </g>
        );
      })}
    </svg>
  );
}
export function Summary(props: Props) {
  const { frames, values, issues, inspect, open } = props;
  const latestFrame = frames.at(-1)!,
    issue = issues[0];
  const metrics = [
    ["Total requests", num(latestFrame.Completed), ""],
    ["Avg. throughput", fixed(latestFrame.RPS, 1), "req/s"],
    ["P95 latency", fixed(latestFrame.P95), "ms"],
    [
      "Error rate",
      latestFrame.Completed
        ? num((100 * latestFrame.Errors) / latestFrame.Completed, 2) + "%"
        : "—",
      "",
    ],
  ];
  return (
    <>
      <section className="analytics">
        <div className="mainTitle">
          <h1>{running(latestFrame) ? "Live performance" : "Run summary"}</h1>
          <span>
            <Clock3 />
            {time(latestFrame.Elapsed)} s
          </span>
        </div>
        <div className="stats">
          {metrics.map(([name, value, unit]) => (
            <div key={name} className="stat">
              <span>{name}</span>
              <div>
                {value} <small>{unit}</small>
              </div>
            </div>
          ))}
        </div>
        <div className="chart">
          <div className="charthead">
            <h3>
              Request rate<small>req/s</small>
            </h3>
            <div className="labels">
              {latestFrame.Nodes.map((node, j) => (
                <span key={node.Name}>
                  <em style={{ background: colors[j] }} />
                  {node.Name}
                </span>
              ))}
            </div>
          </div>
          {values.length > 1 ? (
            <RateChart {...props} />
          ) : (
            <p className="waiting">Waiting for throughput samples</p>
          )}
          {issue && (
            <div className="note">
              <Unplug />
              <b>
                {time(frames[issue.start].Elapsed)} –{" "}
                {time(frames[issue.end].Elapsed)} s
              </b>
              <span>
                {issue.node} · {issue.reason}
                {issue.open ? " · ongoing" : " · recovered"}
              </span>
              <button
                className="border"
                onClick={() =>
                  inspect(Math.min(issue.start + 1, issue.end), issue.node)
                }
              >
                <ArrowUpRight />
                Inspect
              </button>
            </div>
          )}
        </div>
        <div className="instance-data">
          <h3>Load distribution</h3>
          <table>
            <thead>
              <tr>
                {[
                  "Instance",
                  "Throughput",
                  "Requests",
                  "Share",
                  "P95",
                  "Errors",
                ].map((heading) => (
                  <th key={heading}>{heading}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {latestFrame.Nodes.map((node, j) => (
                <tr
                  key={node.Name}
                  tabIndex={0}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") open(node.Name);
                  }}
                  onClick={() => open(node.Name)}
                >
                  <td>
                    <em style={{ background: colors[j] }} />
                    {node.Name}
                  </td>
                  <td>
                    <Mini
                      values={values.map((row) => row[j])}
                      color={colors[j]}
                    />
                  </td>
                  <td>{num(node.Total)}</td>
                  <td>
                    {latestFrame.Completed
                      ? fixed(
                          (100 * node.Total) /
                            Math.max(
                              latestFrame.Completed,
                              latestFrame.Nodes.reduce(
                                (sum, instance) => sum + instance.Total,
                                0,
                              ),
                            ),
                          1,
                        ) + "%"
                      : "—"}
                  </td>
                  <td>{fixed(node.P95)} ms</td>
                  <td>{num(node.Failed)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <Inventory run={latestFrame} />
    </>
  );
}
