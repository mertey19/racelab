import { Pause, Play, SkipBack, SkipForward, Unplug } from "lucide-react";
import { time, duration, type Data, type Transport } from "./series";
import { useView } from "../model";
export function Mini({
  values,
  marker = -1,
  color = "var(--bar)",
}: {
  values: number[];
  marker?: number;
  color?: string;
}) {
  const max = Math.max(1, ...values),
    w = 262 / Math.max(values.length, 1);
  return (
    <svg
      className="mini"
      viewBox="0 0 262 46"
      preserveAspectRatio="none"
      aria-hidden
    >
      {values.map((value, index) => {
        const height = Math.max(1, (value / max) * 43);
        return (
          <rect
            key={index}
            x={w * index}
            y={46 - height}
            width={Math.min(10, w * 0.7)}
            height={height}
            fill={marker === index ? "var(--hot)" : color}
            rx=".6"
          />
        );
      })}
    </svg>
  );
}
type Props = Data &
  Transport & { goNode: (name: string) => void; compact: boolean };
export function Timeline({
  frames,
  values,
  cursor,
  issues,
  seek,
  playing,
  speed,
  setSpeed,
  exit,
  historical,
  goNode,
  compact,
}: Props) {
  const frame = frames[cursor],
    latestFrame = frames.at(-1)!,
    w = compact ? 280 : 900;
  const issue =
    issues.find(
      (interval) => cursor >= interval.start && cursor <= interval.end,
    ) ?? issues.at(-1);
  const name = useView((s) => s.selected);
  const dx = w / frames.length,
    pin = dx * (cursor + 0.5),
    tx = Math.max(32, Math.min(w - 32, pin));
  const max = Math.max(1, ...values.flat());
  const endTime = Math.max(0.01, latestFrame.Elapsed),
    startTime = frames[0].Seq > 1 ? frames[0].Elapsed : 0;
  const tickStep =
    [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200].find(
      (n) => n >= (endTime - startTime) / (compact ? 4 : 7),
    ) ?? 600;
  const ticks = Array.from(
    { length: Math.min(10, 1 + Math.floor((endTime - startTime) / tickStep)) },
    (_, i) => startTime + i * tickStep,
  );
  const enabled = frames.length > 1;
  return (
    <div className={"timeline " + (historical ? "replaying" : "")}>
      <div className="transport">
        <button
          disabled={!enabled}
          title={playing ? "Pause replay" : "Play replay"}
          className="player"
          onClick={() =>
            seek(cursor === frames.length - 1 ? 0 : cursor, !playing)
          }
        >
          {playing ? <Pause /> : <Play />}
        </button>
        <button
          title="Previous"
          disabled={cursor <= 0}
          onClick={() => seek(cursor - 1)}
        >
          <SkipBack />
        </button>
        <button
          title="Next"
          disabled={cursor + 1 >= frames.length}
          onClick={() => seek(cursor + 1)}
        >
          <SkipForward />
        </button>
        <div className="elapsed">
          <b>{time(frame.Elapsed)} s</b> / {time(latestFrame.Elapsed)} s
        </div>
        <i />
        <div className="legend2">Requests per second</div>
        {historical && (
          <>
            <select
              value={speed}
              aria-label="Playback speed"
              onChange={(event) => setSpeed(Number(event.target.value))}
            >
              {[0.25, 0.5, 1, 2, 4].map((playbackRate) => (
                <option key={playbackRate} value={playbackRate}>
                  {playbackRate}×
                </option>
              ))}
            </select>
            <button onClick={exit} title="Exit replay">
              Exit replay
            </button>
          </>
        )}
        {issue && (
          <button
            className="outage"
            onClick={() => {
              goNode(issue.node);
              seek(Math.min(issue.end, issue.start + 1));
            }}
          >
            <Unplug />
            {issue.node} {issue.reason} · {duration(frames, issue)}
          </button>
        )}
      </div>
      <div className="strip">
        <div className="trackkeys">
          {frame.Nodes.map((node, i) => (
            <button
              aria-pressed={name === node.Name}
              key={node.Name}
              onClick={() => goNode(node.Name)}
            >
              <em className={node.Healthy ? "" : "bad"} />
              {node.Name}
              <b>{Math.round(values[cursor][i])}</b>
            </button>
          ))}
        </div>
        <div className="ruler">
          <svg
            className="lanes"
            viewBox={"0 0 " + w + " 138"}
            preserveAspectRatio="none"
            aria-hidden
          >
            <defs>
              <pattern
                id="track-hatch"
                width="6"
                height="6"
                patternUnits="userSpaceOnUse"
              >
                <path
                  d="M1 7 7 1M-1 3 3 -1"
                  stroke="var(--hot)"
                  strokeOpacity=".45"
                  fill="none"
                />
              </pattern>
            </defs>
            {ticks.map((t) => {
              const x =
                ((t - startTime) / Math.max(0.01, endTime - startTime)) * w;
              return (
                <g key={t}>
                  <path d={"M" + x + " 19V137"} stroke="var(--border)" />
                  {Math.abs(tx - x) > (compact ? 52 : 40) && (
                    <text
                      className="tick"
                      x={x}
                      y={11}
                      textAnchor={
                        x === 0 ? "start" : x > w - 10 ? "end" : "middle"
                      }
                    >
                      {Number(t.toFixed(1))}s
                    </text>
                  )}
                </g>
              );
            })}
            {frame.Nodes.map((node, j) => {
              const y = 56 + 40 * j;
              return (
                <g key={node.Name}>
                  <path d={"M0 " + y + "h" + w} stroke="var(--border)" />
                  {issues
                    .filter(
                      (interval) =>
                        interval.node === node.Name &&
                        interval.reason === "offline",
                    )
                    .map((interval) => (
                      <rect
                        key={interval.start}
                        x={interval.start * dx}
                        y={y - 34}
                        height={34}
                        width={Math.max(
                          dx,
                          (interval.end - interval.start) * dx,
                        )}
                        fill="url(#track-hatch)"
                      />
                    ))}
                  {values.map((sample, index) => {
                    const H = ((sample[j] ?? 0) / max) * 33;
                    return H > 0 ? (
                      <rect
                        key={index}
                        x={dx * (index + 0.5) - Math.min(dx * 0.39, 9)}
                        y={y - H}
                        height={H}
                        width={Math.min(dx * 0.78, 18)}
                        fill={
                          index > cursor
                            ? "var(--future)"
                            : j === 1
                              ? "var(--ice)"
                              : "var(--track)"
                        }
                        rx={1}
                      />
                    ) : null;
                  })}
                </g>
              );
            })}
            <path
              d={"M" + pin + " 15V138"}
              stroke="var(--hot)"
              strokeWidth={1.6}
            />
            <rect
              x={tx - 32}
              y={-1}
              width={64}
              height={18}
              rx={3}
              fill="var(--hot)"
            />
            <text x={tx} y={12} textAnchor="middle" className="clock">
              {time(frame.Elapsed)} s
            </text>
          </svg>
          <input
            aria-label="Timeline"
            type="range"
            value={cursor}
            disabled={!enabled}
            min={0}
            max={frames.length - 1}
            step={1}
            onChange={(event) => seek(Number(event.target.value))}
          />
        </div>
      </div>
    </div>
  );
}
