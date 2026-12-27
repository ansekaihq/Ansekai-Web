import { AnsekaiError, goesTwice, unanswered } from "./errors.js";
import { browserModes, request, type HttpOptions } from "./http.js";
import { Quiet } from "./network.js";

export type Protocol = "http" | "websocket" | "webtransport" | "tcp" | "udp";
export type LiveProtocol = Exclude<Protocol, "http">;

// What a module asks for, every connection carries the same calls
export type Call = {
  method: string; // Like auth.login
  params?: Record<string, unknown>;
  token?: string | undefined;
  waitMs?: number; // For a call that waits less than the usual time
  lane?: string | undefined; // A road of its own, like the one of a plugin with its own settings
  onLane?: (lane: string | null) => void; // Hears which road the server named for this call
};

export type Answer = {
  body: unknown;
  protocol?: Protocol; // The connection that the module wants, set when this one is the wrong one
  browser?: LiveProtocol[]; // What a browser takes when that is TCP or UDP, in the order it tries them
  lane?: string; // The call has a road of its own, set by the server
  files?: FileRoad; // Where the bytes of files go, said by every call of storage
};

// The road of the bytes of files: the server picks it from the connection of storage, the panel can name another
export type FileRoad = "http" | "websocket" | "webtransport";

function fileRoad(value: unknown): FileRoad | undefined {
  return value === "http" || value === "websocket" || value === "webtransport" ? value : undefined;
}

// What a connection that stays open tells its owner
export type LiveEvents = {
  push(text: string): void;
  pushBytes?(bytes: Uint8Array): void; // A packet of the binary format of rooms
  lost(silent?: boolean): void; // silent: a call waited its whole time on a connection that worked a moment before, and nothing at all was heard
};

// The head of a file on a road of its own: an upload with its size, or a download with a range
export type FileHead =
  | { method: "upload"; key: string; token?: string | undefined; size: number; name?: string; access?: string; folder?: string; id?: string; contentType?: string }
  | { method: "download"; key: string; token?: string | undefined; id: string; offset?: number; length?: number };

// What the server says about the file, and the bytes of a download
export type FileReply = { status: number; headers: Record<string, string>; body: unknown; bytes: Uint8Array };

export type FileMove = { signal?: AbortSignal | undefined; onProgress?: ((done: number, total: number) => void) | undefined };

export type Transport = {
  readonly protocol: Protocol;
  send(call: Call): Promise<Answer>;
  ask?(waitMs: number): Promise<void>; // Is the server there: any answer will do, the question changes nothing and counts for no limit. Only a connection that stays open has this
  quietMs?(): number; // How long ago the server was last heard
  close(): void;
  retire?(): void; // Another connection took over: it closes once the calls on it have their answers
  stale?(): boolean; // The server may have forgotten it, new calls go another way
  file?(head: FileHead, body: Blob | null, move: FileMove): Promise<FileReply>; // WebSocket and WebTransport, every file on a road of its own
  listen?(events: LiveEvents | null): void; // Only a connection that can hear changes has this
  sendBytes?(data: Uint8Array): Promise<Uint8Array>; // Only TCP and UDP, for rooms that talk in the binary format
};

// What the server answers on a connection that stays open
export function toAnswer(text: string): Answer {
  const answer = JSON.parse(text) as { status: number; body: { error?: string; retryAfter?: number }; protocol?: Protocol; browser?: unknown; lane?: string; files?: unknown };
  const files = fileRoad(answer.files);
  const browser = browserModes(answer.browser);

  if (answer.status >= 400) {
    const error = new AnsekaiError(answer.body.error ?? "server_error", answer.status, answer.body.retryAfter ?? 0);

    if (answer.protocol) {
      error.protocol = answer.protocol;
    }

    if (browser) {
      error.browser = browser;
    }

    if (answer.lane) {
      error.lane = answer.lane;
    }

    throw error;
  }

  return { body: answer.body, ...(answer.protocol ? { protocol: answer.protocol } : {}), ...(browser ? { browser } : {}), ...(answer.lane ? { lane: answer.lane } : {}), ...(files ? { files } : {}) };
}

