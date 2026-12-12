"use client";
import { useEffect, useMemo, useState, useRef, type ReactNode } from "react";
import {
  Box,
  Check,
  Clock3,
  Copy,
  Download,
  History,
  Layers3,
  ListTree,
  Menu,
  Moon,
  Play,
  RotateCcw,
  Square,
  Sun,
  Workflow,
  ChartNoAxesCombined,
  ChevronRight,
  CircleCheck,
  Radio,
} from "lucide-react";
import { useView, running, num, type Frame } from "../model";
import { Brand, Summary } from "./summary";
import { Network } from "./network";
import { Inspector } from "./inspector";
import { Requests } from "./requests";
import { rates, intervals, type Transport } from "./series";
import { Timeline } from "./track";
import "./workspace.css";

type Props = Transport & {
  frames: Frame[];
  cursor: number;
  live: boolean;
  online: boolean;
  busy: boolean;
  notice: ReactNode;
  nav: string[];
  icons: (typeof Menu)[];
  go: (index: number) => void;
  stop: () => void;
  classic: () => void;
  start: () => void;
};
const names = ["Topology", "Performance", "Request log"];
const tabIcons = [Workflow, ChartNoAxesCombined, ListTree];
export default function Workspace(props: Props) {
  const {
    frames,
    cursor,
    nav,
    icons,
    go,
    live,
    historical,
    online,
    stop,
    classic,
  } = props;
  const [tab, setTab] = useState(0),
    [paper, setPaper] = useState(false),
    [hide, setHide] = useState(false);
  const [menu, showMenu] = useState(false),
    [copied, copy] = useState(false);
  const [compact, setCompact] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const target = useView((s) => s.selected),
    select = useView((s) => s.pick);
  const run = frames.at(-1)!,
    f = tab === 1 ? run : frames[cursor];
  const selected =
    target.startsWith("app-") && !f.Nodes.some((n) => n.Name === target)
      ? (f.Nodes[0]?.Name ?? "Gateway")
      : target;
  useEffect(() => {
    const media = window.matchMedia("(max-width:760px)");
    const resize = () => setCompact(media.matches);
    resize();
    media.addEventListener("change", resize);
    const close = (e: KeyboardEvent) => {
      if (e.key === "Escape") showMenu(false);
    };
    window.addEventListener("keydown", close);
    return () => {
      media.removeEventListener("change", resize);
      window.removeEventListener("keydown", close);
    };
  }, []);
  const issues = useMemo(() => intervals(frames), [frames]);
  const values = useMemo(() => rates(frames), [frames]);
  const data = { frames, cursor, values, issues, compact };
  const goNode = (name: string) => {
    select(name);
    setHide(false);
    setTab(0);
    window.scrollTo(0, 0);
  };
  const inspect = () => {
    setHide(false);
    requestAnimationFrame(() =>
      ref.current
        ?.querySelector(".inspect")
        ?.scrollIntoView({ block: "start" }),
    );
  };
  const save = () => {
    const uri = URL.createObjectURL(
      new Blob([JSON.stringify({ ...run, frames }, null, 2)], {
        type: "application/json",
      }),
    );
    const a = document.createElement("a");
    a.href = uri;
    a.download = "racelab-" + run.ID.slice(0, 8) + ".json";
    a.click();
    setTimeout(() => URL.revokeObjectURL(uri), 3000);
  };
  const copyId = async () => {
    try {
      await navigator.clipboard.writeText(run.ID);
      copy(true);
      setTimeout(() => copy(false), 1500);
    } catch {
      window.prompt("Run ID", run.ID);
    }
  };
  const track = <Timeline {...data} {...props} goNode={goNode} />;
  const status = historical ? "Replay" : run.State;
  const onlineState = running(run);
  return (
    <div className="instrument" ref={ref}>
      <div
        className={
          "desk " +
          (paper ? "paper " : "") +
          (hide ? "hide " : "") +
          ["overview", "performance", "logview"][tab]
        }
      >
        <header>
          <button
            className="menu-toggle"
            title="Toggle sidebar"
            aria-expanded={menu}
            onClick={() => showMenu(!menu)}
          >
            <Menu />
          </button>
          <div className="brand">
            <Brand />
            RaceLab
          </div>
          <i />
          <div className="crumb">
            <button onClick={() => go(2)}>
              <Layers3 />
              Experiments
            </button>
            <ChevronRight />
            <b>{run.ID ? run.Config.Name : "New run"}</b>
          </div>
          <div className="toolset">
            <button
              title={online ? "Stream" : "Polling"}
              className={"stream " + (online ? "connected" : "")}
              onClick={() => go(11)}
            >
              <Radio />
              <span>{online ? "Stream" : "Polling"}</span>
            </button>
            <button title="History" aria-label="History" onClick={() => go(9)}>
              <History />
            </button>
            <button title="3D workspace" onClick={classic}>
              <Box />
              3D
            </button>
            <button
              className="border export"
              disabled={!run.ID}
              title="Export recorded frames"
              onClick={save}
            >
              <Download />
              Export
            </button>
            {live ? (
              <button className="emergency" onClick={stop}>
                <Square />
                {historical ? "Stop live run" : "Emergency stop"}
              </button>
            ) : (
              <button className="primary" onClick={() => go(2)}>
                <Play />
                New run
              </button>
            )}
          </div>
        </header>
        <div className="nav">
          <div className="tabs">
            {names.map((name, i) => {
              const Icon = tabIcons[i];
              return (
                <button
                  key={name}
                  className={i === tab ? "chosen" : ""}
                  onClick={() => setTab(i)}
                >
                  <Icon />
                  {name}
                </button>
              );
            })}
          </div>
          <div className="info">
            <div className={"complete " + status}>
              {onlineState || historical ? <Clock3 /> : <CircleCheck />}
              {status}
            </div>
            {run.ID && (
              <>
                <i />
                <span className="meta">
                  {new Date(run.Started).toLocaleDateString("en-US", {
                    month: "short",
                    day: "numeric",
                    year: "numeric",
                  })}
                </span>
                <i />
                <span>#{run.ID.slice(0, 8)}</span>
                <button title="Copy run ID" onClick={copyId}>
                  {copied ? <Check /> : <Copy />}
                </button>
              </>
            )}
            {tab === 0 && (
              <>
                <i />
                <button
                  title="Switch canvas theme"
                  onClick={() => setPaper(!paper)}
                >
                  {paper ? <Moon /> : <Sun />}
                </button>
              </>
            )}
          </div>
        </div>
        {menu && (
          <>
            <button
              aria-label="Close menu"
              className="scrim"
              onClick={() => showMenu(false)}
            />
            <nav className="drawer">
              {nav.map((name, i) => {
                const Icon = icons[i];
                return (
                  <button
                    key={name}
                    onClick={() => {
                      showMenu(false);
                      go(i);
                    }}
                  >
                    <Icon />
                    {name}
                  </button>
                );
              })}
              <hr />
              <button onClick={classic}>
                <Box />
                3D workspace
              </button>
            </nav>
          </>
        )}
        {props.notice && <div className="desk-notice">{props.notice}</div>}
        {!run.ID && (
          <div className="empty-run">
            <span>Run a ticket experiment to see traffic and inventory.</span>
            <button
              className="primary"
              disabled={props.busy}
              onClick={props.start}
            >
              <Play />
              Start experiment
            </button>
          </div>
        )}
        {run.ID && (
          <div className="run-strip">
            <span>{num(f.Completed)} requests</span>
            <span>
              {num(tab === 1 || !running(f) ? f.RPS : f.Current, 1)} req/s
            </span>
            <span>Stock {num(f.Remaining)}</span>
            <span>Confirmed {num(f.Confirmed)}</span>
            <span className={f.Oversold ? "warning" : ""}>
              Oversold {num(f.Oversold)}
            </span>
            {f.Config.Barrier && (
              <span className={f.Oversold ? "warning" : ""}>
                {f.Oversold ? "Inconsistent result" : "Two synchronized reads"}
              </span>
            )}
            {live && !historical ? (
              <button onClick={() => go(5)}>Chaos lab</button>
            ) : (
              <button
                disabled={frames.length < 2}
                onClick={() => {
                  setTab(0);
                  props.seek(0, true);
                }}
              >
                <RotateCcw />
                Replay run
              </button>
            )}
          </div>
        )}
        <main>
          {tab === 0 ? (
            <>
              <div className="stage">
                <Network
                  frame={f}
                  selected={selected}
                  compact={compact}
                  pick={goNode}
                  toggle={() => setHide(!hide)}
                  inspect={inspect}
                />
                {track}
              </div>
              <Inspector
                {...data}
                selected={selected}
                pick={select}
                seek={props.seek}
                close={() => (compact ? window.scrollTo(0, 0) : setHide(true))}
              />
            </>
          ) : tab === 1 ? (
            <Summary
              {...data}
              open={goNode}
              inspect={(k, name) => {
                goNode(name);
                props.seek(k);
              }}
            />
          ) : (
            <Requests frame={f} open={goNode} details={classic}>
              {track}
            </Requests>
          )}
        </main>
      </div>
    </div>
  );
}
