"use client";
import { useEffect, useRef, useState } from "react";
import { api, type Frame, type HistoryRow } from "./model";
import { Report } from "./report";

export function useReplay() {
  const [replayFrames, setReplayFrames] = useState<Frame[]>([]),
    [frameIndex, setFrameIndex] = useState(0),
    [playing, setPlaying] = useState(false),
    [speed, setSpeed] = useState(1);
  const replayRequest = useRef<AbortController | null>(null);
  useEffect(() => () => replayRequest.current?.abort(), []);
  useEffect(() => {
    if (!playing || !replayFrames[frameIndex]) return;
    const playbackTimer = setTimeout(
      () => {
        if (frameIndex >= replayFrames.length - 1) setPlaying(false);
        else setFrameIndex(frameIndex + 1);
      },
      Math.max(
        50,
        (1000 *
          ((replayFrames[frameIndex + 1]?.Elapsed ?? 0) -
            replayFrames[frameIndex].Elapsed)) /
          speed,
      ),
    );
    return () => clearTimeout(playbackTimer);
  }, [playing, frameIndex, replayFrames, speed]);

  function closeReplay() {
    replayRequest.current?.abort();
    setReplayFrames([]);
    setFrameIndex(0);
    setPlaying(false);
  }
  async function loadReplay(id: string, onOpen: () => void) {
    replayRequest.current?.abort();
    const controller = new AbortController();
    replayRequest.current = controller;
    try {
      const loadedFrames = await api<Frame[]>(
        "experiments/" + id + "/replay",
        undefined,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (!loadedFrames.length) throw Error("No retained frames");
      replayRequest.current = null;
      onOpen();
      setReplayFrames(loadedFrames);
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    }
  }
  return {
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
  };
}
export function HistoryPanel({
  entries,
  ready,
  pending,
  openReplay,
  reset,
  offset,
  onOffsetChange,
}: {
  entries: HistoryRow[];
  ready: boolean;
  pending: boolean;
  openReplay: (id: string) => void;
  reset: (id: string) => void;
  offset: number;
  onOffsetChange: (offset: number) => void;
}) {
  return (
    <>
      <p>
        Open a run to replay its last 600 snapshots or download the results.
        Each intermediate snapshot keeps up to 12 events.
      </p>
      {!entries.length && <p>No saved runs on this page.</p>}
      {entries.map((entry) => (
        <details key={entry.ID}>
          <summary>
            {new Date(entry.Created).toLocaleString()} · {entry.Config.Name} ·{" "}
            {entry.Config.Method} · {entry.State}
          </summary>
          {entry.Result && (
            <>
              <div className="row">
                <button disabled={pending} onClick={() => openReplay(entry.ID)}>
                  Replay
                </button>
                <button disabled={!ready} onClick={() => reset(entry.ID)}>
                  Reset and run again
                </button>
              </div>
              <Report rows={[entry.Result]} />
            </>
          )}
        </details>
      ))}
      <div className="row">
        <button disabled={!offset} onClick={() => onOffsetChange(offset - 50)}>
          Previous
        </button>
        <button
          disabled={entries.length < 50}
          onClick={() => onOffsetChange(offset + 50)}
        >
          Next
        </button>
      </div>
    </>
  );
}