type Pending = {
  method: string;
  end: number;
  resolve: (answer: Answer) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

// How long a new connection has for its first answer: short because a network that blocks it says nothing at all, but a slow one needs longer and showed so
// while the connection opened
export function firstWait(began: number, timeoutMs: number): number {
  return Math.min(timeoutMs, Math.max(firstAnswerMs, Math.min(slowAnswerMs, (performance.now() - began) * 3)));
}

// A new connection carries no call before the server answered on it once: a network that swallows its packets, or a proxy that opens it, would swallow the call too
export async function answered(transport: Transport, began: number, timeoutMs: number): Promise<Transport> {
  try {
    await transport.ask?.(firstWait(began, timeoutMs));
  } catch {
    transport.close();
    throw new AnsekaiError("no_answer");
  }

  return transport;
}

// Ends a file that stood still for too long, its connection may be gone without a word. Any change of what state says is a move, and how long it may stand still
// is asked each time: bytes that wait in the system or a piece that isn't whole yet move without anybody seeing it. The result stops the watch
export function watchFile(state: () => string, stillMs: () => number, stop: () => void): () => void {
  let seen = state();
  let movedAt = performance.now();
  let lookedAt = movedAt;

  const timer = setInterval(() => {
    const now = performance.now();
    const next = state();

    // A device that slept or a page in the background looks late, what came meanwhile is only seen now
    if (next !== seen || now - lookedAt > lateLookMs) {
      seen = next;
      movedAt = now;
    }

    lookedAt = now;

    if (now - movedAt > stillMs()) {
      stop();
    }
  }, fileLookMs);

  return () => clearInterval(timer);
}

// How long a file may stand still with this many bytes on the way where nobody sees them. Long, a phone may be without a network for a while in the middle of one
// and its connection survives that
export function stillMs(bytes: number): number {
  return fileStillMs + Math.min(bytes, maxUnseen) / slowestRate;
}

// The calls that wait for their answers on a connection of JSON messages, each has an id and the answer names it
export class PendingCalls {
  private readonly waiting = new Map<number, Pending>();
  private readonly timeoutMs: number;
  private readonly silent: (lately: boolean) => void;
  private nextId = 1;
  private sent = 0; // Bytes given to the connection so far
  private readonly quiet = new Quiet();
  private times = 0; // How often the server was heard
  private left: (() => void) | null = null;
  private files = 0;
  private asking: Promise<void> | null = null;

  // silent runs when nothing at all was heard while a call waited its whole time, the connection is gone without a word then
  // lately says that the server was heard not long before the call, one that was quiet for longer was forgotten, like after a sleep of the device
  constructor(timeoutMs: number, silent: (lately: boolean) => void) {
    this.timeoutMs = timeoutMs;
    this.silent = silent;
  }

  send(call: Call, write: (text: string) => void): Promise<Answer> {
    const id = this.nextId++;

    return this.wait(id, call.method, JSON.stringify({ id, method: call.method, params: call.params ?? {}, token: call.token }), call.waitMs ?? this.timeoutMs, write);
  }

  // A list is no call: every server says so before it looks at a module. Its answer names no call, 0 stands for it
  ask(waitMs: number, write: (text: string) => void): Promise<void> {
    this.asking ??= this.wait(0, "", "[]", waitMs, write)
      .then(() => {})
      .catch((error: unknown) => {
        if (!(error instanceof AnsekaiError) || error.status === 0) {
          throw error;
        }
      })
      .finally(() => {
        this.asking = null;
      });

    return this.asking;
  }

  quietMs(): number {
    return this.quiet.ms();
  }

  // Something of the server came, or the network took something of a file
  heard() {
    this.quiet.heard();
    this.times++;
  }

  // Files that move on the connection now
  get moving(): number {
    return this.files;
  }

  private wait(id: number, method: string, text: string, waitMs: number, write: (text: string) => void): Promise<Answer> {
    const { times } = this;
    const lately = this.quiet.ms() < restedMs;

    this.sent += new TextEncoder().encode(text).length;

    const end = this.sent;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.settle(id)?.reject(unanswered("timeout", method));

        if (this.times === times) {
          this.silent(lately);
        }
      }, waitMs);

      this.waiting.set(id, { method, end, resolve, reject, timer });
      write(text);
    });
  }

  // A message of the server: an answer goes to its call, a change comes back as it is
  take(text: string): string | null {
    const message = JSON.parse(text) as { event?: string; id?: number; reply?: unknown };

    this.heard();

    if (message.event) {
      return text;
    }

    const entry = this.settle(message.id ?? 0);

    try {
      entry?.resolve(toAnswer(JSON.stringify(message.reply)));
    } catch (error) {
      entry?.reject(error as Error);
    }

    return null;
  }

  // The connection ended, unsent bytes of it never left
  fail(unsent = 0) {
    for (const id of [...this.waiting.keys()]) {
      const entry = this.settle(id);

      entry?.reject(unanswered("network_error", entry.method, entry.end <= this.sent - unsent));
    }
  }

  // A file moves on the connection too, the result says that it ended
  file(): () => void {
    this.files++;

    return () => {
      this.files--;
      this.done();
    };
  }

  // Run it once no call waits and no file moves anymore
  whenDone(left: () => void) {
    this.left = left;
    this.done();
  }

  private settle(id: number): Pending | undefined {
    const entry = this.waiting.get(id);

    if (entry) {
      clearTimeout(entry.timer);
      this.waiting.delete(id);
      queueMicrotask(() => this.done());
    }

    return entry;
  }

  private done() {
    if (this.waiting.size === 0 && this.files === 0) {
      this.left?.();
      this.left = null;
    }
  }
}

