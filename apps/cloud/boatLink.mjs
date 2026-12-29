import { EventEmitter, once } from "node:events";
import { createServer, createConnection } from "node:net";
import { setTimeout as wait } from "node:timers/promises";
import { Refusal, requireThat } from "./plans.mjs";
import { secret } from "./store.mjs";

export const linkPort = 7413;
const loopback = "127.0.0.1";
const heartbeat = 20_000;
const unreachable = () => new Refusal(502, "The machine couldn’t open its connection to Carbon.");

/**
 * Runs on the machine. Its only listener reachable from outside is a WebSocket, which Boat puts on HTTPS:
 * SSH needs a route to the machine's own address, and that address is often IPv6 only.
 * `/to/<port>` joins a machine port. `/from` waits, and carries the next connection made to 7412.
 * Boat can also open the port without its token, so every request must carry the key in ~/.carbon-link.
 */
export const guestLink = String.raw`import asyncio, base64, hashlib, hmac, pathlib, re, struct, sys, time
HOST = "127.0.0.1"
GATEWAY, LINK = int(sys.argv[1]), int(sys.argv[2])
KEY = pathlib.Path.home() / ".carbon-link"
waiting, arrived, current = [], None, None

def frame(kind, data=b""):
    n = len(data)
    size = bytes([n]) if n < 126 else b"\x7e" + struct.pack(">H", n) if n < 65536 else b"\x7f" + struct.pack(">Q", n)
    return bytes([128 | kind]) + size + data

class Link:
    def __init__(self, reader, writer, key):
        self.reader, self.writer, self.key = reader, writer, key
        self.peer, self.seen = None, time.monotonic()

    async def beat(self):
        while time.monotonic() - self.seen < 60:
            self.writer.write(frame(1))
            await asyncio.sleep(${heartbeat / 1000})
        self.writer.close()

    async def receive(self):
        while True:
            first, second = await self.reader.readexactly(2)
            n = second & 127
            if n == 126: n = struct.unpack(">H", await self.reader.readexactly(2))[0]
            elif n == 127: n = struct.unpack(">Q", await self.reader.readexactly(8))[0]
            if not second & 128 or n > 1 << 20: return
            mask = await self.reader.readexactly(4)
            data = await self.reader.readexactly(n)
            self.seen = time.monotonic()
            kind = first & 15
            if kind == 8: return
            if kind not in (0, 2) or not n: continue
            if not self.peer: return
            pad = (mask * (n // 4 + 1))[:n]
            self.peer.write((int.from_bytes(data, "big") ^ int.from_bytes(pad, "big")).to_bytes(n, "big"))
            await self.peer.drain()

    async def send(self, source):
        while True:
            data = await source.read(65536)
            if not data: break
            self.writer.write(frame(2, data))
            await self.writer.drain()
        self.writer.write(frame(8, struct.pack(">H", 1000)))
        await self.writer.drain()

async def both(*work):
    tasks = [asyncio.ensure_future(w) for w in work]
    try: await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for task in tasks: task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

async def linked(reader, writer):
    global current
    link = None
    try:
        head = (await asyncio.wait_for(reader.readuntil(b"\r\n\r\n"), 10)).decode("latin1")
        fields = dict((k.strip().lower(), v.strip()) for k, _, v in (line.partition(":") for line in head.split("\r\n")[1:] if line))
        path = re.fullmatch(r"GET /(from|to/([0-9]{1,5}))(?:\?\S*)? HTTP/1\.1", head.split("\r\n")[0])
        key = KEY.read_text().strip()
        if not key or not hmac.compare_digest(fields.get("x-carbon-link", "").encode(), key.encode()):
            return writer.write(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
        if not path or "sec-websocket-key" not in fields:
            return writer.write(b"HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
        link = Link(reader, writer, key)
        source = None
        if path[2]:
            try: source, link.peer = await asyncio.wait_for(asyncio.open_connection(HOST, int(path[2])), 5)
            except (OSError, OverflowError, asyncio.TimeoutError):
                return writer.write(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
        accept = base64.b64encode(hashlib.sha1((fields["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest()).decode()
        writer.write(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + "\r\n\r\n").encode())
        if source: return await both(link.receive(), link.send(source), link.beat())
        if key != current:
            current = key
            for old in waiting: old.writer.close()
            waiting.clear()
        waiting.append(link)
        arrived.set()
        await both(link.receive(), link.beat())
    except (OSError, ValueError, asyncio.IncompleteReadError, asyncio.LimitOverrunError, asyncio.TimeoutError): pass
    finally:
        if link in waiting: waiting.remove(link)
        for w in (link and link.peer, writer):
            if w: w.close()

async def gateway(reader, writer):
    try:
        end = time.monotonic() + 10
        while not waiting:
            arrived.clear()
            await asyncio.wait_for(arrived.wait(), max(0.01, end - time.monotonic()))
        link = waiting.pop(0)
        if link.writer.is_closing(): return await gateway(reader, writer)
        link.peer = writer
        link.writer.write(frame(2))
        await link.send(reader)
        await asyncio.sleep(5)
        link.writer.close()
    except (OSError, asyncio.TimeoutError): writer.close()

async def main():
    global arrived
    arrived = asyncio.Event()
    try: servers = [await asyncio.start_server(gateway, HOST, GATEWAY), await asyncio.start_server(linked, HOST, LINK)]
    except OSError: return
    await asyncio.gather(*(s.serve_forever() for s in servers))

asyncio.run(main())`;

