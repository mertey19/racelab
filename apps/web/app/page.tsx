"use client";
import dynamic from "next/dynamic";
import { useState, useCallback } from "react";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { motion } from "motion/react";
import {
  PanelsTopLeft,
  Network,
  FlaskConical,
  GitFork,
  Scale,
  Zap,
  Columns2,
  Route,
  Gauge,
  History,
  BookOpen,
  Settings2,
  Play,
  Square,
  Moon,
  Sun,
  PanelLeft,
  MonitorPlay,
  ChevronRight,
  SlidersHorizontal,
  Pause,
  SkipBack,
  SkipForward,
  ArrowLeft,
  Activity,
  Radio,
  Timer,
  Ticket,
  ArrowUpRight,
  Server,
  Layers3,
  TriangleAlert,
} from "lucide-react";
import {
  api,
  variants,
  presets,
  pairs,
  methods,
  running,
  num,
  type Config,
  type Health,
  type HistoryRow,
} from "./model";
import { Console, Inspector, Metrics, KV } from "./panels";
import { Report } from "./report";
import { HistoryPanel, useReplay } from "./history";
import { ExperimentForm } from "./experiment-form";
import { useExperimentStream } from "./use-experiment-stream";
import Workspace from "./workspace";
import { Brand } from "./workspace/summary";
const Topology = dynamic(() => import("./topology"), {
  ssr: false,
  loading: () => <div className="empty">Preparing renderer…</div>,
});
const nav = [
  "Overview",
  "Live topology",
  "Experiments",
  "Race conditions",
  "Load balancing",
  "Chaos lab",
  "Comparison",
  "Request tracing",
  "Benchmarks",
  "History",
  "Documentation",
  "Settings",
];
const icons = [
  PanelsTopLeft,
  Network,
  FlaskConical,
  GitFork,
  Scale,
  Zap,
  Columns2,
  Route,
  Gauge,
  History,
  BookOpen,
  Settings2,
];
function Laboratory() {
  const { liveFrame, online, samples } = useExperimentStream();
  const health = useQuery({
    queryKey: ["health"],
    queryFn: ({ signal }) => api<Health>("health", undefined, signal),
    refetchInterval: 5000,
    retry: 1,
  });
  const [classic, setClassic] = useState(false);
  const [page, setPage] = useState(0),
    [sidebarCollapsed, setSidebarCollapsed] = useState(
      () => typeof window !== "undefined" && innerWidth <= 900,
    ),
    [light, setLight] = useState(false),
    [presentationMode, setPresentationMode] = useState(false),
    [pending, setPending] = useState(false),
    [error, setError] = useState(""),
    [dismissedWarningKey, setDismissedWarningKey] = useState(""),
    [draftConfig, setDraftConfig] = useState<Config>(),
    [comparisonPair, setComparisonPair] = useState(Object.keys(pairs)[0]);
  const {
    replayFrames,
    setReplayFrames,
    frameIndex,
    setFrameIndex,
    playing,
    setPlaying,
    speed,
    setSpeed,
    loadReplay,
    closeReplay,
  } = useReplay();
  const [historyOffset, setHistoryOffset] = useState(0);
  const frame = replayFrames[frameIndex] ?? liveFrame;
  const config = draftConfig ?? health.data?.Defaults;
  const historyQuery = useQuery({
    queryKey: ["history", historyOffset],
    queryFn: ({ signal }) =>
      api<HistoryRow[]>(
        "experiments?offset=" + historyOffset,
        undefined,
        signal,
      ),
    enabled: [6, 8, 9].includes(page),
    refetchInterval: 2000,
  });
  const perform = useCallback(async (action: () => Promise<void>) => {
    setPending(true);
    setError("");
    try {
      await action();
    } catch (actionError) {
      setError(String(actionError));
    } finally {
      setPending(false);
    }
  }, []);
  if (!frame || !config || !liveFrame)
    return (
      <div className="legacy">
        <main className="boot">
          <Activity />
          {health.isError
            ? "Gateway unavailable · reconnecting…"
            : "Connecting to RaceLab…"}
        </main>
      </div>
    );
  const liveRunActive = running(liveFrame);
  const warning = frame.Error || historyQuery.error?.message;
  const warningKey = frame.ID + "/" + warning;
  const notice = error || (warningKey !== dismissedWarningKey ? warning : "");
  const navigate = (pageIndex: number) => {
    setPage(pageIndex);
    setClassic(false);
    closeReplay();
    setPresentationMode(false);
    if (innerWidth <= 900) setSidebarCollapsed(true);
  };
  const start = (runConfig: Config, comparison?: string) =>
    perform(async () => {
      await api("benchmarks", variants(runConfig, comparison));
      navigate(0);
      setPresentationMode(runConfig.Demo);
    });
  const stop = () =>
    perform(async () => {
      await api("experiments/" + liveFrame.ID + "/stop", {});
    });
  const barrier = () =>
    start({
      ...health.data!.Defaults,
      Name: "Synchronization barrier",
      Method: "naive",
      Total: 2,
      Stock: 1,
      Barrier: true,
    });
  const demo = () =>
    start({
      ...health.data!.Defaults,
      Name: "Server failover",
      Demo: true,
      Fault: "offline",
      FaultAt: 20,
      FaultFor: 20,
      Rate: 220,
      Total: 15000,
      Seconds: 50,
      Reads: 65,
      Cache: true,
      Stock: 3000,
    });
  const openReplay = (id: string) =>
    perform(() => loadReplay(id, () => navigate(0)));
  const reset = (id: string) =>
    perform(async () => {
      const { ID } = await api<{ ID: string }>(
        "experiments/" + id + "/reset",
        {},
      );
      await api("experiments/" + ID + "/start", {});
      navigate(0);
    });
  const entries = historyQuery.data ?? [];
  const timeline = (
    replayFrames.length ? replayFrames.slice(0, frameIndex + 1) : samples
  ).slice(-120);
  const workspaceFrames = replayFrames.length
    ? replayFrames
    : samples.length && samples.at(-1)?.ID === liveFrame.ID
      ? samples
      : [liveFrame];
  const banner = notice && (
    <div className="notice" role="alert">
      <TriangleAlert />
      {notice}
      <button
        onClick={() =>
          error ? setError("") : setDismissedWarningKey(warningKey)
        }
      >
        Dismiss
      </button>
    </div>
  );
  if (page === 0 && !presentationMode && !classic) {
    return (
      <Workspace
        key={workspaceFrames[0].ID}
        frames={workspaceFrames}
        cursor={replayFrames.length ? frameIndex : workspaceFrames.length - 1}
        live={liveRunActive}
        online={online}
        busy={liveRunActive || pending || !health.data}
        notice={banner}
        nav={nav}
        icons={icons}
        navigate={navigate}
        stop={stop}
        start={() => start(config)}
        classic={() => {
          setClassic(true);
          setSidebarCollapsed(innerWidth <= 900);
        }}
        historical={replayFrames.length > 0}
        playing={playing}
        speed={speed}
        setSpeed={setSpeed}
        seek={(index, resume = false) => {
          if (!replayFrames.length) setReplayFrames(workspaceFrames);
          setFrameIndex(
            Math.max(0, Math.min(index, workspaceFrames.length - 1)),
          );
          setPlaying(resume);
        }}
        exit={() => navigate(0)}
      />
    );
  }
  const elapsed = [
    Math.floor(frame.Elapsed / 60),
    Math.floor(frame.Elapsed % 60),
  ]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
  const progress = frame.ID
    ? Math.min(100, (100 * frame.Completed) / frame.Config.Total)
    : 0;
  const groupId = entries.find(
    (entry) =>
      entry.Result &&
      entry.Config.Group &&
      entry.Config.Variant !== "warmup" &&
      (page !== 6 || entry.Config.Variant !== "single"),
  )?.Config.Group;
  const rows = entries
    .filter(
      (entry) =>
        entry.Config.Group === groupId &&
        entry.Config.Variant !== "warmup" &&
        entry.Result,
    )
    .reverse()
    .map((entry) => entry.Result!);
  const ready = !liveRunActive && !pending && !!health.data;
  const form = (
    <ExperimentForm
      config={config}
      onChange={setDraftConfig}
      limit={health.data?.Limit ?? 0}
    />
  );
  const experimentButton = replayFrames.length ? null : (
    <button className="primary" disabled={!ready} onClick={() => start(config)}>
      <Play />
      Start experiment
    </button>
  );
  const phase = !running(frame)
    ? frame.State === "idle"
      ? "Ready"
      : frame.State === "finished"
        ? "Measured results"
        : frame.State
    : !frame.Config.Demo
      ? frame.Config.Name
      : frame.Fault
        ? frame.Elapsed < 30
          ? "Instance unavailable"
          : "Traffic redistributed"
        : frame.Elapsed < 10
          ? "Baseline traffic"
          : frame.Elapsed < 20
            ? "Increased demand"
            : frame.Elapsed < 40
              ? "Monitoring traffic"
              : "Restoring capacity";
  return (
    <div className="legacy">
      <div
        className={
          "shell " +
          (sidebarCollapsed || presentationMode ? "hide " : "") +
          (presentationMode ? "show " : "") +
          (light ? "light " : "")
        }
      >
        <nav>
          <div className="brand">
            <Brand />
            RaceLab
          </div>
          {nav.map((name, i) => {
            const Icon = icons[i];
            return (
              <div key={i}>
                {[0, 2, 6, 10].includes(i) && (
                  <h5>
                    {
                      (
                        {
                          0: "Workspace",
                          2: "Laboratory",
                          6: "Analysis",
                          10: "System",
                        } as Record<number, string>
                      )[i]
                    }
                  </h5>
                )}
                <button
                  className={i === page ? "current" : ""}
                  onClick={() => navigate(i)}
                >
                  <Icon />
                  {name}
                </button>
              </div>
            );
          })}
          <div className="navfoot">
            <div className="local-icon">
              <Server />
            </div>
            <div>
              Local environment
              <small className={health.isError ? "red" : "green"}>
                <i />
                {health.isError ? "Disconnected" : "Gateway connected"}
              </small>
            </div>
          </div>
        </nav>
        <main>
          <header>
            {!presentationMode && (
              <button
                title="Toggle sidebar"
                onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
              >
                <PanelLeft />
              </button>
            )}
            <strong>{presentationMode ? "RaceLab" : nav[page]}</strong>
            <ChevronRight />
            <span className="crumb">
              <FlaskConical />
              {frame.ID ? frame.Config.Name : "No active run"}
            </span>
            <div className="actions">
              <small className={health.isError ? "red" : "green"}>
                <i /> {health.isError ? "Offline" : "API"}
              </small>
              <small className={online ? "green" : "amber"}>
                <Radio />
                {online ? "Stream" : "Polling"}
              </small>
              <span className="rate">
                <Timer />
                {elapsed}
              </span>
              {!presentationMode && (
                <button title="Switch theme" onClick={() => setLight(!light)}>
                  {light ? <Moon /> : <Sun />}
                </button>
              )}
              <button
                title="Presentation mode"
                onClick={() => setPresentationMode(!presentationMode)}
              >
                {presentationMode ? (
                  <>
                    <ArrowLeft /> Exit
                  </>
                ) : (
                  <MonitorPlay />
                )}
              </button>
              {liveRunActive ? (
                <button className="danger" onClick={stop}>
                  <Square />
                  Emergency stop
                </button>
              ) : presentationMode ? (
                <button onClick={demo} className="primary">
                  <Play />
                  Run demo
                </button>
              ) : (
                experimentButton
              )}
            </div>
          </header>
          {banner}
          {replayFrames.length > 0 && (
            <div className="replay">
              <strong>Replay</strong>
              <button
                title="Previous"
                onClick={() => setFrameIndex(Math.max(0, frameIndex - 1))}
              >
                <SkipBack />
              </button>
              <button
                title="Play replay"
                onClick={() => {
                  if (frameIndex === replayFrames.length - 1) setFrameIndex(0);
                  setPlaying(!playing);
                }}
              >
                {playing ? <Pause /> : <Play />}
              </button>
              <button
                title="Next"
                onClick={() =>
                  setFrameIndex(
                    Math.min(replayFrames.length - 1, frameIndex + 1),
                  )
                }
              >
                <SkipForward />
              </button>
              <input
                aria-label="Timeline"
                type="range"
                min="0"
                max={replayFrames.length - 1}
                value={frameIndex}
                onChange={(event) => setFrameIndex(+event.target.value)}
              />
              <small>
                {num(frame.Elapsed, 2)}s · {replayFrames.length} frames · ~2 Hz
              </small>
              <select
                aria-label="Playback speed"
                value={speed}
                onChange={(event) => setSpeed(+event.target.value)}
              >
                {[0.25, 0.5, 1, 2, 4].map((playbackRate) => (
                  <option key={playbackRate} value={playbackRate}>
                    {playbackRate}×
                  </option>
                ))}
              </select>
              {["failure", "recovery"].map((marker) => {
                const markerIndex = replayFrames.findIndex((sample, i) =>
                  marker === "failure"
                    ? sample.Fault
                    : !!replayFrames[i - 1]?.Fault && !sample.Fault,
                );
                return (
                  <button
                    key={marker}
                    disabled={markerIndex < 0}
                    onClick={() => setFrameIndex(markerIndex)}
                  >
                    {marker}
                  </button>
                );
              })}
              <button onClick={() => navigate(9)}>Exit</button>
            </div>
          )}
          {page < 2 || presentationMode ? (
            <>
              <Metrics frame={frame} samples={timeline} />
              <div className="workspace">
                <div className="stage">
                  <Topology
                    frame={frame}
                    inspectable={page === 0 && !presentationMode}
                  />
                  <div className="runbar">
                    {frame.ID && !frame.Config.Barrier && (
                      <div
                        className="progress"
                        title={
                          num(frame.Completed) +
                          " of " +
                          num(frame.Config.Total) +
                          " requests"
                        }
                      >
                        <div style={{ width: progress + "%" }} />
                      </div>
                    )}
                    <span
                      className={
                        "pill " +
                        (frame.Fault ? "red" : running(frame) ? "green" : "")
                      }
                    >
                      <i />
                      {frame.Fault === "offline" &&
                        frame.Nodes.some((node) => !node.Healthy) && (
                          <span className="fault-target">
                            {frame.Nodes.find((node) => !node.Healthy)?.Name}
                          </span>
                        )}
                      {frame.Fault || frame.State}
                    </span>
                    <span className="strategy">
                      <Layers3 />
                      {methods[frame.Config.Method as keyof typeof methods]}
                    </span>
                    <span>
                      <Ticket />
                      Stock <b>{frame.ID ? num(frame.Remaining) : "—"}</b>
                    </span>
                    <span>
                      Confirmed <b className="green">{num(frame.Confirmed)}</b>
                    </span>
                    <span className={frame.Oversold ? "red" : ""}>
                      Oversold <b>{frame.Oversold}</b>
                    </span>
                    {presentationMode ? (
                      <strong>
                        {phase} · {num(frame.Elapsed, 1)}s
                      </strong>
                    ) : (
                      <button onClick={() => navigate(2)}>
                        <SlidersHorizontal />
                        Configure
                      </button>
                    )}
                  </div>

                  {page === 0 && !presentationMode && <Console frame={frame} />}
                </div>
                {page === 0 && !presentationMode && (
                  <Inspector frame={frame} samples={timeline} light={light} />
                )}
              </div>
            </>
          ) : (
            <motion.article
              key={page}
              initial={{ opacity: 0.5 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.14 }}
            >
              <h2>{nav[page]}</h2>
              {page === 2 && (
                <>
                  <p>
                    Start a run with the settings below, or pick a preset to run
                    it with its own settings.
                  </p>
                  {form}
                  <div className="row">
                    {experimentButton}
                    <button disabled={!ready} onClick={demo}>
                      <MonitorPlay />
                      60 s demo
                    </button>
                  </div>
                  <h3 className="shelf">
                    Presets{" "}
                    <small>{presets.length} scenarios · A runs before B</small>
                  </h3>
                  <div className="presets">
                    {presets.map(
                      ([name, description, overrides, comparison], i) => (
                        <button
                          key={name}
                          disabled={!ready}
                          onClick={() =>
                            start(
                              {
                                ...health.data!.Defaults,
                                ...overrides,
                                Name: name,
                              },
                              comparison,
                            )
                          }
                        >
                          <b>{String(i + 1).padStart(2, "0")}</b>
                          <strong>{name}</strong>
                          <ArrowUpRight />
                          <p>{description}</p>
                          <small>
                            {comparison ?? overrides.Fault ?? "Idempotency"} ·{" "}
                            {num(overrides.Total ?? 1000)} requests ·{" "}
                            {overrides.Stock ?? 10}{" "}
                            {overrides.Stock === 1 ? "seat" : "seats"}
                          </small>
                        </button>
                      ),
                    )}
                  </div>
                </>
              )}
              {page === 3 && (
                <>
                  <h3>The last seat</h3>
                  <p>
                    Both buyers read one seat left. The test pauses them there,
                    then lets A book first. B still writes zero and gets a
                    booking too. This test runs directly against PostgreSQL.
                  </p>
                  <div className="row">
                    <button
                      disabled={!ready}
                      className="primary"
                      onClick={barrier}
                    >
                      Run deterministic race
                    </button>
                    <button
                      disabled={!ready}
                      onClick={() =>
                        start(
                          {
                            ...health.data!.Defaults,
                            Stock: 1,
                            Total: 100,
                            Rate: 2500,
                          },
                          "Naive vs atomic",
                        )
                      }
                    >
                      Compare naive and atomic
                    </button>
                  </div>
                  {frame.Config.Barrier && (
                    <>
                      {frame.Events.filter((event) => event.Kind === "sql").map(
                        (event, i) => (
                          <p key={i}>
                            {i + 1}. {event.Message}
                          </p>
                        ),
                      )}
                      <KV
                        data={{
                          Committed: frame.Confirmed,
                          Oversold: frame.Oversold,
                        }}
                      />
                    </>
                  )}
                  <h3>Reservation strategies</h3>
                  {form}
                </>
              )}
              {page === 4 && (
                <>
                  <p>
                    Choose how the next run routes requests. After three
                    consecutive failures, the gateway skips that server for two
                    seconds.
                  </p>
                  {form}
                  <h3>Current pool</h3>
                  {frame.Nodes.map((node) => (
                    <details key={node.Name} open>
                      <summary>
                        {node.Name} · {node.Healthy ? "Healthy" : "Unavailable"}
                      </summary>
                      <KV
                        data={{
                          Active: node.Active,
                          Requests: node.Total,
                          Success: node.Success,
                          Failed: node.Failed,
                          Weight: node.Weight,
                          P95: num(node.P95, 2) + " ms",
                        }}
                      />
                    </details>
                  ))}
                </>
              )}
              {page === 5 && (
                <>
                  <p>
                    The target selects the app for server and network faults.
                    Database delay slows writes. Worker faults apply to queued
                    orders. All faults expire automatically.
                  </p>
                  <ExperimentForm
                    config={config}
                    limit={256}
                    onChange={setDraftConfig}
                    chaos
                  />
                  <div className="row">
                    <button
                      className="primary"
                      disabled={!liveRunActive || !config.Fault}
                      onClick={() =>
                        perform(async () => {
                          await api("chaos/inject", {
                            Fault: config.Fault,
                            Target: config.Target,
                            Delay: config.Delay,
                            Probability: config.Probability,
                            FaultFor: config.FaultFor,
                          });
                          navigate(0);
                        })
                      }
                    >
                      Inject now
                    </button>
                    <button
                      disabled={!liveRunActive || !liveFrame.Fault}
                      onClick={() =>
                        perform(async () => {
                          await api("chaos/recover", {});
                        })
                      }
                    >
                      Recover
                    </button>
                    {!liveRunActive && experimentButton}
                  </div>
                  <p>
                    Start an experiment to use the schedule. During a run,
                    choose Inject now to skip the wait.
                  </p>
                  <Metrics frame={frame} />
                </>
              )}
              {(page === 6 || page === 8) && (
                <>
                  {page === 6 && (
                    <>
                      <p>
                        A runs first, then B gets fresh stock and the same seed.
                        Basic vs resilient changes the app count, cache and
                        booking method together.
                      </p>
                      <select
                        aria-label="Comparison"
                        value={comparisonPair}
                        onChange={(event) =>
                          setComparisonPair(event.target.value)
                        }
                      >
                        {Object.keys(pairs).map((pairName) => (
                          <option key={pairName}>{pairName}</option>
                        ))}
                      </select>
                      <div className="split">
                        {variants(config, comparisonPair).map((variant) => (
                          <div key={variant.Variant}>
                            <h3>
                              {variant.Variant} · {variant.Method}
                            </h3>
                            <KV
                              data={{
                                Servers: variant.Instances,
                                Routing: variant.Policy,
                                Cache: variant.Cache ? "On" : "Off",
                                Reads: variant.Reads + "%",
                                Seed: variant.Seed,
                              }}
                            />
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                  <details>
                    <summary>
                      Workload · {config.Repeat}{" "}
                      {config.Repeat === 1 ? "run" : "runs"} · {config.Warmup}s
                      warm-up
                    </summary>
                    {form}
                  </details>
                  <button
                    className="primary"
                    disabled={!ready}
                    onClick={() =>
                      start(config, page === 6 ? comparisonPair : undefined)
                    }
                  >
                    {page === 6 ? "Run comparison" : "Run benchmark"}
                  </button>
                  <h3>Latest measurements</h3>
                  <Report rows={rows} />
                </>
              )}
              {page === 7 && (
                <>
                  <p>
                    Select a request to see where it spent time. Each span
                    includes the work nested inside it.
                  </p>
                  <Console frame={frame} trace />
                </>
              )}
              {page === 9 && (
                <HistoryPanel
                  {...{
                    entries,
                    ready,
                    pending,
                    openReplay,
                    reset,
                    offset: historyOffset,
                    onOffsetChange: setHistoryOffset,
                  }}
                />
              )}
              {page === 10 && (
                <>
                  <h3>Why did one seat sell twice?</h3>
                  <p>
                    In Race conditions, choose Run deterministic race. Read the
                    SQL log from the start. Both buyers see the same seat before
                    either one books it. Check Confirmed against the initial
                    stock to spot the extra sale.
                  </p>
                  <h3>Follow a request</h3>
                  <p>
                    Select a service to see its traffic. In 3D, drag to orbit
                    and scroll to zoom. The moving dots show a sample of recent
                    requests. Queue depth includes orders still being processed.
                  </p>
                  <h3>Check the outcome</h3>
                  <p>
                    A sold-out response counts as a rejection. A timeout counts
                    as an error, even if the write later commits. Check the
                    database totals in the report before retrying a booking.
                  </p>
                  <h3>Replay a run</h3>
                  <p>
                    Open a run in History and choose Replay. Moving the playhead
                    changes the request log while Performance keeps the final
                    totals. With tracing enabled, use the trace ID to find the
                    request in Jaeger.
                  </p>
                </>
              )}
              {page === 11 && (
                <>
                  <h3>Display</h3>
                  <div className="row">
                    <button onClick={() => setLight(!light)}>
                      Use {light ? "dark" : "light"} theme
                    </button>
                    <button onClick={() => setPresentationMode(true)}>
                      Presentation mode
                    </button>
                    <button onClick={() => setDraftConfig(undefined)}>
                      Restore defaults
                    </button>
                  </div>
                  <h3>Runtime</h3>
                  <KV
                    data={{
                      Transport: online ? "WebSocket" : "HTTP polling",
                      Redis: health.data?.Redis ? "Configured" : "Disabled",
                      RabbitMQ: health.data?.Queue ? "Configured" : "Disabled",
                      Concurrency: health.data?.Limit ?? "N/A",
                      ...frame.Meta,
                    }}
                  />
                </>
              )}
            </motion.article>
          )}
        </main>
      </div>
    </div>
  );
}
export default function Page() {
  const [client] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={client}>
      <Laboratory />
    </QueryClientProvider>
  );
}