// The calls to a room that wait for their replies, each has an id. One ends with its time like every other call, its connection may be gone without a word
export class Replies {
  private readonly waiting = new Map<number, { resolve: (body: unknown) => void; reject: (error: AnsekaiError) => void; timer: ReturnType<typeof setTimeout> }>();
  private nextId = 0;

  constructor(private readonly timeoutMs: number) {}

  // send gets the id the reply will name
  wait(send: (id: number) => void): Promise<unknown> {
    const id = ++this.nextId;

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(unanswered("timeout", "room.say"));
      }, this.timeoutMs);

      this.waiting.set(id, { resolve, reject, timer });
      send(id);
    });
  }

  take(id: number, status: number, body: { error?: string }) {
    const entry = this.waiting.get(id);

    this.waiting.delete(id);
    clearTimeout(entry?.timer);

    if (status >= 400) {
      entry?.reject(new AnsekaiError(body.error ?? "room_error", status));
    } else {
      entry?.resolve(body);
    }
  }

  // The connection ended
  fail() {
    for (const entry of this.waiting.values()) {
      clearTimeout(entry.timer);
      entry.reject(unanswered("network_error", "room.say"));
    }

    this.waiting.clear();
  }
}

// Bytes of one message of a server at most, a length above it comes from a stream that is broken
export const maxMessage = 16 * 1024 * 1024;

type Route = { path: string; verb: "GET" | "POST" };

const routes: Record<string, Route> = {
  "auth.register": { path: "/api/players/register", verb: "POST" },
  "auth.login": { path: "/api/players/login", verb: "POST" },
  "auth.guest": { path: "/api/players/guest", verb: "POST" },
  "auth.google": { path: "/api/players/google", verb: "POST" },
  "auth.upgrade": { path: "/api/players/upgrade", verb: "POST" },
  "auth.forgot": { path: "/api/players/forgot", verb: "POST" },
  "auth.reset": { path: "/api/players/reset", verb: "POST" },
  "auth.verify": { path: "/api/players/verify", verb: "POST" },
  "auth.email": { path: "/api/players/email", verb: "POST" },
  "auth.confirm": { path: "/api/players/confirm", verb: "POST" },
  "auth.logout": { path: "/api/players/logout", verb: "POST" },
  "auth.me": { path: "/api/players/me", verb: "GET" },
  "data.get": { path: "/api/data/get", verb: "POST" },
  "data.list": { path: "/api/data/list", verb: "POST" },
  "data.set": { path: "/api/data/set", verb: "POST" },
  "data.delete": { path: "/api/data/delete", verb: "POST" },
  "data.increment": { path: "/api/data/increment", verb: "POST" },
  "realtime.get": { path: "/api/realtime/get", verb: "POST" },
  "realtime.list": { path: "/api/realtime/list", verb: "POST" },
  "realtime.set": { path: "/api/realtime/set", verb: "POST" },
  "realtime.delete": { path: "/api/realtime/delete", verb: "POST" },
  "realtime.sync": { path: "/api/realtime/sync", verb: "POST" },
  "plugins.call": { path: "/api/plugins/call", verb: "POST" },
  "storage.info": { path: "/api/storage/info", verb: "POST" },
  "storage.list": { path: "/api/storage/list", verb: "POST" },
  "storage.url": { path: "/api/storage/url", verb: "POST" },
  "storage.update": { path: "/api/storage/update", verb: "POST" },
  "storage.delete": { path: "/api/storage/delete", verb: "POST" },
  "cache.get": { path: "/api/cache/get", verb: "POST" },
  "cache.set": { path: "/api/cache/set", verb: "POST" },
  "cache.delete": { path: "/api/cache/delete", verb: "POST" },
  "cache.increment": { path: "/api/cache/increment", verb: "POST" },
};

