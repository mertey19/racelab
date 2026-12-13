"use client";
import { useEffect, useState } from "react";
import { api, type Frame } from "./model";

const retainedFrames = 600;
const sample = (frame: Frame) => ({
  ...frame,
  Events: (frame.Events ?? []).slice(-12),
});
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
  const runId = recent.at(-1)?.ID;
  const framesBySequence = new Map<number, Frame>();
  for (const frame of history)
    if (frame.ID === runId) framesBySequence.set(frame.Seq, sample(frame));
  for (const frame of recent)
    if (frame.ID === runId) framesBySequence.set(frame.Seq, frame);
  return Array.from(framesBySequence.values())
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
  const [liveFrame, setLiveFrame] = useState<Frame>(),
    [online, setOnline] = useState(false),
    [samples, setSamples] = useState<Frame[]>([]);
  useEffect(() => {
    let closed = false,
      retryCount = 0,
      socket: WebSocket,
      reconnectTimer: number,
      lastFrame: Frame | undefined;
    let historyRequest: AbortController | undefined,
      pollRequest: AbortController | undefined;
    function acceptFrame(next: Frame) {
      if (closed || !shouldAcceptFrame(lastFrame, next)) return;
      const runChanged = lastFrame?.ID !== next.ID;
      lastFrame = next;
      setLiveFrame(next);
      setSamples((prev) => appendSample(prev, next));
      if (!runChanged) return;
      historyRequest?.abort();
      if (!next.ID || next.Seq <= 1) return;
      const controller = new AbortController();
      historyRequest = controller;
      api<Frame[]>(
        "experiments/" + next.ID + "/replay",
        undefined,
        controller.signal,
      )
        .then((frames) => {
          if (!controller.signal.aborted && lastFrame?.ID === next.ID)
            setSamples((prev) => mergeHistory(frames, prev));
        })
        .catch((error) => {
          if (!controller.signal.aborted)
            console.warn("Trend history unavailable", error);
        });
    }
    function openSocket() {
      if (closed) return;
      socket = new WebSocket(
        (location.protocol === "https:" ? "wss://" : "ws://") +
          location.host +
          "/ws/v1/metrics",
      );
      socket.onopen = () => {
        if (closed) return;
        pollRequest?.abort();
        setOnline(true);
        retryCount = 0;
      };
      socket.onmessage = (event) => {
        try {
          acceptFrame(JSON.parse(event.data));
        } catch {
          socket.close();
        }
      };
      socket.onclose = () => {
        if (closed) return;
        setOnline(false);
        reconnectTimer = window.setTimeout(
          openSocket,
          Math.min(10000, 500 * 2 ** retryCount++),
        );
      };
    }
    openSocket();
    const pollTimer = window.setInterval(async () => {
      if (socket.readyState === WebSocket.OPEN || pollRequest) return;
      const controller = new AbortController();
      pollRequest = controller;
      try {
        const next = await api<Frame>("metrics", undefined, controller.signal);
        if (!controller.signal.aborted) acceptFrame(next);
      } catch {
        if (!closed && !controller.signal.aborted) setOnline(false);
      } finally {
        pollRequest = undefined;
      }
    }, 1500);
    return () => {
      closed = true;
      clearTimeout(reconnectTimer);
      clearInterval(pollTimer);
      historyRequest?.abort();
      pollRequest?.abort();
      socket.close();
    };
  }, []);
  return { liveFrame, online, samples };
}
