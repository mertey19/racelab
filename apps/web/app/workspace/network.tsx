import { memo, useState, type CSSProperties } from "react";
import {
  Minus,
  Plus,
  Scan,
  PanelRight,
  Network as NetworkIcon,
  ChevronDown,
} from "lucide-react";
import { num, policies, type Frame } from "../model";
import { Illustration, type Equipment } from "./illustrations";

type Device = { name: string; kind: Equipment; caption: string; down: boolean };
function services(f: Frame): Device[] {
  return [
    { name: "Clients", kind: "Clients", caption: "", down: false },
    { name: "Gateway", kind: "Gateway", caption: "", down: false },
    {
      name: "Balancer",
      kind: "Balancer",
      caption: policies[f.Config.Policy as keyof typeof policies] ?? "",
      down: false,
    },
    ...Array.from({ length: 3 }, (_, i) => ({
      name: f.Nodes[i]?.Name ?? "",
      kind: "Server" as const,
      caption: f.Nodes[i]?.Healthy ? num(f.Nodes[i].Total) + " req" : "Offline",
      down: !f.Nodes[i]?.Healthy,
    })),
    {
      name: "Redis",
      kind: "Redis",
      caption: f.Fault === "redis" ? "Bypassed" : "Cache",
      down: f.Fault === "redis",
    },
    {
      name: "PostgreSQL",
      kind: "PostgreSQL",
      caption: "Database",
      down: false,
    },
    {
      name: "RabbitMQ",
      kind: "RabbitMQ",
      caption: num(f.Pending) + " pending",
      down: false,
    },
    {
      name: "Workers",
      kind: "Workers",
      caption:
        f.Fault === "pause"
          ? "Paused"
          : f.Workers
            ? num(f.Workers.Connected) +
              (f.Workers.Connected === 1 ? " consumer" : " consumers")
            : "",
      down: f.Fault === "pause",
    },
  ];
}
function layout(count: number, phone: boolean) {
  const apps = Array.from({ length: 3 }, (_, i) =>
    phone
      ? [205 + (i - (count - 1) / 2) * 138, 186]
      : [658, 250 + (i - (count - 1) / 2) * 174],
  );
  return phone
    ? [
        [67, 50],
        [205, 50],
        [343, 50],
        ...apps,
        [67, 327],
        [205, 327],
        [343, 327],
        [205, 460],
      ]
    : [
        [88, 250],
        [270, 250],
        [450, 250],
        ...apps,
        [870, 76],
        [870, 250],
        [870, 424],
        [1064, 337],
      ];
}
const hot = "var(--hot)",
  muted = "var(--cable)";