export function httpTransport(options: HttpOptions): Transport {
  return {
    protocol: "http",
    close: () => {},
    async send(call) {
      const route = routes[call.method];

      if (!route) {
        throw new AnsekaiError("unknown_method");
      }

      let protocol: Protocol | undefined;
      let browser: LiveProtocol[] | undefined;
      let lane: string | undefined;
      let files: FileRoad | undefined;

      try {
        const body = await request<unknown>(
          options,
          route.path,
          { method: route.verb, name: call.method, token: call.token, body: route.verb === "POST" ? (call.params ?? {}) : undefined },
          (value, modes) => {
            protocol = value;
            browser = modes;
          },
          (value) => {
            lane = value;
          },
          (value) => {
            files = fileRoad(value);
          },
        );

        return { body, ...(protocol ? { protocol } : {}), ...(browser ? { browser } : {}), ...(lane ? { lane } : {}), ...(files ? { files } : {}) };
      } catch (error) {
        if (error instanceof AnsekaiError && protocol) {
          error.protocol = protocol;
        }

        if (error instanceof AnsekaiError && browser) {
          error.browser = browser;
        }

        if (error instanceof AnsekaiError && lane) {
          error.lane = lane;
        }

        throw error;
      }
    },
  };
}

type Opener = (protocol: LiveProtocol, module: string) => Promise<Transport>;

// What a module that needs live changes wants to hear
export type LiveListener = {
  push(text: string): void;
  lost(): void; // The connection is gone, the calls are back on HTTP
  moved(): void; // Another connection took over, the server doesn't know the listens on it
};

const fileLookMs = 500; // How often a file is looked at
const lateLookMs = 5000; // Looked at later than this the page or the device was asleep
const fileStillMs = 2 * 60 * 1000; // A file that stands still for this long, and for the bytes nobody sees on top of it, is on a connection that is gone
const maxUnseen = 1024 * 1024; // As much as a system holds for a connection that is slow
const slowestRate = 2; // Bytes in a millisecond, 2 KB a second
const firstAnswerMs = 2000; // How long a new connection has for its first answer at least
const slowAnswerMs = 5000; // And at most, where the way to the server is slow
const moveWaitMs = 250; // The calls wait this long for a road that opens, then they take the one there is
export const restedMs = 40 * 1000; // A connection quiet for longer may have been forgotten without a word
const leastCallMs = 2000; // A call with less time than this left isn't sent anymore, nobody could say whether it ran
const restMs = 60 * 1000; // A road that failed or fell silent is tried again after this, what stands in works meanwhile
const mostRests = 15; // One that falls silent again and again rests this many times as long, not longer
const workedMs = 5 * restMs; // One that worked for this long before it fell silent counts as the first one
export const askAgainMs = 3000; // How long a connection that was quiet has to say that it is there

// Wait for something, but only this long
async function within(done: Promise<void> | null, waitMs: number): Promise<void> {
  if (!done || waitMs <= 0) {
    return;
  }

  let timer: ReturnType<typeof setTimeout> | undefined;

  await Promise.race([done, new Promise<void>((resolve) => (timer = setTimeout(resolve, waitMs)))]);
  clearTimeout(timer);
}

// The roads that failed lately, by protocol, those of a room on another server with its host
class Rests {
  private readonly until = new Map<string, number>();
  private readonly silences = new Map<string, number>(); // How often in a row each of them fell silent soon after it opened

  add(road: string, times = 1) {
    this.until.set(road, performance.now() + restMs * times);
  }