/** The machine's HTTPS address for one of its loopback ports, with the token Boat asks for. */
export async function hostedAddress(boat, vm, port) {
  const out = await boat("host", vm, String(port), "--private", "--localhost", "--json");
  const found = /https:\/\/[^\s"'\\]+/.exec(out ?? "")?.[0];
  requireThat(found, "The machine has no address yet.", 502);
  const url = new URL(found);
  const token = url.searchParams.get("_token");
  requireThat(url.hostname.endsWith(`-${port}.on.boat.dev`) && !url.port && !url.username && /^[\w.~-]{8,512}$/.test(token),
    "The machine has no private address.", 502);
  return { host: url.hostname, token };
}

/** One WebSocket carrying one TCP connection. `socket` is taken now, or once the machine asks. */
function carry(target, headers, path, connect) {
  const ws = new WebSocket(target + path, { headers });
  ws.binaryType = "arraybuffer";
  const state = new EventEmitter();
  let socket, seen = Date.now(), closed = false;
  const beat = setInterval(() => {
    if (Date.now() - seen > 60_000) return close();
    if (ws.readyState === WebSocket.OPEN) ws.send("");
  }, heartbeat).unref();
  function close() {
    if (closed) return;
    closed = true;
    clearInterval(beat);
    socket?.end();
    if (ws.readyState < WebSocket.CLOSING) ws.close();
    state.emit("close");
  }
  function attach() {
    socket = connect();
    socket.on("data", chunk => {
      if (ws.readyState !== WebSocket.OPEN) return;
      ws.send(chunk);
      if (ws.bufferedAmount < 4 * 1024 * 1024) return;
      socket.pause();
      const drain = setInterval(() => {
        if (!closed && ws.bufferedAmount > 1024 * 1024) return;
        clearInterval(drain);
        socket.resume();
      }, 20);
    });
    socket.on("end", close);
    socket.on("close", close);
    socket.on("error", close);
  }
  ws.onopen = () => {
    seen = Date.now();
    if (path !== "/from") attach();
    state.emit("open");
  };
  ws.onmessage = ({ data }) => {
    seen = Date.now();
    if (typeof data === "string") return;
    if (!socket) {
      attach();
      state.emit("taken");
    }
    if (!data.byteLength) return;
    socket.write(Buffer.from(data));
    // The local end stopped reading. Nothing here can slow the machine down, so give up instead of growing.
    if (socket.writableLength > 32 * 1024 * 1024) { socket.destroy(); close(); }
  };
  ws.onerror = ws.onclose = close;
  state.close = () => { socket?.destroy(); close(); };
  return state;
}

/** Shaped like the child process it replaced, so callers can tell a dead link by `exitCode`. */
function handle(stop) {
  const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null, killed: false });
  child.end = code => {
    if (child.exitCode !== null) return false;
    child.exitCode = code;
    stop();
    child.emit("exit", code);
    return true;
  };
  child.kill = () => child.killed = child.end(0);
  return child;
}

