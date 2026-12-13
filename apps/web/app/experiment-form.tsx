"use client";
import { Fragment } from "react";
import { Activity, Network, SlidersHorizontal } from "lucide-react";
import { type Config, faults, methods, policies } from "./model";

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
export function ExperimentForm({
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