  // It fell silent under a call. A network that lets a few packets through and then none does it every time, so the rest gets twice as long until one worked
  // for long
  silent(road: string, worked: number) {
    const silences = worked >= workedMs ? 1 : Math.min((this.silences.get(road) ?? 0) + 1, 5);

    this.silences.set(road, silences);
    this.add(road, Math.min(2 ** (silences - 1), mostRests));
  }

  end(road: string) {
    this.until.delete(road);
  }

  has(road: string): boolean {
    return performance.now() < (this.until.get(road) ?? 0);
  }
}

type Lane = {
  active: Transport;
  wanted: Protocol;
  browser: LiveProtocol[] | undefined; // What the server said a browser takes for its TCP or UDP
  moving: Promise<void> | null;
  movingSince: number;
  opening: Promise<Transport> | null; // The connection a live module asked for
  rests: Rests; // What fell silent under a call of it or what it can't have
  listener: LiveListener | null;
};

// Every module has its own road, when the server names another one the next calls of that module move there
export class Connection {
  private readonly http: Transport;
  private readonly open: Opener;
  private readonly reachable: readonly LiveProtocol[];
  private readonly timeoutMs: number;
  private readonly lanes = new Map<string, Lane>();
  private readonly fileRoads = new Map<string, FileRoad>();
  private readonly blocked = new Rests(); // What the network let nothing through on, for every module
  private round = 0; // Goes up when the client closes, a road that opens after that is nobody's

  // A browser only reaches WebSocket, the other wishes stay wishes
  constructor(http: Transport, open: Opener, reachable: readonly LiveProtocol[], timeoutMs = 10000) {
    this.http = http;
    this.open = open;
    this.reachable = reachable;
    this.timeoutMs = timeoutMs;
  }

  // Does a connection rest: it failed lately, for this module or on this network. A room on another server names its host, that one may have a port that is blocked
  rests(module: string, road: LiveProtocol, host = ""): boolean {
    return this.blocked.has(road) || (host !== "" && this.blocked.has(`${road} ${host}`)) || this.lane(module).rests.has(road);
  }

  // Remember why a connection failed. One that opened or should have and gave no answer is blocked by the network, no module will have it. An answer that says no
  // is about this module alone, like its limits or a key exchange this client can't speak. there says that the server answered a moment ago, without that one that
  // wasn't reached may be away, which says nothing about its connections
  failed(module: string, road: LiveProtocol, error: unknown, there = true, host = "") {
    const { code, status } = error instanceof AnsekaiError ? error : { code: "", status: 0 };

    if (code === "no_answer") {
      this.blocked.add(host === "" ? road : `${road} ${host}`);
    } else if (there || (status !== 0 && status < 500)) {
      this.lane(module).rests.add(road);
    }
  }

  // The connection that the calls of a module use now
  protocolOf(module: string): Protocol {
    return this.lane(module).active.protocol;
  }

  // The connection that a module asked for
  preferredProtocolOf(module: string): Protocol {
    return this.lane(module).wanted;
  }

  async send(call: Call, again = false): Promise<unknown> {
    const module = call.method.split(".")[0] ?? "";
    const key = call.lane ?? module;
    const lane = this.lane(key);
    const began = performance.now();

    await this.soon(lane);

    if (lane.active.stale?.()) {
      this.drop(key);
    }

    // A connection may be gone without a word, like after a sleep of the device or on another network: a write isn't given to one that was quiet for long and
    // doesn't answer
    const quiet = lane.active;

    if (quiet.ask && !goesTwice(call.method) && (quiet.quietMs?.() ?? 0) > restedMs) {
      await quiet.ask(Math.min(this.timeoutMs, askAgainMs)).catch(() => {
        if (lane.active === quiet) {
          this.drop(key);
        }
      });
    }

    const used = lane.active.protocol;

    try {
      const answer = await lane.active.send(call);

      if (answer.files) {
        this.fileRoads.set(module, answer.files);
      }

      // The road that the server named is the one whose wish this answer carries
      call.onLane?.(answer.lane ?? null);
      this.follow(this.lane(answer.lane ?? module), answer.lane ?? module, answer.protocol ?? used, answer.browser);

      return answer.body;
    } catch (error) {
      // A wrong password or a missing path still comes from a server that knows the road
      if (error instanceof AnsekaiError && error.status !== 0) {
        const target = error.lane ?? module;
        const wanted = error.protocol ?? used;
        const road = this.lane(target);

        call.onLane?.(error.lane ?? null);
        this.follow(road, target, wanted, error.browser, error.code === "wrong_connection" ? used : undefined);

        // A module that only takes its own connection refused this one, the same call goes once more on the road it moved to
        if (error.code === "wrong_connection" && !again) {
          // The road that opens for it is part of its time
          await within(road.moving, began + this.timeoutMs - performance.now());

          const left = began + this.timeoutMs - performance.now();

          if (road.active.protocol !== used && left >= Math.min(leastCallMs, this.timeoutMs / 4)) {
            return this.send({ ...call, lane: error.lane, waitMs: left }, true);
          }
        }
      }

      throw error;
    }
  }

