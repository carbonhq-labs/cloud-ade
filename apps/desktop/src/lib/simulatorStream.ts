import { Channel } from "@tauri-apps/api/core";

import type { SimulatorInput } from "@/lib/simulatorInput";
import { invoke, LOCAL, serverOfSession, webServer } from "@/lib/transport";

export type ScreenSize = { width: number; height: number };
type Picture = VideoFrame | ImageBitmap;
type Notice = Partial<ScreenSize> & { err?: string; closed?: boolean };

export type SimulatorStream = { send: (input: SimulatorInput) => void; close: () => void };

type Viewer = {
  size: (size: ScreenSize) => void;
  /// The viewer owns the picture and closes it.
  picture: (picture: Picture) => void;
  /// Over, with the reason where it was refused rather than dropped.
  end: (why: string | null) => void;
};

/// Rust drops a page's viewers once the webview has loaded another, since a
/// reload never closes its own.
const PAGE = crypto.randomUUID();

/// Frames waiting past this mean the decoder is behind: skip to a whole
/// picture rather than show the past.
const BEHIND = 8;

/// A webview with no H.264 decoder, or one that just failed, takes JPEG.
let jpeg = typeof VideoDecoder === "undefined";

/// The one connection a simulator's screen has: its video in, touches out. The
/// app goes through Rust, which holds the server's address and token; a plain
/// browser holds both already and connects itself.
export function watchSimulator(sessionId: string, viewer: Viewer): SimulatorStream {
  let over = false;
  let cut = () => {};
  let write = (_input: string) => {};
  const finish = (why: string | null) => {
    if (over) return;
    over = true;
    decoder.close();
    cut();
    viewer.end(why);
  };
  const send = (input: SimulatorInput) => { if (!over) write(JSON.stringify(input)); };
  const decoder = createDecoder({
    picture: (picture) => over ? picture.close() : viewer.picture(picture),
    keyframe: () => send({ op: "keyframe" }),
    fail: () => {
      jpeg = true;
      finish(null);
    },
  });
  const notice = (message: Notice) => {
    if (over) return;
    if (message.err) finish(message.err);
    else if (message.closed) finish(null);
    else if (message.width && message.height) viewer.size({ width: message.width, height: message.height });
  };
  const frame = (bytes: ArrayBuffer) => { if (!over) decoder.push(new Uint8Array(bytes)); };
  const video = jpeg ? "jpeg" : "h264";

  const web = webServer();
  if (web) {
    const socket = new WebSocket(`${web.url.replace(/\/+$/, "")}/simulator`);
    socket.binaryType = "arraybuffer";
    socket.onopen = () => socket.send(JSON.stringify({ token: web.token, session: sessionId, video, far: false }));
    socket.onmessage = ({ data }) => typeof data === "string" ? notice(JSON.parse(data)) : frame(data);
    socket.onclose = () => finish(null);
    write = (input) => { if (socket.readyState === WebSocket.OPEN) socket.send(input); };
    cut = () => socket.close();
  } else {
    const id = crypto.randomUUID();
    const frames = new Channel<ArrayBuffer | Notice>((message) =>
      message instanceof ArrayBuffer ? frame(message) : notice(message));
    write = (input) => void invoke("simulator_input", { id, input }, LOCAL).catch(() => {});
    cut = () => void invoke("simulator_unwatch", { id }, LOCAL).catch(() => {});
    invoke("simulator_watch", { id, page: PAGE, server: serverOfSession(sessionId), sessionId, video, frames }, LOCAL)
      .catch((why) => finish(String(why)));
  }

  return {
    send,
    close: () => {
      if (over) return;
      over = true;
      decoder.close();
      cut();
    },
  };
}

/// Turns the server's frames into pictures. Each is a tag and its bytes: 1 the
/// H.264 description, 2 a whole picture, 3 a change to the last, 4 a JPEG.
function createDecoder({ picture, keyframe, fail }: {
  picture: (picture: Picture) => void;
  keyframe: () => void;
  fail: () => void;
}) {
  let video: VideoDecoder | null = null;
  let described = "";
  let whole = false;
  let at = 0;
  let asked = 0, shown = 0;

  const describe = (description: Uint8Array) => {
    // The profile and level, as a codec string spells them.
    const codec = "avc1." + [...description.subarray(1, 4)].map((b) => b.toString(16).padStart(2, "0")).join("");
    const next = description.toString();
    if (next === described && video?.state === "configured") return;
    if (video && video.state !== "closed") video.close();
    video = new VideoDecoder({ output: picture, error: fail });
    video.configure({ codec, description, optimizeForLatency: true });
    described = next;
    whole = false;
  };

  return {
    push(message: Uint8Array) {
      const bytes = message.subarray(1);
      if (message[0] === 4) {
        const turn = ++asked;
        void createImageBitmap(new Blob([bytes as BlobPart], { type: "image/jpeg" })).then((image) => {
          // Two decode at once, and the older may finish last.
          if (turn < shown) return image.close();
          shown = turn;
          picture(image);
        }, () => {});
        return;
      }
      try {
        if (message[0] === 1) return describe(bytes);
        if (!video || video.state !== "configured") return;
        const key = message[0] === 2;
        if (key) whole = true;
        else if (!whole) return;
        else if (video.decodeQueueSize > BEHIND) {
          whole = false;
          keyframe();
          return;
        }
        video.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp: (at += 16_667), data: bytes }));
      } catch {
        fail();
      }
    },
    close() {
      if (video && video.state !== "closed") video.close();
      video = null;
    },
  };
}
