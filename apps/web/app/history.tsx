"use client";
import { useEffect, useRef, useState } from "react";
import { api, type Frame, type HistoryRow } from "./model";
import { Report } from "./report";

export function useReplay() {
  const [frames, replay] = useState<Frame[]>([]),
    [pos, jump] = useState(0),
    [playing, play] = useState(false),
    [speed, adjust] = useState(1);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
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

  function closeReplay() {
    request.current?.abort();
    replay([]);
    jump(0);
    play(false);
  }
  async function loadReplay(id: string, onOpen: () => void) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const data = await api<Frame[]>(
        "experiments/" + id + "/replay",
        undefined,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (!data.length) throw Error("No retained frames");
      request.current = null;
      onOpen();
      replay(data);
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    }
  }
  return {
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
  };
}
export function HistoryPanel({
  entries,
  ready,
  pending,
  openReplay,
  reset,
  offset,
  change,
}: {
  entries: HistoryRow[];
  ready: boolean;
  pending: boolean;
  openReplay: (id: string) => void;
  reset: (id: string) => void;
  offset: number;
  change: (offset: number) => void;
}) {
  return (
    <>
      <p>
        Open a run for measurements and exports. Replay uses the most recent 600
        snapshots with up to 12 recent events per intermediate frame.
      </p>
      {!entries.length && <p>No saved runs on this page.</p>}
      {entries.map((r) => (
        <details key={r.ID}>
          <summary>
            {new Date(r.Created).toLocaleString()} · {r.Config.Name} ·{" "}
            {r.Config.Method} · {r.State}
          </summary>
          {r.Result && (
            <>
              <div className="row">
                <button disabled={pending} onClick={() => openReplay(r.ID)}>
                  Replay
                </button>
                <button disabled={!ready} onClick={() => reset(r.ID)}>
                  Reset and run again
                </button>
              </div>
              <Report rows={[r.Result]} />
            </>
          )}
        </details>
      ))}
      <div className="row">
        <button disabled={!offset} onClick={() => change(offset - 50)}>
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
  );
}
