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
  navigate: (index: number) => void;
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
    navigate,
    live,
    historical,
    online,
    stop,
    classic,
  } = props;
  const [tab, setTab] = useState(0),
    [lightTheme, setLightTheme] = useState(false),
    [inspectorHidden, setInspectorHidden] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false),
    [copied, setCopied] = useState(false);
  const [compact, setCompact] = useState(false);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const selectedName = useView((s) => s.selected),
    select = useView((s) => s.pick);
  const latestFrame = frames.at(-1)!,
    frame = tab === 1 ? latestFrame : frames[cursor];
  const selected =
    selectedName.startsWith("app-") &&
    !frame.Nodes.some((node) => node.Name === selectedName)
      ? (frame.Nodes[0]?.Name ?? "Gateway")
      : selectedName;
  useEffect(() => {
    const media = window.matchMedia("(max-width:760px)");
    const resize = () => setCompact(media.matches);
    resize();
    media.addEventListener("change", resize);
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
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
    setInspectorHidden(false);
    setTab(0);
    window.scrollTo(0, 0);
  };
  const inspect = () => {
    setInspectorHidden(false);
    requestAnimationFrame(() =>
      workspaceRef.current
        ?.querySelector(".inspect")
        ?.scrollIntoView({ block: "start" }),
    );
  };
  const downloadRun = () => {
    const uri = URL.createObjectURL(
      new Blob([JSON.stringify({ ...latestFrame, frames }, null, 2)], {
        type: "application/json",
      }),
    );
    const link = document.createElement("a");
    link.href = uri;
    link.download = "racelab-" + latestFrame.ID.slice(0, 8) + ".json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(uri), 3000);
  };
  const copyId = async () => {
    try {
      await navigator.clipboard.writeText(latestFrame.ID);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      window.prompt("Run ID", latestFrame.ID);
    }
  };
  const track = <Timeline {...data} {...props} goNode={goNode} />;
  const status = historical ? "Replay" : latestFrame.State;
  const isRunning = running(latestFrame);
  return (
    <div className="instrument" ref={workspaceRef}>
      <div
        className={
          "desk " +
          (lightTheme ? "paper " : "") +
          (inspectorHidden ? "hide " : "") +
          ["overview", "performance", "logview"][tab]
        }
      >
        <header>
          <button
            className="menu-toggle"
            title="Toggle sidebar"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(!menuOpen)}
          >
            <Menu />
          </button>
          <div className="brand">
            <Brand />
            RaceLab
          </div>
          <i />
          <div className="crumb">
            <button onClick={() => navigate(2)}>
              <Layers3 />
              Experiments
            </button>
            <ChevronRight />
            <b>{latestFrame.ID ? latestFrame.Config.Name : "New run"}</b>
          </div>
          <div className="toolset">
            <button
              title={online ? "Stream" : "Polling"}
              className={"stream " + (online ? "connected" : "")}
              onClick={() => navigate(11)}
            >
              <Radio />
              <span>{online ? "Stream" : "Polling"}</span>
            </button>
            <button
              title="History"
              aria-label="History"
              onClick={() => navigate(9)}
            >
              <History />
            </button>
            <button title="3D workspace" onClick={classic}>
              <Box />
              3D
            </button>
            <button
              className="border export"
              disabled={!latestFrame.ID}
              title="Export recorded frames"
              onClick={downloadRun}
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
              <button className="primary" onClick={() => navigate(2)}>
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
              {isRunning || historical ? <Clock3 /> : <CircleCheck />}
              {status}
            </div>
            {latestFrame.ID && (
              <>
                <i />
                <span className="meta">
                  {new Date(latestFrame.Started).toLocaleDateString("en-US", {
                    month: "short",
                    day: "numeric",
                    year: "numeric",
                  })}
                </span>
                <i />
                <span>#{latestFrame.ID.slice(0, 8)}</span>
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
                  onClick={() => setLightTheme(!lightTheme)}
                >
                  {lightTheme ? <Moon /> : <Sun />}
                </button>
              </>
            )}
          </div>
        </div>
        {menuOpen && (
          <>
            <button
              aria-label="Close menu"
              className="scrim"
              onClick={() => setMenuOpen(false)}
            />
            <nav className="drawer">
              {nav.map((name, i) => {
                const Icon = icons[i];
                return (
                  <button
                    key={name}
                    onClick={() => {
                      setMenuOpen(false);
                      navigate(i);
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
        {!latestFrame.ID && (
          <div className="empty-run">
            <span>Start a run to see requests and remaining seats.</span>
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
        {latestFrame.ID && (
          <div className="run-strip">
            <span>{num(frame.Completed)} requests</span>
            <span>
              {num(tab === 1 || !running(frame) ? frame.RPS : frame.Current, 1)}{" "}
              req/s
            </span>
            <span>Stock {num(frame.Remaining)}</span>
            <span>Confirmed {num(frame.Confirmed)}</span>
            <span className={frame.Oversold ? "warning" : ""}>
              Oversold {num(frame.Oversold)}
            </span>
            {frame.Config.Barrier && (
              <span className={frame.Oversold ? "warning" : ""}>
                {frame.Oversold
                  ? "Inconsistent result"
                  : "Two synchronized reads"}
              </span>
            )}
            {live && !historical ? (
              <button onClick={() => navigate(5)}>Chaos lab</button>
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
                  frame={frame}
                  selected={selected}
                  compact={compact}
                  pick={goNode}
                  toggle={() => setInspectorHidden(!inspectorHidden)}
                  inspect={inspect}
                />
                {track}
              </div>
              <Inspector
                {...data}
                selected={selected}
                pick={select}
                seek={props.seek}
                close={() =>
                  compact ? window.scrollTo(0, 0) : setInspectorHidden(true)
                }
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
            <Requests frame={frame} open={goNode} details={classic}>
              {track}
            </Requests>
          )}
        </main>
      </div>
    </div>
  );
}
