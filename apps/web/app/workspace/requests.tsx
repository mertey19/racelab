import { useState, type ReactNode } from "react";
import { ArrowUpRight, Clock3, ListTree } from "lucide-react";
import { type Frame } from "../model";
import { fixed, time } from "./series";
import { Values } from "./summary";

export function Requests({
  frame,
  open,
  details,
  children,
}: {
  children: ReactNode;
  frame: Frame;
  open: (name: string) => void;
  details: () => void;
}) {
  const [selectedRequestId, setSelectedRequestId] = useState("");
  const events = frame.Events.filter((event) => event.Node && event.Code)
    .slice(-12)
    .reverse();
  const entry =
    events.find((event) => event.RequestID === selectedRequestId) ?? events[0];
  const durations = entry
    ? [entry.Duration, entry.App, entry.Cache, entry.DB]
    : [];
  return (
    <>
      <div className="stage">
        <div className="events">
          <div className="mainTitle">
            <h1>Request log</h1>
            <span>
              <Clock3 />
              At {time(frame.Elapsed)} s
            </span>
          </div>
          <p>
            {events.length
              ? "Last " +
                events.length +
                " sampled requests at the playback position."
              : "No HTTP samples at this point."}
          </p>
          <table>
            <thead>
              <tr>
                {["Time", "Instance", "Key", "HTTP", "Result", "Duration"].map(
                  (heading) => (
                    <th key={heading}>{heading}</th>
                  ),
                )}
              </tr>
            </thead>
            <tbody>
              {events.map((event, index) => (
                <tr
                  key={event.RequestID || index}
                  className={event === entry ? "chosen" : ""}
                  tabIndex={0}
                  onClick={() => setSelectedRequestId(event.RequestID)}
                  onKeyDown={(keyEvent) => {
                    if (keyEvent.key === "Enter")
                      setSelectedRequestId(event.RequestID);
                  }}
                >
                  <td>{event.At.slice(11, 23)}</td>
                  <td>{event.Node}</td>
                  <td>{event.Key}</td>
                  <td>
                    <span className={"s" + event.Code}>{event.Code}</span>
                  </td>
                  <td>{event.Message}</td>
                  <td>{fixed(event.Duration)} ms</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!events.length && (
            <div className="log-fallback">
              {frame.Events.slice(-10).map((event, i) => (
                <p key={i}>{event.Message}</p>
              ))}
              <button className="border" onClick={details}>
                View all events
              </button>
            </div>
          )}
        </div>
        {children}
      </div>
      {entry && (
        <aside className="right req">
          <h3>
            <ListTree />
            Request details
          </h3>
          <h2>{entry.Key}</h2>
          <p>
            {entry.Node} · HTTP {entry.Code}
          </p>
          <Values
            rows={["Total time", "Application", "Redis", "PostgreSQL"].map(
              (label, i) => [label, fixed(durations[i], 3) + " ms"],
            )}
          />
          <div className="trace">
            <svg viewBox="0 0 270 121">
              {["Total", "App", "Redis", "SQL"].map((label, i) => (
                <g key={label}>
                  <text x="1" y={17 + 31 * i} className="tick">
                    {label}
                  </text>
                  <rect
                    x="58"
                    y={7 + 31 * i}
                    width={205}
                    height="10"
                    fill="var(--border)"
                  />
                  <rect
                    x="58"
                    y={7 + 31 * i}
                    width={(205 * durations[i]) / Math.max(...durations, 0.001)}
                    height="10"
                    fill={
                      [
                        "var(--hot)",
                        "var(--ice)",
                        "var(--sage)",
                        "var(--sage)",
                      ][i]
                    }
                  />
                </g>
              ))}
            </svg>
          </div>
          <div className="identifiers">
            <span>Request ID</span>
            <code>{entry.RequestID}</code>
            <span>Trace ID</span>
            <code>{entry.TraceID || "Not sampled"}</code>
          </div>
          <button className="border" onClick={() => open(entry.Node)}>
            <ArrowUpRight />
            Show {entry.Node}
          </button>
          <button onClick={details}>All events</button>
        </aside>
      )}
    </>
  );
}
