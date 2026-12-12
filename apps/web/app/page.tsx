"use client";
import dynamic from "next/dynamic";
import { Fragment, useEffect, useState, useCallback } from "react";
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
  faults,
  methods,
  policies,
  running,
  num,
  type Config,
  type Frame,
  type Health,
  type HistoryRow,
} from "./model";
import { Console, Inspector, Metrics, Report, KV } from "./panels";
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
const options = (list: Record<string, string>) =>
  Object.entries(list).map(([k, v]) => (
    <option key={k} value={k}>
      {v}
    </option>
  ));
const parameters = {
  Instances: "App instances",
  Stock: "Initial stock",
  Total: "Total requests",
  Users: "Concurrency",
  Rate: "Target req/s",
  Seconds: "Time cap · s",
  Reads: "Reads · %",
  Timeout: "Timeout · ms",
  Seed: "Random seed",
  RampUp: "Ramp up · s",
  RampDown: "Ramp down · s",
  Repeat: "Repetitions",
  Warmup: "Warm-up · s",
};
const chaosFields = {
  Delay: "Delay · ms",
  FaultFor: "Duration · s",
  Probability: "Failure · %",
  FaultAt: "Start after · s",
};
type SetConfig = (v: Config) => void;
function Form({
  c,
  set,
  limit,
  chaos = false,
}: {
  c: Config;
  set: SetConfig;
  limit: number;
  chaos?: boolean;
}) {
  const part = chaos ? chaosFields : parameters;
  return (
    <div className={chaos ? "form" : "form configuration"}>
      {chaos ? (
        <>
          <label>
            Application-level fault
            <select
              value={c.Fault}
              onChange={(e) => set({ ...c, Fault: e.target.value })}
            >
              <option value="">None</option>
              {options(faults)}
            </select>
          </label>
          <label>
            Target
            <select
              value={c.Target}
              onChange={(e) => set({ ...c, Target: +e.target.value })}
            >
              {[0, 1, 2].slice(0, c.Instances).map((i) => (
                <option value={i} key={i}>
                  app-0{i + 1}
                </option>
              ))}
            </select>
          </label>
        </>
      ) : (
        <>
          <h4>
            <Network />
            Architecture
          </h4>
          <label>
            Reservation strategy
            <select
              value={c.Method}
              onChange={(e) => set({ ...c, Method: e.target.value })}
            >
              {options(methods)}
            </select>
          </label>
          <label>
            Load balancer
            <select
              value={c.Policy}
              onChange={(e) => set({ ...c, Policy: e.target.value })}
            >
              {options(policies)}
            </select>
          </label>
          <label>
            Traffic pattern
            <select
              value={c.Pattern}
              onChange={(e) => set({ ...c, Pattern: e.target.value })}
            >
              {["constant", "ramp", "spike", "burst", "steps", "sine"].map(
                (s) => (
                  <option key={s}>{s}</option>
                ),
              )}
            </select>
          </label>
          <label className="cache-switch">
            Use Redis for reads
            <span>
              <input
                type="checkbox"
                checked={c.Cache}
                onChange={(e) => set({ ...c, Cache: e.target.checked })}
              />
              {c.Cache ? "Enabled" : "Disabled"}
            </span>
          </label>
        </>
      )}
      {Object.entries(part).map(([key, label]) => (
        <Fragment key={key}>
          {!chaos && key === "Stock" && (
            <h4>
              <Activity />
              Workload
            </h4>
          )}
          {!chaos && key === "Timeout" && (
            <h4>
              <SlidersHorizontal />
              Run settings
            </h4>
          )}
          <label className={key === "Instances" ? "instances" : undefined}>
            {label}
            {key === "Users" ? " · max " + limit : ""}
            <input
              type="number"
              value={Number(c[key as keyof Config])}
              onChange={(e) =>
                set({
                  ...c,
                  [key]: +e.target.value,
                  ...(key === "Instances"
                    ? {
                        Target: Math.max(
                          0,
                          Math.min(c.Target, +e.target.value - 1),
                        ),
                      }
                    : {}),
                })
              }
            />
          </label>
          {key === "Instances" &&
            c.Policy === "weighted" &&
            c.Weights.map((w, i) => (
              <label key={i} className="weight">
                App {i + 1} weight
                <input
                  type="number"
                  value={w}
                  onChange={(e) =>
                    set({
                      ...c,
                      Weights: c.Weights.map((v, j) =>
                        j === i ? +e.target.value : v,
                      ),
                    })
                  }
                />
              </label>
            ))}
        </Fragment>
      ))}
    </div>
  );
}
function useStream() {
  const [f, set] = useState<Frame>(),
    [online, connect] = useState(false),
    [samples, save] = useState<Frame[]>([]);
  useEffect(() => {
    let closed = false,
      retry = 0,
      ws: WebSocket,
      timer: number;
    let observedID = "";
    const update = (next: Frame) => {
      const sample = { ...next, Events: (next.Events ?? []).slice(-12) };
      // Rehydrate sparklines when opening a completed or in-progress experiment.
      if (next.ID && next.ID !== observedID && next.Seq > 1) {
        api<Frame[]>("experiments/" + next.ID + "/replay")
          .then((history) => {
            if (closed || observedID !== next.ID) return;
            save((recent) =>
              Array.from(
                new Map(
                  [...history, ...recent.filter((r) => r.ID === next.ID)].map(
                    (r) => [r.Seq, r],
                  ),
                ).values(),
              )
                .sort((a, b) => a.Seq - b.Seq)
                .slice(-600),
            );
          })
          .catch((error) => console.warn("Trend history unavailable", error));
      }
      observedID = next.ID;
      set(next);
      if (next.ID)
        save((prev) =>
          prev.at(-1)?.ID !== next.ID
            ? [sample]
            : prev.at(-1)?.Seq === next.Seq
              ? prev
              : [...prev.slice(-599), sample],
        );
    };
    const open = () => {
      ws = new WebSocket(
        (location.protocol === "https:" ? "wss://" : "ws://") +
          location.host +
          "/ws/v1/metrics",
      );
      ws.onopen = () => {
        connect(true);
        retry = 0;
      };
      ws.onmessage = (e) => update(JSON.parse(e.data));
      ws.onclose = () => {
        if (!closed) {
          connect(false);
          timer = window.setTimeout(open, Math.min(10000, 500 * 2 ** retry++));
        }
      };
    };
    open();
    const poll = setInterval(() => {
      if (ws.readyState !== 1)
        api<Frame>("metrics")
          .then(update)
          .catch(() => connect(false));
    }, 1500);
    return () => {
      closed = true;
      clearTimeout(timer);
      clearInterval(poll);
      ws.close();
    };
  }, []);
  return { f, online, samples };
}
function Laboratory() {
  const { f: live, online, samples } = useStream();
  const health = useQuery({
    queryKey: ["health"],
    queryFn: () => api<Health>("health"),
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
  const [frames, replay] = useState<Frame[]>([]),
    [pos, jump] = useState(0),
    [playing, play] = useState(false),
    [speed, adjust] = useState(1),
    [offset, change] = useState(0);
  const f = frames[pos] ?? live;
  const c = config ?? health.data?.Defaults;
  const history = useQuery({
    queryKey: ["history", offset],
    queryFn: () => api<HistoryRow[]>("experiments?offset=" + offset),
    enabled: [6, 8, 9].includes(page),
    refetchInterval: 2000,
  });
  useEffect(() => {
    if (!playing || !frames[pos]) return;
    const t = setTimeout(
      () => {
        if (pos >= frames.length - 1) play(false);
        else jump(pos + 1);
      },
      Math.max(
        50,
        (1000 * ((frames[pos + 1]?.Elapsed ?? 0) - frames[pos].Elapsed)) /
          speed,
      ),
    );
    return () => clearTimeout(t);
  }, [playing, pos, frames, speed]);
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
    replay([]);
    play(false);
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
    perform(async () => {
      const data = await api<Frame[]>("experiments/" + id + "/replay");
      if (!data.length) throw Error("No retained frames");
      navigate(0);
      replay(data);
      jump(0);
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
  const form = <Form c={c} set={configure} limit={health.data?.Limit ?? 0} />;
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
                  <Form c={c} limit={256} set={configure} chaos />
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
                <>
                  <p>
                    Open a run for measurements and exports. Replay uses the
                    most recent 600 snapshots with up to 12 recent events per
                    intermediate frame.
                  </p>
                  {!entries.length && <p>No saved runs on this page.</p>}
                  {entries.map((r) => (
                    <details key={r.ID}>
                      <summary>
                        {new Date(r.Created).toLocaleString()} · {r.Config.Name}{" "}
                        · {r.Config.Method} · {r.State}
                      </summary>
                      {r.Result && (
                        <>
                          <div className="row">
                            <button onClick={() => openReplay(r.ID)}>
                              Replay
                            </button>
                            <button
                              disabled={!ready}
                              onClick={() =>
                                perform(async () => {
                                  const { ID } = await api<{ ID: string }>(
                                    "experiments/" + r.ID + "/reset",
                                    {},
                                  );
                                  await api("experiments/" + ID + "/start", {});
                                  navigate(0);
                                })
                              }
                            >
                              Reset and run again
                            </button>
                          </div>
                          <Report rows={[r.Result]} />
                        </>
                      )}
                    </details>
                  ))}
                  <div className="row">
                    <button
                      disabled={!offset}
                      onClick={() => change(offset - 50)}
                    >
                      Previous
                    </button>
                    <button
                      disabled={entries.length < 50}
                      onClick={() => change(offset + 50)}
                    >
                      Next
                    </button>
                  </div>
                </>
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
