import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  appendStreamingText, peekStreamingBlock, retireStreamingBlock, startStreamingBlock,
  streamingFramePending, streamingTextSnapshot, watchStreamingText,
} from "@/hooks/useStreamingBlock";

// Node has no frames: queue them by hand and run them on `flush`.
let frames: FrameRequestCallback[] = [];
const flush = () => {
  const due = frames;
  frames = [];
  due.forEach((run) => run(0));
};

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => frames.push(run));
  vi.stubGlobal("cancelAnimationFrame", () => {});
});
afterEach(() => {
  flush();
  retireStreamingBlock("bg");
  retireStreamingBlock("fg");
  flush();
  vi.unstubAllGlobals();
});

const open = (sessionId: string) =>
  startStreamingBlock(sessionId, { index: 0, type: "text", text: "", name: null, callId: null, ts: "t" });

describe("streaming growth", () => {
  // The invariant behind the idle-render fix: an agent streaming in the
  // background schedules no frame once its first text is out.
  it("schedules no frame for text no row draws", () => {
    open("bg");
    appendStreamingText("bg", 0, "Hel");
    expect(streamingFramePending()).toBe(true); // the first text changes the kind
    flush();
    for (let i = 0; i < 50; i++) appendStreamingText("bg", 0, "lo");
    expect(streamingFramePending()).toBe(false);
    expect(peekStreamingBlock("bg")?.text).toHaveLength(3 + 100);
  });

  it("schedules one frame per burst for a watched session", () => {
    const listener = vi.fn();
    const stop = watchStreamingText("fg", listener);
    open("fg");
    listener.mockClear();
    appendStreamingText("fg", 0, "a");
    flush();
    for (let i = 0; i < 10; i++) appendStreamingText("fg", 0, "b");
    expect(streamingFramePending()).toBe(true);
    expect(frames).toHaveLength(1);
    flush();
    expect(listener).toHaveBeenCalledTimes(2);
    expect(streamingTextSnapshot("fg")?.text).toBe("a" + "b".repeat(10));
    stop();
  });

  // A row mounting over a session that streamed unwatched reads the latest
  // text, before and after it subscribes, so it never draws a stale tail.
  it("catches a session up when a row starts watching it", () => {
    open("bg");
    appendStreamingText("bg", 0, "one ");
    flush();
    appendStreamingText("bg", 0, "two");
    expect(streamingTextSnapshot("bg")?.text).toBe("one two");
    const stop = watchStreamingText("bg", () => {});
    expect(streamingTextSnapshot("bg")?.text).toBe("one two");
    appendStreamingText("bg", 0, " three");
    expect(streamingFramePending()).toBe(true);
    stop();
    flush();
    appendStreamingText("bg", 0, " four");
    expect(streamingFramePending()).toBe(false);
  });
});
