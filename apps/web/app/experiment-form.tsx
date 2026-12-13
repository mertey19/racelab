"use client";
import { Fragment } from "react";
import { Activity, Network, SlidersHorizontal } from "lucide-react";
import { type Config, faults, methods, policies } from "./model";

const options = (list: Record<string, string>) =>
  Object.entries(list).map(([value, label]) => (
    <option key={value} value={value}>
      {label}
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
type SetConfig = (config: Config) => void;
export function ExperimentForm({
  config,
  onChange,
  limit,
  chaos = false,
}: {
  config: Config;
  onChange: SetConfig;
  limit: number;
  chaos?: boolean;
}) {
  const fields = chaos ? chaosFields : parameters;
  return (
    <div className={chaos ? "form" : "form configuration"}>
      {chaos ? (
        <>
          <label>
            Application-level fault
            <select
              value={config.Fault}
              onChange={(event) =>
                onChange({ ...config, Fault: event.target.value })
              }
            >
              <option value="">None</option>
              {options(faults)}
            </select>
          </label>
          <label>
            Target
            <select
              value={config.Target}
              onChange={(event) =>
                onChange({ ...config, Target: +event.target.value })
              }
            >
              {[0, 1, 2].slice(0, config.Instances).map((i) => (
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
              value={config.Method}
              onChange={(event) =>
                onChange({ ...config, Method: event.target.value })
              }
            >
              {options(methods)}
            </select>
          </label>
          <label>
            Load balancer
            <select
              value={config.Policy}
              onChange={(event) =>
                onChange({ ...config, Policy: event.target.value })
              }
            >
              {options(policies)}
            </select>
          </label>
          <label>
            Traffic pattern
            <select
              value={config.Pattern}
              onChange={(event) =>
                onChange({ ...config, Pattern: event.target.value })
              }
            >
              {["constant", "ramp", "spike", "burst", "steps", "sine"].map(
                (pattern) => (
                  <option key={pattern}>{pattern}</option>
                ),
              )}
            </select>
          </label>
          <label className="cache-switch">
            Use Redis for reads
            <span>
              <input
                type="checkbox"
                checked={config.Cache}
                onChange={(event) =>
                  onChange({ ...config, Cache: event.target.checked })
                }
              />
              {config.Cache ? "Enabled" : "Disabled"}
            </span>
          </label>
        </>
      )}
      {Object.entries(fields).map(([key, label]) => (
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
              value={Number(config[key as keyof Config])}
              onChange={(event) =>
                onChange({
                  ...config,
                  [key]: +event.target.value,
                  ...(key === "Instances"
                    ? {
                        Target: Math.max(
                          0,
                          Math.min(config.Target, +event.target.value - 1),
                        ),
                      }
                    : {}),
                })
              }
            />
          </label>
          {key === "Instances" &&
            config.Policy === "weighted" &&
            config.Weights.map((weight, instanceIndex) => (
              <label key={instanceIndex} className="weight">
                App {instanceIndex + 1} weight
                <input
                  type="number"
                  value={weight}
                  onChange={(event) =>
                    onChange({
                      ...config,
                      Weights: config.Weights.map((currentWeight, index) =>
                        index === instanceIndex
                          ? +event.target.value
                          : currentWeight,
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