const DeviceIcon = memo(function DeviceIcon({ kind }: { kind: Equipment }) {
  return <Illustration kind={kind} />;
});
function Connection({
  from,
  to,
  on,
  points,
}: {
  from: number;
  to: number;
  on: boolean;
  points: number[][];
}) {
  const [x, y] = points[from],
    [a, b] = points[to],
    dy = b - y,
    dx = a - x,
    amount = Math.sign(dx),
    turn = Math.sign(dy),
    r = 13,
    mid = (x + a) / 2 + (dx < 0 ? -5 : to === 6 && dy ? -37 : 14);
  let d = "M" + x + " " + y;
  if (!dy) d += "H" + a;
  else if (!dx) d += "h44q13 0 13 13v" + (dy - 26) + "q0 13 -13 13H" + a;
  else
    d +=
      "H" +
      (mid - r * amount) +
      "q" +
      r * amount +
      " 0 " +
      r * amount +
      " " +
      r * turn +
      "V" +
      (b - r * turn) +
      "q0 " +
      r * turn +
      " " +
      r * amount +
      " " +
      r * turn +
      "H" +
      a;
  const tx = !dx ? x + 57 : dy ? mid : (x + a) / 2,
    ty = !dx ? b - 67 : dy ? (b + y) / 2 : y;
  const c = on ? hot : muted,
    dashed = to === 6 && dy !== 0 && !on;
  return (
    <g>
      <path
        d={d}
        stroke={c}
        strokeWidth={on ? 2.6 : 1.4}
        fill="none"
        strokeDasharray={dashed ? "3 5" : undefined}
      />
      {!dashed && (
        <path
          d="M-4 -4.5L4 0 -4 4.5Z"
          transform={
            "translate(" +
            tx +
            " " +
            ty +
            ") rotate(" +
            (dy ? 90 * turn : 0) +
            ")"
          }
          fill={c}
          stroke={c}
        />
      )}
    </g>
  );
}
function PhoneLinks({
  names,
  points,
  index,
}: {
  names: Device[];
  points: number[][];
  index: number;
}) {
  const path = (d: string, focus: boolean) => (
    <path
      d={d}
      fill="none"
      stroke={focus ? hot : muted}
      strokeWidth={focus ? 2.4 : 1.2}
    />
  );
  const port = (x: number) =>
    "M343 50H389q10 0 10 10v52q0 10 -10 10H" + (x + 10) + "q-10 0 -10 10v54";
  const tap = (x: number) => "M" + x + " 186h-45q-10 0 -10 10v55q0 10 10 10h45";
  const active = names
    .slice(3, 6)
    .map((n, j) => ({
      n,
      x: points[j + 3][0],
      on:
        !n.down &&
        (index === j + 3 || (names[index].down && index >= 3 && index < 6)),
    }))
    .filter((v) => v.n.name)
    .sort((a, b) => Number(a.on) - Number(b.on));
  return (
    <>
      {path("M67 50H205", index >= 1 && index < 6)}
      {path("M205 50H343", index >= 2 && index < 6)}
      {path(
        "M67 261H" +
          Math.max(205, ...active.map((v) => v.x)) +
          "M67 261v66M205 261v66",
        index === 6 || index === 7,
      )}
      {path("M205 327H343", index === 8)}
      {path("M343 327H389q10 0 10 10V450q0 10-10 10H205", index > 7)}
      {path(
        "M205 460H150q-10 0-10-10V337q0-10 10-10H205",
        index === 9 || index === 7,
      )}
      {active.map(({ n, x, on }) => (
        <g key={n.name}>
          {path(port(x), on)}
          {path(tap(x), on)}
          {on && path("M" + x + " 261H205v66", true)}
        </g>
      ))}
    </>
  );
}
type Props = {
  frame: Frame;
  selected: string;
  compact: boolean;
  pick: (n: string) => void;
  toggle: () => void;
  inspect: () => void;
};
export function Network({
  frame: f,
  selected,
  compact: phone,
  pick,
  toggle,
  inspect,
}: Props) {
  const [zoom, scale] = useState(1);
  const names = services(f),
    idx = Math.max(
      0,
      names.findIndex((n) => n.name === selected),
    ),
    points = layout(f.Nodes.length, phone);
  const W = phone ? 410 : 1150,
    H = phone ? 532 : 549;
  const reroute = names[idx].down && idx >= 3 && idx <= 5;
  const isHot = (i: number, j: number) =>
    idx < 3
      ? i <= idx
      : idx < 6
        ? i < 2 ||
          j === idx ||
          (i === idx && j === 7) ||
          (reroute && (i === 2 || (j === 7 && i < 6)))
        : idx === 6
          ? j === 6
          : idx === 7
            ? j === 7 && i < 6
            : idx === 8
              ? i === 7 || i === 8
              : i === 9 || j === 9;
  const wires = [
    [0, 1],
    [1, 2],
    [2, 3],
    [2, 4],
    [2, 5],
    [3, 7],
    [4, 7],
    [5, 7],
    [3, 6],
    [4, 6],
    [5, 6],
    [7, 8],
    [8, 9],
    [9, 7],
  ]
    .filter(([i, j]) => names[i].name && names[j].name)
    .map(([i, j]) => ({
      i,
      j,
      on: isHot(i, j) && !names[i].down && !names[j].down,
    }))
    .sort((a, b) => Number(a.on) - Number(b.on));
  return (
    <div className="map-area">
      <div className="maptools">
        <div className="mapname">
          <NetworkIcon />
          System topology
        </div>
        <div className="rightTools">
          <button
            title="Zoom out"
            onClick={() => scale(Math.max(0.5, zoom - 0.25))}
          >
            <Minus />
          </button>
          <button className="zoom" title="Reset zoom" onClick={() => scale(1)}>
            {zoom * 100}%
          </button>
          <button
            title="Zoom in"
            onClick={() => scale(Math.min(2, zoom + 0.25))}
          >
            <Plus />
          </button>
          <i />
          <button title="Fit network" onClick={() => scale(1)}>
            <Scan />
          </button>
          <button title="Toggle inspector" onClick={toggle}>
            <PanelRight />
          </button>
        </div>
      </div>
      <div className="artboard">
        <div
          className="zoomable"
          style={
            {
              "--scale": zoom,
              "--anchor":
                (points[idx][0] / W) * 100 +
                "% " +
                (points[idx][1] / H) * 100 +
                "%",
            } as CSSProperties
          }
        >
          <svg
            viewBox={"0 0 " + W + " " + H}
            className="drawing"
            aria-label="Service connections"
          >
            {phone ? (
              <PhoneLinks points={points} index={idx} names={names} />
            ) : (
              wires.map(({ i, j, on }) => (
                <Connection
                  key={i + "-" + j}
                  from={i}
                  to={j}
                  on={on}
                  points={points}
                />
              ))
            )}
            {names.map(({ name, kind, caption, down }, i) => {
              if (!name) return null;
              const sel = i === idx;
              const type =
                kind === "Server"
                  ? down
                    ? sel
                      ? "SelectedDown"
                      : "Down"
                    : sel
                      ? "Selected"
                      : "Server"
                  : kind;
              return (
                <g
                  role="button"
                  aria-label={name}
                  aria-pressed={sel}
                  tabIndex={0}
                  key={name}
                  className={
                    "machine " + (sel ? "sel " : "") + (down ? "off" : "ok")
                  }
                  transform={
                    "translate(" +
                    points[i].join(" ") +
                    ")" +
                    (phone ? " scale(.82)" : "")
                  }
                  onClick={() => pick(name)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      pick(name);
                    }
                  }}
                >
                  <rect
                    x="-74"
                    y="-60"
                    width={148}
                    height={144}
                    fill="transparent"
                  />
                  {sel && (
                    <>
                      <path
                        d="M-57 17L0 -11 57 17 0 45Z"
                        fill="var(--selected)"
                        stroke={hot}
                        strokeWidth="1.5"
                      />
                      <path d="M-57 17V22L0 50 57 22V17L0 45Z" fill={hot} />
                    </>
                  )}
                  <DeviceIcon kind={type} />
                  <text
                    textAnchor="middle"
                    y={sel ? 70 : 61}
                    className="m-name"
                  >
                    {name}
                  </text>
                  {!phone && (
                    <text
                      textAnchor="middle"
                      y={sel ? 87 : 78}
                      className="m-sub"
                    >
                      {caption}
                    </text>
                  )}
                  {down && (
                    <g transform="translate(37 -36)">
                      <circle r="9" fill="var(--warn)" stroke="var(--void)" />
                      <path d="M-4 0h8" stroke="var(--void)" strokeWidth="2" />
                    </g>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      </div>
      <div className="legend">
        <span className="key on" />
        {reroute ? "Rerouted traffic" : "Selected path"}
        <span className="key" />
        Connection
      </div>
      <div className="mapstamp">
        <b>
          {f.Nodes.filter((n) => n.Healthy).length}/{f.Nodes.length}
        </b>{" "}
        instances online
      </div>
      <button className="jump" onClick={inspect}>
        <ChevronDown />
        Inspect {selected}
      </button>
    </div>
  );
}
