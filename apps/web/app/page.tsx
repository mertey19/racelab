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
  const { f: live, online, samples } = useExperimentStream();
  const health = useQuery({
    queryKey: ["health"],
    queryFn: ({ signal }) => api<Health>("health", undefined, signal),
    refetchInterval: 5000,
    retry: 1,
  });
  const [classic, setClassic] = useState(false);
  const [page, go] = useState(0),
    [hide, collapse] = useState(
      () => typeof window !== "undefined" && innerWidth <= 900,
    ),
    [light, theme] = useState(false),
    [show, present] = useState(false),
    [pending, busy] = useState(false),
    [error, alert] = useState(""),
    [dismissed, dismiss] = useState(""),
    [config, configure] = useState<Config>(),
    [pair, compare] = useState(Object.keys(pairs)[0]);
  const {
    frames,
    replay,
    pos,
    jump,
    playing,
    play,
    speed,
    adjust,
    loadReplay,
    closeReplay,
  } = useReplay();
  const [offset, change] = useState(0);
  const f = frames[pos] ?? live;
  const c = config ?? health.data?.Defaults;
  const history = useQuery({
    queryKey: ["history", offset],
    queryFn: ({ signal }) =>
      api<HistoryRow[]>("experiments?offset=" + offset, undefined, signal),
    enabled: [6, 8, 9].includes(page),
    refetchInterval: 2000,
  });
  const perform = useCallback(async (fn: () => Promise<void>) => {
    busy(true);
    alert("");
    try {
      await fn();
    } catch (e) {
      alert(String(e));
    } finally {
      busy(false);
    }
  }, []);
  if (!f || !c || !live)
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
  const active = running(live);
  const warning = f.Error || history.error?.message;
  const warningKey = f.ID + "/" + warning;
  const notice = error || (warningKey !== dismissed ? warning : "");
  const navigate = (i: number) => {
    go(i);
    setClassic(false);
    closeReplay();
    present(false);
    if (innerWidth <= 900) collapse(true);
  };
  const start = (cfg: Config, comparison?: string) =>
    perform(async () => {
      await api("benchmarks", variants(cfg, comparison));
      navigate(0);
      present(cfg.Demo);
    });
  const stop = () =>
    perform(async () => {
      await api("experiments/" + live.ID + "/stop", {});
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
  const entries = history.data ?? [];
  const timeline = (frames.length ? frames.slice(0, pos + 1) : samples).slice(
    -120,
  );
  const recorded = frames.length
    ? frames
    : samples.length && samples.at(-1)?.ID === live.ID
      ? samples
      : [live];
  const banner = notice && (
    <div className="notice" role="alert">
      <TriangleAlert />
      {notice}
      <button onClick={() => (error ? alert("") : dismiss(warningKey))}>
        Dismiss
      </button>
    </div>
  );
  if (page === 0 && !show && !classic) {
    return (
      <Workspace
        key={recorded[0].ID}
        frames={recorded}
        cursor={frames.length ? pos : recorded.length - 1}
        live={active}
        online={online}
        busy={active || pending || !health.data}
        notice={banner}
        nav={nav}
        icons={icons}
        go={navigate}
        stop={stop}
        start={() => start(c)}
        classic={() => {
          setClassic(true);
          collapse(innerWidth <= 900);
        }}
        historical={frames.length > 0}
        playing={playing}
        speed={speed}
        setSpeed={adjust}
        seek={(i, resume = false) => {
          if (!frames.length) replay(recorded);
          jump(Math.max(0, Math.min(i, recorded.length - 1)));
          play(resume);
        }}
        exit={() => navigate(0)}
      />
    );
  }
  const elapsed = [Math.floor(f.Elapsed / 60), Math.floor(f.Elapsed % 60)]
    .map((n) => String(n).padStart(2, "0"))
    .join(":");
  const progress = f.ID
    ? Math.min(100, (100 * f.Completed) / f.Config.Total)
    : 0;
  const group = entries.find(
    (r) =>
      r.Result &&
      r.Config.Group &&
      r.Config.Variant !== "warmup" &&
      (page !== 6 || r.Config.Variant !== "single"),
  )?.Config.Group;
  const rows = entries
    .filter(
      (r) =>
        r.Config.Group === group && r.Config.Variant !== "warmup" && r.Result,
    )
    .reverse()
    .map((r) => r.Result!);
  const ready = !active && !pending && !!health.data;
  const form = (
    <ExperimentForm c={c} set={configure} limit={health.data?.Limit ?? 0} />
  );
  const experimentButton = frames.length ? null : (
    <button className="primary" disabled={!ready} onClick={() => start(c)}>
      <Play />
      Start experiment
    </button>
  );
  const phase = !running(f)
    ? f.State === "idle"
      ? "Ready"
      : f.State === "finished"
        ? "Measured results"
        : f.State
    : !f.Config.Demo
      ? f.Config.Name
      : f.Fault
        ? f.Elapsed < 30
          ? "Instance unavailable"
          : "Traffic redistributed"
        : f.Elapsed < 10
          ? "Baseline traffic"
          : f.Elapsed < 20
            ? "Increased demand"
            : f.Elapsed < 40
              ? "Monitoring traffic"
              : "Restoring capacity";
  return (
    <div className="legacy">
      <div
        className={
          "shell " +
          (hide || show ? "hide " : "") +
          (show ? "show " : "") +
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
            {!show && (
              <button title="Toggle sidebar" onClick={() => collapse(!hide)}>
                <PanelLeft />
              </button>
            )}
            <strong>{show ? "RaceLab" : nav[page]}</strong>
            <ChevronRight />
            <span className="crumb">
              <FlaskConical />
              {f.ID ? f.Config.Name : "No active run"}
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
              {!show && (
                <button title="Switch theme" onClick={() => theme(!light)}>
                  {light ? <Moon /> : <Sun />}
                </button>
              )}
              <button title="Presentation mode" onClick={() => present(!show)}>
                {show ? (
                  <>
                    <ArrowLeft /> Exit
                  </>
                ) : (
                  <MonitorPlay />
                )}
              </button>
              {active ? (
                <button className="danger" onClick={stop}>
                  <Square />
                  Emergency stop
                </button>
              ) : show ? (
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
          {frames.length > 0 && (
            <div className="replay">
              <strong>Replay</strong>
              <button
                title="Previous"
                onClick={() => jump(Math.max(0, pos - 1))}
              >
                <SkipBack />
              </button>
              <button
                title="Play replay"
                onClick={() => {
                  if (pos === frames.length - 1) jump(0);
                  play(!playing);
                }}
              >
                {playing ? <Pause /> : <Play />}
              </button>
              <button
                title="Next"
                onClick={() => jump(Math.min(frames.length - 1, pos + 1))}
              >
                <SkipForward />
              </button>
              <input
                aria-label="Timeline"
                type="range"
                min="0"
                max={frames.length - 1}
                value={pos}
                onChange={(e) => jump(+e.target.value)}
              />
              <small>
                {num(f.Elapsed, 2)}s · {frames.length} frames · ~2 Hz
              </small>
              <select
                aria-label="Playback speed"
                value={speed}
                onChange={(e) => adjust(+e.target.value)}
              >
                {[0.25, 0.5, 1, 2, 4].map((v) => (
                  <option key={v} value={v}>
                    {v}×
                  </option>
                ))}
              </select>
              {["failure", "recovery"].map((k) => {
                const idx = frames.findIndex((v, i) =>
                  k === "failure"
                    ? v.Fault
                    : !!frames[i - 1]?.Fault && !v.Fault,
                );
                return (
                  <button key={k} disabled={idx < 0} onClick={() => jump(idx)}>
                    {k}
                  </button>
                );
              })}
              <button onClick={() => navigate(9)}>Exit</button>
            </div>
          )}
          {page < 2 || show ? (
            <>
              <Metrics f={f} samples={timeline} />
              <div className="workspace">
                <div className="stage">
                  <Topology frame={f} inspectable={page === 0 && !show} />
                  <div className="runbar">
                    {f.ID && !f.Config.Barrier && (
                      <div
                        className="progress"
                        title={
                          num(f.Completed) +
                          " of " +
                          num(f.Config.Total) +
                          " requests"
                        }
                      >
                        <div style={{ width: progress + "%" }} />
                      </div>
                    )}
                    <span
                      className={
                        "pill " + (f.Fault ? "red" : running(f) ? "green" : "")
                      }
                    >
                      <i />
                      {f.Fault === "offline" &&
                        f.Nodes.some((n) => !n.Healthy) && (
                          <span className="fault-target">
                            {f.Nodes.find((n) => !n.Healthy)?.Name}
                          </span>
                        )}
                      {f.Fault || f.State}
                    </span>
                    <span className="strategy">
                      <Layers3 />
                      {methods[f.Config.Method as keyof typeof methods]}
                    </span>
                    <span>
                      <Ticket />
                      Stock <b>{f.ID ? num(f.Remaining) : "—"}</b>
                    </span>
                    <span>
                      Confirmed <b className="green">{num(f.Confirmed)}</b>
                    </span>
                    <span className={f.Oversold ? "red" : ""}>
                      Oversold <b>{f.Oversold}</b>
                    </span>
                    {show ? (
                      <strong>
                        {phase} · {num(f.Elapsed, 1)}s
                      </strong>
                    ) : (
                      <button onClick={() => navigate(2)}>
                        <SlidersHorizontal />
                        Configure
                      </button>
                    )}
                  </div>

                  {page === 0 && !show && <Console f={f} />}
                </div>
                {page === 0 && !show && (
                  <Inspector f={f} samples={timeline} light={light} />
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
                    Set the routing policy and traffic limits for your next run.
                    Presets use their own settings.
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
                    Built-in experiments{" "}
                    <small>
                      {presets.length} presets · comparisons run sequentially
                    </small>
                  </h3>
                  <div className="presets">
                    {presets.map(([name, desc, props, mode], i) => (
                      <button
                        key={name}
                        disabled={!ready}
                        onClick={() =>
                          start(
                            { ...health.data!.Defaults, ...props, Name: name },
                            mode,
                          )
                        }
                      >
                        <b>{String(i + 1).padStart(2, "0")}</b>
                        <strong>{name}</strong>
                        <ArrowUpRight />
                        <p>{desc}</p>
                        <small>
                          {mode ?? props.Fault ?? "Idempotency"} ·{" "}
                          {num(props.Total ?? 1000)} requests ·{" "}
                          {props.Stock ?? 10}{" "}
                          {props.Stock === 1 ? "seat" : "seats"}
                        </small>
                      </button>
                    ))}
                  </div>
                </>
              )}
              {page === 3 && (
                <>
                  <h3>The last seat</h3>
                  <p>
                    Two real PostgreSQL reads rendezvous before either write.
                    Both stale writes then commit in sequence. This bypasses
                    HTTP timing.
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
                  {f.Config.Barrier && (
                    <>
                      {f.Events.filter((e) => e.Kind === "sql").map((e, i) => (
                        <p key={i}>
                          {i + 1}. {e.Message}
                        </p>
                      ))}
                      <KV
                        data={{ Committed: f.Confirmed, Oversold: f.Oversold }}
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
                    Change routing for the next run. Three transport failures
                    open the instance circuit for two seconds.
                  </p>
                  {form}
                  <h3>Current pool</h3>
                  {f.Nodes.map((n) => (
                    <details key={n.Name} open>
                      <summary>
                        {n.Name} · {n.Healthy ? "Healthy" : "Unavailable"}
                      </summary>
                      <KV
                        data={{
                          Active: n.Active,
                          Requests: n.Total,
                          Success: n.Success,
                          Failed: n.Failed,
                          Weight: n.Weight,
                          P95: num(n.P95, 2) + " ms",
                        }}
                      />
                    </details>
                  ))}
                </>
              )}
              {page === 5 && (
                <>
                  <p>
                    Faults are simulated inside RaceLab. They expire
                    automatically. The target applies to app and network faults.
                    Database delay affects writes. Worker controls affect queued
                    reservations.
                  </p>
                  <ExperimentForm c={c} limit={256} set={configure} chaos />
                  <div className="row">
                    <button
                      className="primary"
                      disabled={!active || !c.Fault}
                      onClick={() =>
                        perform(async () => {
                          await api("chaos/inject", {
                            Fault: c.Fault,
                            Target: c.Target,
                            Delay: c.Delay,
                            Probability: c.Probability,
                            FaultFor: c.FaultFor,
                          });
                          navigate(0);
                        })
                      }
                    >
                      Inject now
                    </button>
                    <button
                      disabled={!active || !live.Fault}
                      onClick={() =>
                        perform(async () => {
                          await api("chaos/recover", {});
                        })
                      }
                    >
                      Recover
                    </button>
                    {!active && experimentButton}
                  </div>
                  <p>
                    Start a run to schedule the selected fault, or inject it
                    into an active run.
                  </p>
                  <Metrics f={f} />
                </>
              )}
              {(page === 6 || page === 8) && (
                <>
                  {page === 6 && (
                    <>
                      <p>
                        Same seed and workload limits. A and B run in order. The
                        basic and resilient pair changes several variables at
                        once.
                      </p>
                      <select
                        aria-label="Comparison"
                        value={pair}
                        onChange={(e) => compare(e.target.value)}
                      >
                        {Object.keys(pairs).map((k) => (
                          <option key={k}>{k}</option>
                        ))}
                      </select>
                      <div className="split">
                        {variants(c, pair).map((v) => (
                          <div key={v.Variant}>
                            <h3>
                              {v.Variant} · {v.Method}
                            </h3>
                            <KV
                              data={{
                                Servers: v.Instances,
                                Routing: v.Policy,
                                Cache: v.Cache ? "On" : "Off",
                                Reads: v.Reads + "%",
                                Seed: v.Seed,
                              }}
                            />
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                  <details>
                    <summary>
                      Workload · {c.Repeat} repetition(s) · {c.Warmup}s warm-up
                    </summary>
                    {form}
                  </details>
                  <button
                    className="primary"
                    disabled={!ready}
                    onClick={() => start(c, page === 6 ? pair : undefined)}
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
                    Choose a sampled request to inspect gateway and application
                    timing. Times include nested work.
                  </p>
                  <Console f={f} trace />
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
                    offset,
                    change,
                  }}
                />
              )}
              {page === 10 && (
                <>
                  <h3>Run a controlled race</h3>
                  <p>
                    Open Race conditions and run the barrier. Read the SQL
                    events from oldest to newest. Compare inventory against the
                    number of committed sales.
                  </p>
                  <h3>Read the topology</h3>
                  <p>
                    Drag to orbit, scroll to zoom and select a label for
                    details. Links describe logical routes. Particles sample
                    recent operations. Queue depth counts outstanding outbox
                    work, including unacknowledged processing.
                  </p>
                  <h3>Interpret measurements</h3>
                  <p>
                    Latency is measured from routing to response at the gateway.
                    Sold-out responses are business rejections. Timeouts count
                    as technical errors. A timed-out write can still commit.
                    Compare against the SQL audit. Current throughput uses the
                    latest interval, completed runs show the overall rate.
                  </p>
                  <h3>Replay and tracing</h3>
                  <p>
                    History holds the measured reports and snapshot timeline.
                    Trace IDs correlate requests with the optional Jaeger
                    profile. See README for setup and limits.
                  </p>
                </>
              )}
              {page === 11 && (
                <>
                  <h3>Display</h3>
                  <div className="row">
                    <button onClick={() => theme(!light)}>
                      Use {light ? "dark" : "light"} theme
                    </button>
                    <button onClick={() => present(true)}>
                      Presentation mode
                    </button>
                    <button onClick={() => configure(undefined)}>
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
                      ...f.Meta,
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