  // The connection a module uses now, once a move that runs is over or takes too long
  async transportOf(module: string): Promise<Transport> {
    const lane = this.lane(module);

    await this.soon(lane);
    return lane.active;
  }

  // An answer that came another way, like the bytes of a file over HTTP, still says where the module wants to be
  hint(module: string, protocol: Protocol, browser?: LiveProtocol[]) {
    this.follow(this.lane(module), module, protocol, browser);
  }

  // Where the bytes of the files of a module go, unknown until a call of it answered
  fileRoadOf(module: string): FileRoad | undefined {
    return this.fileRoads.get(module);
  }

  setFileRoad(module: string, road: string | null) {
    const known = fileRoad(road);

    if (known) {
      this.fileRoads.set(module, known);
    }
  }

  // Put a module on a connection that hears changes, it stays there until release. True when a new one was opened for it
  async live(module: string, listener: LiveListener): Promise<boolean> {
    const lane = this.lane(module);

    lane.listener = listener;

    await lane.moving;

    if (lane.active.listen && !lane.active.stale?.()) {
      return false;
    }

    const roads = lane.wanted !== "http" ? this.roads(lane, lane.wanted, true) : [];
    const wanted = roads.length > 0 ? roads : this.reachable.includes("websocket") ? (["websocket"] as LiveProtocol[]) : [];

    if (wanted.length === 0) {
      throw new AnsekaiError("live_connection_needed");
    }

    // One at a time, a module that let go and came back meanwhile takes the one that is on its way
    lane.opening ??= this.openFirst(lane, wanted, module, false).finally(() => {
      lane.opening = null;
    });

    const opened = await lane.opening;

    if (lane.listener !== listener) {
      if (lane.active !== opened) {
        opened.close();
      }

      throw new AnsekaiError("aborted");
    }

    this.replace(lane, opened);
    return true;
  }

  // Leave the connection that hears changes
  release(module: string) {
    const lane = this.lane(module);

    lane.listener = null;
    this.replace(lane, this.http);
  }

  // Give up on a connection that stopped answering
  drop(module: string) {
    const lane = this.lane(module);
    const listener = lane.listener;

    this.replace(lane, this.http);
    listener?.lost();
  }

  private lane(module: string): Lane {
    let lane = this.lanes.get(module);

    if (!lane) {
      lane = { active: this.http, wanted: "http", browser: undefined, moving: null, movingSince: 0, opening: null, rests: new Rests(), listener: null };
      this.lanes.set(module, lane);
    }

    return lane;
  }

  // Wait for a road that opens, but not for long: a network that blocks it doesn't hold up the calls
  private async soon(lane: Lane): Promise<void> {
    await within(lane.moving, lane.movingSince + moveWaitMs - performance.now());
  }

  // Where this client can go for a wish, in order: WebTransport has the WebSocket behind it, a browser takes what the server named for TCP or UDP
  // and Node the same where the network blocks those. What failed lately is left out, or goes last when the call has no other way
  private roads(lane: Lane, protocol: LiveProtocol, needed = false): LiveProtocol[] {
    const roads: LiveProtocol[] = [protocol];

    if (protocol === "tcp" || protocol === "udp") {
      roads.push(...(lane.browser ?? (this.reachable.includes(protocol) ? (["websocket"] as LiveProtocol[]) : [])));
    } else {
      roads.push("websocket");
    }

    const open = [...new Set(roads)].filter((road) => this.reachable.includes(road));
    const rests = (road: LiveProtocol) => this.blocked.has(road) || lane.rests.has(road);

    return [...open.filter((road) => !rests(road)), ...(needed ? open.filter(rests) : [])];
  }