/** Connects worker and machine over HTTPS. Answers `(vm, remote, local, reverse)` like `ssh -L` and `-R`. */
export function boatLinks(boat, upload, { address = hostedAddress, port = linkPort, scheme = "wss", patience = 30_000 } = {}) {
  const links = new Map();
  async function open(vm) {
    const key = secret();
    await upload(vm, ".carbon-link", key);
    const [{ host, token }] = await Promise.all([
      address(boat, vm, port),
      boat("exec", vm, "--detach", "--", "python3", "-I", "-c", guestLink, "7412", String(port)),
    ]);
    return { target: `${scheme}://${host}`, headers: { Cookie: "_port_auth=" + token, "x-carbon-link": key } };
  }
  function link(vm, fresh) {
    if (fresh || !links.has(vm)) {
      const opening = open(vm);
      links.set(vm, opening);
      opening.catch(() => { if (links.get(vm) === opening) links.delete(vm); });
      if (links.size > 256) links.delete(links.keys().next().value);
    }
    return links.get(vm);
  }

  async function forward(vm, remote, local) {
    const { target, headers } = await link(vm);
    const sockets = new Set();
    const server = createServer({ pauseOnConnect: true }, socket => {
      socket.on("error", () => {});
      const line = carry(target, headers, "/to/" + remote, () => { socket.resume(); return socket; });
      sockets.add(line);
      line.once("close", () => { sockets.delete(line); socket.destroySoon(); });
      socket.once("close", line.close);
    });
    const child = handle(() => { server.close(); for (const line of sockets) line.close(); });
    server.on("error", () => child.end(1));
    server.listen(local, loopback);
    await once(server, "listening");
    return child;
  }

  async function reverse(vm, local) {
    // A resumed machine lost its relay, and only a new key retires what an earlier worker left waiting.
    const current = await link(vm, true);
    const lines = new Set();
    let idle = 0, failing = Date.now(), delay = 100;
    const ready = Promise.withResolvers();
    const child = handle(() => { for (const line of lines) line.close(); ready.reject(unreachable()); });
    ready.promise.catch(() => {});
    function add() {
      if (child.exitCode !== null) return;
      idle++;
      let counted = true, opened = false;
      const line = carry(current.target, current.headers, "/from", () => createConnection(local, loopback));
      lines.add(line);
      const spent = () => { if (counted) { counted = false; idle--; } };
      line.once("open", () => { opened = true; failing = null; delay = 100; ready.resolve(); });
      line.once("taken", () => { spent(); fill(); });
      line.once("close", () => {
        lines.delete(line);
        const waiting = counted;
        spent();
        if (!waiting || child.exitCode !== null) return;
        if (!opened) failing ??= Date.now();
        if (failing !== null && Date.now() - failing > patience) return child.end(1);
        setTimeout(fill, delay).unref();
        delay = Math.min(2000, delay * 1.5);
      });
    }
    function fill() { while (idle < 4 && lines.size < 24 && child.exitCode === null) add(); }
    fill();
    const timer = setTimeout(() => child.end(1), patience);
    try { await ready.promise; }
    finally { clearTimeout(timer); }
    return child;
  }

  return (vm, remote, local, backwards = false) => backwards ? reverse(vm, local) : forward(vm, remote, local);
}
