"use client";
import { useEffect, useState } from "react";
import { api, type Frame } from "./model";

const retainedFrames = 600;
const sample = (f: Frame) => ({ ...f, Events: (f.Events ?? []).slice(-12) });
export function appendSample(previous: Frame[], next: Frame) {
  if (!next.ID) return [];
  const last = previous.at(-1);
  if (!last || last.ID !== next.ID) return [sample(next)];
  if (next.Seq < last.Seq) return previous;
  // Several live updates can share one persisted sequence number.
  const prefix =
    last.Seq === next.Seq
      ? previous.slice(0, -1)
      : previous.slice(1 - retainedFrames);
  return [...prefix, sample(next)];
}
export function mergeHistory(history: Frame[], recent: Frame[]) {
  const id = recent.at(-1)?.ID;
  const ordered = new Map<number, Frame>();
  for (const f of history) if (f.ID === id) ordered.set(f.Seq, sample(f));
  for (const f of recent) if (f.ID === id) ordered.set(f.Seq, f);
  return Array.from(ordered.values())
    .sort((a, b) => a.Seq - b.Seq)
    .slice(-retainedFrames);
}
export function shouldAcceptFrame(last: Frame | undefined, next: Frame) {
  if (!last || !next.ID || last.ID !== next.ID) return true;
  if (last.Seq !== next.Seq) return next.Seq > last.Seq;
  // A terminal report is immutable until a later SQL audit advances Seq.
  return (
    last.State !== next.State ||
    !["finished", "failed", "partial", "interrupted", "stopped"].includes(
      next.State,
    )
  );
}
export function useExperimentStream() {
  const [f, set] = useState<Frame>(),
    [online, connect] = useState(false),
    [samples, save] = useState<Frame[]>([]);
  useEffect(() => {
    let closed = false,
      retry = 0,
      ws: WebSocket,
      timer: number,
      observed: Frame | undefined;
    let history: AbortController | undefined, poll: AbortController | undefined;
    function update(next: Frame) {
      if (closed || !shouldAcceptFrame(observed, next)) return;
      const changed = observed?.ID !== next.ID;
      observed = next;
      set(next);
      save((prev) => appendSample(prev, next));
      if (!changed) return;
      history?.abort();
      if (!next.ID || next.Seq <= 1) return;
      const controller = new AbortController();
      history = controller;
      api<Frame[]>(
        "experiments/" + next.ID + "/replay",
        undefined,
        controller.signal,
      )
        .then((frames) => {
          if (!controller.signal.aborted && observed?.ID === next.ID)
            save((prev) => mergeHistory(frames, prev));
        })
        .catch((error) => {
          if (!controller.signal.aborted)
            console.warn("Trend history unavailable", error);
        });
    }
    function open() {
      if (closed) return;
      ws = new WebSocket(
        (location.protocol === "https:" ? "wss://" : "ws://") +
          location.host +
          "/ws/v1/metrics",
      );
      ws.onopen = () => {
        if (closed) return;
        poll?.abort();
        connect(true);
        retry = 0;
      };
      ws.onmessage = (e) => {
        try {
          update(JSON.parse(e.data));
        } catch {
          ws.close();
        }
      };
      ws.onclose = () => {
        if (closed) return;
        connect(false);
        timer = window.setTimeout(open, Math.min(10000, 500 * 2 ** retry++));
      };
    }
    open();
    const interval = window.setInterval(async () => {
      if (ws.readyState === WebSocket.OPEN || poll) return;
      const controller = new AbortController();
      poll = controller;
      try {
        const next = await api<Frame>("metrics", undefined, controller.signal);
        if (!controller.signal.aborted) update(next);
      } catch {
        if (!closed && !controller.signal.aborted) connect(false);
      } finally {
        poll = undefined;
      }
    }, 1500);
    return () => {
      closed = true;
      clearTimeout(timer);
      clearInterval(interval);
      history?.abort();
      poll?.abort();
      ws.close();
    };
  }, []);
  return { f, online, samples };
}