  // The first road that opens, one that fails gives its place to the next
  // there says that the server answered a moment ago
  private async openFirst(lane: Lane, roads: LiveProtocol[], module: string, there: boolean): Promise<Transport> {
    const { round } = this;
    let failure: unknown = new AnsekaiError("network_error");

    for (const road of roads) {
      if (!this.reachable.includes(road)) {
        continue;
      }

      // The road that stands in already goes on
      if (road === lane.active.protocol && !lane.active.stale?.()) {
        return lane.active;
      }

      try {
        const opened = await this.open(road, module);

        // The client closed meanwhile, nobody would close this one
        if (round !== this.round) {
          opened.close();
          throw new AnsekaiError("aborted");
        }

        this.blocked.end(road);
        lane.rests.end(road);

        return opened;
      } catch (error) {
        failure = error;

        if (round !== this.round) {
          break;
        }

        this.failed(module, road, error, there);
      }
    }

    throw failure;
  }

  // A failed move changes nothing, the current connection keeps working
  // refused is the connection the module didn't take a call on, it needs another one then
  private follow(lane: Lane, module: string, protocol: Protocol, browser?: LiveProtocol[], refused?: Protocol) {
    lane.wanted = protocol;
    lane.browser = browser ?? lane.browser;

    if (protocol === lane.active.protocol || lane.moving) {
      return;
    }

    if (protocol === "http") {
      // HTTP can't hear changes, a live module stays where it is
      if (!lane.listener) {
        this.replace(lane, this.http);
      }

      return;
    }

    const roads = this.roads(lane, protocol, refused !== undefined).filter((road) => road !== refused);

    // Already on the best road this client has for the wish, or on none it can reach
    if (roads.length === 0 || roads[0] === lane.active.protocol) {
      return;
    }

    lane.movingSince = performance.now();
    lane.moving = this.openFirst(lane, roads, module, true)
      .then((transport) => {
        if (transport !== lane.active) {
          this.replace(lane, transport);
          lane.listener?.moved();
        }
      })
      .catch(() => {})
      .finally(() => {
        lane.moving = null;
      });
  }

  private replace(lane: Lane, transport: Transport) {
    const old = lane.active;

    lane.active = transport;

    if (old === transport) {
      return;
    }

    // The calls on the old one still get their answers, they may have run already
    if (old !== this.http) {
      old.listen?.(null);

      if (old.retire) {
        old.retire();
      } else {
        old.close();
      }
    }

    const openedAt = performance.now();
    let counted = false;

    transport.listen?.({
      push: (text) => lane.listener?.push(text),
      lost: (silent) => {
        // A call waited in vain on it. The next one like it may open and fall silent again, so it rests and no more calls than one a while get lost there
        // However many calls waited, it is one connection
        if (silent && !counted) {
          counted = true;
          lane.rests.silent(transport.protocol, performance.now() - openedAt - (transport.quietMs?.() ?? 0));
        }

        if (lane.active === transport) {
          lane.active = this.http;
          lane.listener?.lost();
        }
      },
    });
  }

  close() {
    this.round++;

    for (const lane of this.lanes.values()) {
      const old = lane.active;

      lane.listener = null;
      this.replace(lane, this.http);
      old.close();
    }
  }
}

// The bytes of a file in pieces, read from a Blob a piece at a time so a big one never sits whole in memory
export async function* pieces(body: Blob, size: number): AsyncGenerator<Uint8Array<ArrayBuffer>> {
  for (let start = 0; start < body.size; start += size) {
    yield new Uint8Array(await body.slice(start, start + size).arrayBuffer());
  }
}

// What the server said about a file, an error throws like every other answer
export function fileError(reply: { status: number; body: unknown }): AnsekaiError | null {
  if (reply.status < 400) {
    return null;
  }

  const body = (reply.body ?? {}) as { error?: string; retryAfter?: number };

  return new AnsekaiError(body.error ?? "server_error", reply.status, body.retryAfter ?? 0);
}
