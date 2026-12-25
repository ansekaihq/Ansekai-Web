import type { Auth } from "./auth.js";
import { AnsekaiError } from "./errors.js";
import { locate, request, serverAddress, type HttpOptions } from "./http.js";
import { readMessage, tell } from "./listeners.js";
import { Replies, type Connection, type LiveProtocol, type Transport } from "./transport.js";
import { openWebTransport, webTransportAvailable, type WebTransportInfo } from "./webtransport.js";
import { Timeline, lerp } from "./timeline.js";
import { packets, Vector3, WireReader, WireWriter } from "./wire.js";

export type RoomInfo = {
  id: string;
  template: string;
  region: string;
  tickRate: number;
  players: number;
  maxPlayers: number;
  closesIn: number; // Seconds until its lifetime is up
  url: string; // The server the room runs on, empty when it is the home of the game
  connection: RoomConnection;
};

export type RoomRegion = { name: string; probe: string | null }; // Probe is a server of the region to ping, empty is the home of the game

export type MatchOptions = {
  region?: string; // Without one the player waits in the closest region of the game
  signal?: AbortSignal; // Stops waiting, the player leaves the line
};

export type RoomClosed = { reason: string; result: unknown };

// What changed in the state of the room, a full change replaces everything that was there
export type StateChange = { set: Record<string, unknown>; removed: string[]; full: boolean; time: number };

// Binary is smaller and carries Vector3, JSON is easier to read in the tools of a browser
export type RoomFormat = "binary" | "json";

// A rotation as x, y, z and w
export type Rotation = [number, number, number, number];

// What a synced object is, in the binary format of rooms only: places are y up, right handed and in meters, the axes of the server
// What a prefab is checked with, its shape, maxSpeed, step and skin, is set in the panel for the template of the room; the ones here only count on
// servers up to Ansekai 1.18
export type SyncOptions = {
  prefab?: string; // What other clients make for it
  data?: unknown; // JSON up to 1 KB other clients get with it
  shape?: { kind?: "capsule" | "sphere" | "box"; radius?: number; height?: number; size?: Vector3; center?: Vector3 }; // A capsule of 0.4 and 1 m by default
  maxSpeed?: number; // Meters a second at most, 0 checks no speed
  step?: number; // Stairs as high as this are no wall, 0.3
  skin?: number; // Touching a wall this close is no hit, 0.08
  position?: Vector3;
  rotation?: Rotation;
};

export type SyncPose = { position: Vector3; rotation: Rotation; velocity: Vector3 };

// An object of another player or of the world: a world object has the authority "server" and the key its editor gave it
export type SyncSpawned = { object: number; owner: string; prefab: string; data: unknown; authority: "player" | "server"; key?: string; position: Vector3; rotation: Rotation };

// Who holds an object of the world now, null for the server
export type SyncAuthority = { object: number; owner: string | null; epoch: number } & SyncPose;

type Events<Message> = {
  message: (message: Message) => void; // What the code of the room sent with send or broadcast
  state: (change: StateChange) => void; // The code wrote ansekai.room.state, room.state has it already
  closed: (closed: RoomClosed) => void; // The room ended, the socket is closed
  kicked: () => void; // The code sent this player out, it can join again
  lost: () => void; // The connection dropped without the room ending
  syncSpawned: (object: SyncSpawned) => void; // An object of another player or of the world, draw it with syncSample
  syncDespawned: (object: number) => void; // It is gone, also when its player left or it went far with an interest
  syncCorrected: (correction: { object: number } & SyncPose) => void; // The room took a move of one of yours back, put it there
  syncAuthority: (authority: SyncAuthority) => void; // This player holds an object of the world after a touch and moves it, or it went back
};

// How a room is reached, the template picks it and a browser always takes the WebSocket
export type RoomConnection = {
  mode: "websocket" | "webtransport" | "tcp" | "udp";
  delivery: string;
  encryption: string;
  keyExchange: string;
};

// One of the connections a room is tried on, silent hears that nobody answered there
type Way = ((events: PipeEvents) => Promise<Pipe>) & { silent?: () => void };

// The line between a player and its room, a WebSocket or a link of TCP or UDP
type Pipe = {
  readonly protocol: "websocket" | "webtransport" | "tcp" | "udp";
  readonly format: RoomFormat;
  ack?(seq: number): void; // Only where the state may get lost, the room resends it until this comes
  say(type: string, data?: unknown): Promise<unknown>;
  input(data: unknown): void; // No reply, the room hears it as a message
  raw?(bytes: Uint8Array<ArrayBuffer>): void; // A packet as it is, only in the binary format: the moves of synced objects
  pong(time: number): void;
  close(): void;
};

const assignedPollMs = 2000;
const matchPollMs = 1000;
const pingRounds = 3;
const pingWaitMs = 3000; // A server that needs longer is no close one
const maxRegions = 32; // Regions whose servers are pinged, a game has a few
const webTransportTimeoutMs = 4000; // A network that blocks UDP takes the WebSocket after this
const helloMs = 4000; // The same for a link that opened: how long it has for the answer to the hello
const lastHelloMs = 10000; // How long the last connection of them has to open, and then to answer the hello
const clockSmoothing = 0.2; // How much one ping of the room moves the clock
const defaultDelay = 0.1; // Seconds behind the server that other players are drawn, the server allows a shot this far back
const inNode = typeof process !== "undefined" && process.versions?.node !== undefined;

type PipeEvents = { push(text: string): void; packet(bytes: Uint8Array): void; lost(): void };

// A vector as the three numbers the server reads
function triple(value: Vector3 | number[]): [number, number, number] {
  return Array.isArray(value) ? [value[0] ?? 0, value[1] ?? 0, value[2] ?? 0] : [value.x, value.y, value.z];
}

// A pose of an event of the room, its vectors come as arrays
function pose(data: Record<string, unknown>): SyncPose {
  const vector = (value: unknown) => {
    const [x, y, z] = triple((value as number[] | undefined) ?? [0, 0, 0]);

    return new Vector3(x, y, z);
  };

  return { position: vector(data.position), rotation: ((data.rotation as Rotation | undefined) ?? [0, 0, 0, 1]), velocity: vector(data.velocity) };
}

// A turn between two rotations along the shorter way, normalized
function shortest(from: number[], to: number[], amount: number): Rotation {
  const sign = from[0]! * to[0]! + from[1]! * to[1]! + from[2]! * to[2]! + from[3]! * to[3]! < 0 ? -1 : 1;
  const mixed = from.map((value, index) => lerp(value, to[index]! * sign, amount));
  const length = Math.hypot(...mixed) || 1;

  return mixed.map((value) => value / length) as Rotation;
}

// A clock here that never jumps back, the clock of the computer can be set while a room runs
function localSeconds(): number {
  return (performance.timeOrigin + performance.now()) / 1000;
}

function socketPipe(socket: WebSocket, events: PipeEvents, timeoutMs: number): Pipe {
  const replies = new Replies(timeoutMs);

  const take = (text: string) => {
    const message = JSON.parse(text) as { id?: number; reply?: { status: number; body: { error?: string } } };

    if (!message.reply || message.id === undefined) {
      events.push(text);
      return;
    }

    replies.take(message.id, message.reply.status, message.reply.body);
  };

  socket.addEventListener("message", (event) => readMessage(() => take(String(event.data))));

  socket.addEventListener("close", () => {
    replies.fail();
    events.lost();
  });

  const pipe: Pipe = {
    protocol: "websocket",
    format: "json",
    say(type, data) {
      if (socket.readyState !== WebSocket.OPEN) {
        return Promise.reject(new AnsekaiError("room_not_found"));
      }

      return replies.wait((id) => socket.send(JSON.stringify({ id, type, ...(data === undefined ? {} : { data }) })));
    },
    input: (data) => void pipe.say("message", data).catch(() => {}),
    pong: (time) => void pipe.say("pong", { time }).catch(() => {}),
    close: () => socket.close(),
  };

  return pipe;
}

// A reply of the binary format: the id it answers, its status and its body
function readReply(bytes: Uint8Array): { id: number; status: number; body: { error?: string } } {
  const reader = new WireReader(bytes);

  reader.byte();

  return { id: reader.varint(), status: reader.varint(), body: (reader.value() ?? {}) as { error?: string } };
}

// The same WebSocket in binary frames, a call has an id and the reply names it
function binarySocketPipe(socket: WebSocket, events: PipeEvents, timeoutMs: number): Pipe {
  const replies = new Replies(timeoutMs);

  const take = (data: string | ArrayBuffer) => {
    if (typeof data === "string") {
      events.push(data);
      return;
    }

    const bytes = new Uint8Array(data);

    if (bytes[0] !== packets.reply) {
      events.packet(bytes);
      return;
    }

    const { id, status, body } = readReply(bytes);

    replies.take(id, status, body);
  };

  socket.binaryType = "arraybuffer";
  socket.addEventListener("message", (event) => readMessage(() => take(event.data as string | ArrayBuffer)));

  socket.addEventListener("close", () => {
    replies.fail();
    events.lost();
  });

  const send = (bytes: Uint8Array<ArrayBuffer>) => {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(bytes);
    }
  };

  return {
    protocol: "websocket",
    format: "binary",
    say(type, data) {
      if (socket.readyState !== WebSocket.OPEN) {
        return Promise.reject(new AnsekaiError("room_not_found"));
      }

      return replies.wait((id) => send(new WireWriter().byte(packets.call).varint(id).text(type).value(data).bytes()));
    },
    input: (data) => send(new WireWriter().byte(packets.input).value(data).bytes()),
    raw: (bytes) => send(bytes),
    pong: (time) => send(new WireWriter().byte(packets.pong).f64(time).bytes()),
    close: () => socket.close(),
  };
}

// A link calls like the modules do, the type goes as the method, in the binary format the packet goes as it is
function linkPipe(link: Transport, events: PipeEvents, format: RoomFormat): Pipe {
  link.listen?.({ push: (text) => events.push(text), pushBytes: (bytes) => events.packet(bytes), lost: () => events.lost() });

  const send = (bytes: Uint8Array) => void link.sendBytes?.(bytes).catch(() => {});
  let nextId = 0;

  if (format === "binary" && link.sendBytes) {
    return {
      protocol: link.protocol as "tcp" | "udp",
      format: "binary",
      async say(type, data) {
        const id = ++nextId;
        const reply = readReply(await link.sendBytes!(new WireWriter().byte(packets.call).varint(id).text(type).value(data).bytes()));

        if (reply.status >= 400) {
          throw new AnsekaiError(reply.body.error ?? "room_error", reply.status);
        }

        return reply.body;
      },
      input: (data) => send(new WireWriter().byte(packets.input).value(data).bytes()),
      raw: (bytes) => send(bytes),
      pong: (time) => send(new WireWriter().byte(packets.pong).f64(time).bytes()),
      close: () => link.close(),
    };
  }

  const pipe: Pipe = {
    protocol: link.protocol as "tcp" | "udp",
    format: "json",
    async say(type, data) {
      return (await link.send({ method: type, params: data === undefined ? {} : { data } })).body;
    },
    input: (data) => void pipe.say("message", data).catch(() => {}),
    pong: (time) => void pipe.say("pong", { time }).catch(() => {}),
    close: () => link.close(),
  };

  return pipe;
}

// One room that this player is in, its connection stays open until the room or the player leaves
export class Room<Message = unknown> {
  readonly info: RoomInfo;
  players: string[] = [];
  private pipe: Pipe | null = null;
  private readonly listeners: { [Name in keyof Events<Message>]: Set<Events<Message>[Name]> } = {
    message: new Set(),
    state: new Set(),
    closed: new Set(),
    kicked: new Set(),
    lost: new Set(),
    syncSpawned: new Set(),
    syncDespawned: new Set(),
    syncCorrected: new Set(),
    syncAuthority: new Set(),
  };
  private ended = false;
  private readonly me: () => string | null;
  // Synced objects: ours count their moves and the corrections they took, those of others keep a second of snapshots to draw from
  private readonly own = new Map<number, { epoch: number; seq: number }>();
  private readonly others = new Map<number, Timeline<number[]>>();
  private listedAt = 0; // When this player last asked for every object, once a second at most
  private fullTime = -1; // The full snapshot being gathered, by its time, and the objects it had so far
  private readonly fullSeen = new Set<number>();
  private offset: number | null = null; // The clock of the room minus the one here, in seconds
  private rtt: number | null = null;
  private readonly names = new Map<number, string>(); // Keys of the state by their number, the binary format sends a key once
  private stateSeq = 0; // The newest change of the state here, a datagram that comes late is older
  // What the code wrote with ansekai.room.state, changes come by themselves
  readonly state = new Map<string, unknown>();

  constructor(info: RoomInfo, me: () => string | null = () => null) {
    this.info = info;
    this.me = me;
  }

  get id() {
    return this.info.id;
  }

  // The connection that this room really uses, a browser stays on the WebSocket
  get protocol() {
    return this.pipe?.protocol ?? "websocket";
  }

  get format(): RoomFormat {
    return this.pipe?.format ?? "json";
  }

  // The clock of the room in seconds since 1970, the same as ansekai.room.time() in its code, learned from its pings
  serverTime(): number {
    return localSeconds() + (this.offset ?? 0);
  }

  // The moment of the room this player sees others at: they are drawn a delay behind, so a shot sends this as its time
  renderTime(delay = defaultDelay): number {
    return this.serverTime() - delay;
  }

  // Seconds a message takes to the room and back, null before the room measured it
  get ping(): number | null {
    return this.rtt;
  }

  // Listen to the room, the result stops listening
  on<Name extends keyof Events<Message>>(name: Name, listener: Events<Message>[Name]): () => void {
    this.listeners[name].add(listener);

    return () => this.listeners[name].delete(listener);
  }

  // Send anything JSON can hold to the code of the room, it hears it in ansekai.on("message")
  // In the binary format a Vector3 goes too, the code gets it as a table with x, y and z
  async send(message: unknown): Promise<void> {
    await this.say("message", message);
  }

  // The same without waiting for the room to take it, for inputs of every frame
  input(message: unknown): void {
    if (!this.ended) {
      this.pipe?.input(message);
    }
  }

  // Make an object this player moves, in the binary format of rooms only: every other client of the room hears syncSpawned
  // In a room with a world the server checks each move of it against the world, a move it took back comes as syncCorrected
  async syncSpawn(options: SyncOptions = {}): Promise<number> {
    const shape = options.shape ?? {};
    const body = (await this.say("sync.spawn", {
      prefab: options.prefab ?? "",
      ...(options.data === undefined ? {} : { data: options.data }),
      shape: {
        kind: shape.kind ?? "capsule",
        radius: shape.radius ?? 0.4,
        height: shape.height ?? 1,
        size: triple(shape.size ?? new Vector3(1, 1, 1)),
        center: triple(shape.center ?? new Vector3(0, 0, 0)),
      },
      maxSpeed: options.maxSpeed ?? 0,
      step: options.step ?? 0.3,
      skin: options.skin ?? 0.08,
      position: triple(options.position ?? new Vector3(0, 0, 0)),
      rotation: options.rotation ?? [0, 0, 0, 1],
    })) as { object: number };

    this.own.set(body.object, { epoch: 0, seq: 0 });

    return body.object;
  }

  // Take one of its objects away, the others hear syncDespawned
  async syncDespawn(object: number): Promise<void> {
    await this.say("sync.despawn", { object });
    this.own.delete(object);
  }

  // Where one of its objects is now, every frame even when it stands still, without waiting: false for an object that isn't its own
  // After syncCorrected put it where the event says and go on from there, the moves sent before it are dropped
  syncMove(object: number, position: Vector3, rotation: Rotation = [0, 0, 0, 1], velocity: Vector3 = new Vector3(0, 0, 0)): boolean {
    const mine = this.own.get(object);

    if (!mine || this.ended || !this.pipe?.raw) {
      return false;
    }

    const writer = new WireWriter().byte(packets.move).varint(object).varint(mine.epoch).varint(++mine.seq).f64(this.serverTime());

    for (const value of [position.x, position.y, position.z, ...rotation, velocity.x, velocity.y, velocity.z]) {
      writer.f32(value);
    }

    this.pipe.raw(writer.bytes());

    return true;
  }

  // Where an object of another player or of the world was at a time of the room, blended between the snapshots around it: sample it at
  // renderTime() and it moves smoothly. Null before its first snapshot
  syncSample(object: number, time = this.renderTime()): SyncPose | null {
    const moment = this.others.get(object)?.at(time);

    if (!moment) {
      return null;
    }

    const value = moment.before.map((before, index) => lerp(before, moment.after[index]!, moment.amount));
    const turn = shortest(moment.before.slice(3, 7), moment.after.slice(3, 7), moment.amount);

    return { position: new Vector3(value[0]!, value[1]!, value[2]!), rotation: turn, velocity: new Vector3(value[7]!, value[8]!, value[9]!) };
  }

  // Leave the room, its code hears leave
  async leave(): Promise<void> {
    if (this.ended) {
      return;
    }

    await this.say("leave").catch(() => {});
    this.end();
  }

  // The rooms module gives the connections to try, the first message lets the room reach this player. A network that blocks TCP, UDP or WebTransport
  // may let it open and swallow what goes on it, so one stays once the room answered on it and the next takes its place otherwise
  async attach(...ways: Way[]): Promise<void> {
    for (const [index, open] of ways.entries()) {
      const last = index === ways.length - 1;
      let joined = false;
      let left = false;
      let pipe: Pipe | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;

      try {
        pipe = await open({
          push: (text) => void (left || this.receive(text)),
          packet: (bytes) => void (left || this.receivePacket(bytes)),
          lost: () => {
            if (!this.ended && !left && (joined || last)) {
              this.ended = true;
              tell(this.listeners.lost);
            }
          },
        });
        this.pipe = pipe;

        const late = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new AnsekaiError("timeout")), last ? lastHelloMs : helloMs);
        });

        this.players = ((await Promise.race([this.say("hello"), late])) as { players: string[] }).players;
        joined = true;

        return;
      } catch (error) {
        left = true;
        this.pipe = null;
        pipe?.close();

        const status = error instanceof AnsekaiError ? error.status : 0;

        // A server that refused this one is there, a connection that opened or should have and gave no answer is blocked
        if (status === 0 && (pipe || (error instanceof AnsekaiError && error.code === "no_answer"))) {
          open.silent?.();
        }

        // A room that refuses this player does it on every connection, a connection that isn't to be had says nothing about the next one
        if (last || (pipe && status !== 0)) {
          // Whether the room heard it or not, this player isn't in it without the connection
          const code = error instanceof AnsekaiError ? error.code : "";

          throw code === "connection_lost" ? new AnsekaiError("network_error") : code === "no_answer" ? new AnsekaiError("timeout") : error;
        }
      } finally {
        clearTimeout(timer);
      }
    }
  }

  private say(type: string, data?: unknown): Promise<unknown> {
    if (this.ended || !this.pipe) {
      return Promise.reject(new AnsekaiError("room_not_found"));
    }

    return this.pipe.say(type, data);
  }

  // A ping carries the clock of the room, it was sent half a ping ago, the answer goes at once so the room measures the next ping
  // The first ping of a room comes without a measure, one that isn't a number is taken the same way
  private clock(time: number, measured: number | null) {
    if (!Number.isFinite(time)) {
      return;
    }

    const rtt = Number.isFinite(measured) ? measured : null;
    const sample = time + (rtt ?? 0) / 2 - localSeconds();

    this.rtt = rtt;
    this.offset = this.offset === null ? sample : this.offset + (sample - this.offset) * clockSmoothing;
    this.pipe?.pong(time);
  }

  private changeState(change: StateChange) {
    if (change.full) {
      this.state.clear();
    }

    for (const key of change.removed) {
      this.state.delete(key);
    }

    for (const [key, value] of Object.entries(change.set)) {
      this.state.set(key, value);
    }

    tell(this.listeners.state, change);
  }

  // An object of another player or of the world this client hears of, from its event or from a list; false when it knew it
  private adopt(data: SyncSpawned): boolean {
    if ((data.owner && data.owner === this.me()) || this.own.has(data.object) || this.others.has(data.object)) {
      return false;
    }

    const timeline = new Timeline<number[]>(1);

    timeline.push(this.serverTime(), [...triple(data.position), ...(data.rotation ?? [0, 0, 0, 1]), 0, 0, 0]);
    this.others.set(data.object, timeline);

    return true;
  }

  // A snapshot names an object never heard of: its spawn got lost on the way, the list brings it, once a second at most
  private async list() {
    if (localSeconds() - this.listedAt < 1) {
      return;
    }

    this.listedAt = localSeconds();

    const body = (await this.say("sync.list").catch(() => null)) as { objects: SyncSpawned[] } | null;

    for (const object of body?.objects ?? []) {
      if (this.adopt(object)) {
        tell(this.listeners.syncSpawned, object);
      }
    }
  }

  private gone(object: number) {
    if (this.others.delete(object)) {
      tell(this.listeners.syncDespawned, object);
    }
  }

  private syncEvent(name: string, data: Record<string, unknown>): boolean {
    const object = data.object as number;

    if (name === "sync.spawned") {
      const spawned = data as unknown as SyncSpawned;

      if (this.adopt(spawned)) {
        tell(this.listeners.syncSpawned, spawned);
      }
    } else if (name === "sync.despawned") {
      this.gone(object);
    } else if (name === "sync.correction") {
      const mine = this.own.get(object);

      // From here the moves start from where the room put the object, the ones on their way are dropped by it
      if (mine) {
        mine.epoch = data.epoch as number;
        tell(this.listeners.syncCorrected, { object, ...pose(data) });
      }
    } else if (name === "sync.authority") {
      // An object of the world this player touched is ours to move from the epoch of the event, one that went back is drawn again
      const authority = { object, owner: (data.owner as string | null) ?? null, epoch: data.epoch as number, ...pose(data) };

      if (authority.owner !== null && authority.owner === this.me()) {
        this.others.delete(object);
        this.own.set(object, { epoch: authority.epoch, seq: 0 });
      } else {
        this.own.delete(object);
        this.adopt({ object, owner: "", prefab: "", data: null, authority: "server", position: authority.position, rotation: authority.rotation });
      }

      tell(this.listeners.syncAuthority, authority);
    } else {
      return false;
    }

    return true;
  }

  private event(name: string, data: unknown, reason?: string, result?: unknown) {
    if (name.startsWith("sync.") && data && typeof data === "object" && this.syncEvent(name, data as Record<string, unknown>)) {
      return;
    }

    if (name === "room.message") {
      tell(this.listeners.message, data as Message);
    } else if (name === "room.kicked") {
      this.end();
      tell(this.listeners.kicked);
    } else if (name === "room.closed") {
      this.end();
      tell(this.listeners.closed, { reason: reason ?? "", result: result ?? null });
    }
  }

  private receivePacket(bytes: Uint8Array) {
    const reader = new WireReader(bytes);
    const kind = reader.byte();

    if (kind === packets.event) {
      const name = reader.text();
      const data = reader.value() as { reason?: string; result?: unknown } | null;

      this.event(name, data, data?.reason, data?.result);
    } else if (kind === packets.sync) {
      this.snapshot(reader);
    } else if (kind === packets.ping) {
      const time = reader.f64();

      this.clock(time, reader.f64());
    } else if (kind === packets.state) {
      const seq = reader.varint();

      if (seq <= this.stateSeq) {
        return;
      }

      const full = reader.byte() === 1;
      const time = reader.f64();

      if (full) {
        this.names.clear();
      }

      for (let count = reader.varint(); count > 0; count--) {
        const id = reader.varint();

        this.names.set(id, reader.text());
      }

      const set: Record<string, unknown> = {};
      const removed: string[] = [];

      for (let count = reader.varint(); count > 0; count--) {
        const key = this.names.get(reader.varint());
        const value = reader.value();

        if (key !== undefined) {
          set[key] = value;
        }
      }

      for (let count = reader.varint(); count > 0; count--) {
        const id = reader.varint();
        const key = this.names.get(id);

        this.names.delete(id);

        if (key !== undefined) {
          removed.push(key);
        }
      }

      this.stateSeq = seq;
      this.changeState({ set, removed, full, time });
      this.pipe?.ack?.(seq);
    }
  }

  // The objects of others that moved: a full one has all of them, cut in parts that each say how many there are; once every part came, an
  // object this client draws that none of them had went away while its despawn got lost
  private snapshot(reader: WireReader) {
    const time = reader.f64();
    const full = reader.byte() === 1;
    const total = full ? reader.varint() : 0;
    let unknown = false;

    if (full && time !== this.fullTime) {
      this.fullTime = time;
      this.fullSeen.clear();
    }

    for (let count = reader.varint(); count > 0; count--) {
      const object = reader.varint();
      const values: number[] = [];

      for (let index = 0; index < 10; index++) {
        values.push(reader.f32());
      }

      if (full) {
        this.fullSeen.add(object);
      }

      const timeline = this.others.get(object);

      // A place that is no number can't be drawn, the one before it stays
      if (timeline) {
        if (values.every(Number.isFinite)) {
          timeline.push(time, values);
        }
      } else if (!this.own.has(object)) {
        unknown = true;
      }
    }

    if (unknown) {
      void this.list();
    }

    if (full && this.fullSeen.size >= total) {
      for (const object of [...this.others.keys()]) {
        if (!this.fullSeen.has(object)) {
          this.gone(object);
        }
      }
    }
  }

  private end() {
    this.ended = true;
    this.pipe?.close();
  }

  private receive(text: string) {
    const message = JSON.parse(text) as {
      event?: string;
      data?: Message;
      reason?: string;
      result?: unknown;
      time?: number;
      rtt?: number | null;
      set?: Record<string, unknown>;
      removed?: string[];
      full?: boolean;
    };

    if (message.event === "room.ping" && typeof message.time === "number") {
      this.clock(message.time, message.rtt ?? null);
    } else if (message.event === "room.state") {
      this.changeState({ set: message.set ?? {}, removed: message.removed ?? [], full: message.full ?? false, time: message.time ?? 0 });
    } else if (message.event) {
      this.event(message.event, message.data, message.reason, message.result);
    }
  }
}

// The Rooms module, rooms run Luau on the server for a match, a lobby or a world
export class Rooms {
  private readonly http: HttpOptions;
  private readonly auth: Auth;
  private readonly connection: Connection;
  private waits = 0; // A player has one place in line, the newest wait owns it

  constructor(http: HttpOptions, auth: Auth, connection: Connection) {
    this.http = http;
    this.auth = auth;
    this.connection = connection;
  }

  // The newest open room that code, matching or the player itself sent this player to, null when there is none
  async current(): Promise<RoomInfo | null> {
    return (await this.state()).room;
  }

  // Wait in line for a room of a template, it comes back when matching opened one, join it then
  async match(template: string, options: MatchOptions = {}): Promise<RoomInfo> {
    const wait = ++this.waits;
    const { signal } = options;
    let asked = false; // From the first time it asked for a place the player may be in line

    // A question is left as it is when the game stops the wait, only the call that takes the place in line is waited for
    let aborted = () => {};
    const stop = new Promise<never>((_, reject) => {
      aborted = () => reject(new AnsekaiError("aborted"));
    });
    const unless = <Value>(work: Promise<Value>) => Promise.race([work, stop]);

    stop.catch(() => {});
    signal?.addEventListener("abort", aborted, { once: true });

    if (signal?.aborted) {
      aborted();
    }

    try {
      const region = options.region ?? (await unless(this.nearestRegion()));
      const before = (await unless(this.state())).room?.id ?? null;
      const line = async () => {
        asked = true;

        // Without an answer the player may be in line, the questions below tell and take the line again when not
        await this.call("/api/rooms/match", { template, ...(region ? { region } : {}) }).catch((error: unknown) => {
          if (!(error instanceof AnsekaiError) || !error.unsure) {
            throw error;
          }
        });

        if (signal?.aborted) {
          throw new AnsekaiError("aborted");
        }
      };

      await line();

      for (;;) {
        await unless(new Promise((resolve) => setTimeout(resolve, matchPollMs)));

        const state = await unless(this.state());

        if (state.room && state.room.id !== before) {
          return state.room;
        }

        // A line that forgot the player, after a restart of the server or a long wait, takes it again
        if (!state.waiting) {
          await line();
        }
      }
    } catch (error) {
      // A newer wait has the place in line now
      if (asked && wait === this.waits) {
        await this.cancel().catch(() => {});
      }

      throw error;
    } finally {
      signal?.removeEventListener("abort", aborted);
    }
  }

  // Leave the line, false when the player wasn't waiting
  async cancel(): Promise<boolean> {
    return ((await this.call("/api/rooms/cancel", {})) as { was: boolean }).was;
  }

  // Open a room of a template that lets players do so, in a region of the game, then join it
  async create(template: string, options: { region?: string; data?: unknown } = {}): Promise<RoomInfo> {
    return ((await this.call("/api/rooms/create", { template, ...options })) as { room: RoomInfo }).room;
  }

  // Open rooms this player can join, of a template or a region
  async list(options: { template?: string; region?: string } = {}): Promise<RoomInfo[]> {
    return ((await this.call("/api/rooms/list", options)) as { rooms: RoomInfo[] }).rooms;
  }

  // The regions rooms of the game open in
  async regions(): Promise<{ regions: RoomRegion[]; default: string }> {
    return (await this.call("/api/rooms/regions", {})) as { regions: RoomRegion[]; default: string };
  }

  // The region whose server answers this device the fastest, the default of the game when nothing answers
  async nearestRegion(): Promise<string> {
    const { regions, default: fallback } = await this.regions();

    if (regions.length < 2) {
      return regions[0]?.name ?? fallback;
    }

    const timed = await Promise.all(regions.slice(0, maxRegions).map(async (region) => ({ name: region.name, ping: await this.pingOf(region.probe) })));
    const best = timed.filter((item): item is { name: string; ping: number } => item.ping !== null).sort((first, second) => first.ping - second.ping)[0];

    return best?.name ?? fallback;
  }

  // Join an open room, the connection opens and the room hears join
  // Binary is the format unless JSON is asked for
  async join<Message = unknown>(roomId: string, options: { format?: RoomFormat } = {}): Promise<Room<Message>> {
    const format = options.format ?? "binary";
    const answer = (await this.call("/api/rooms/join", { room: roomId })) as { ticket: string; url: string; room: RoomInfo; webtransport: WebTransportInfo | null };
    const server = answer.url ? serverAddress(this.http, answer.url) : null;

    // Its address counts like the one of a home, the ticket doesn't leave for any other
    if (answer.url && !server) {
      throw new AnsekaiError("invalid_url");
    }

    const room = new Room<Message>(answer.room, () => this.auth.currentPlayer?.id ?? null);

    await locate(this.http);

    // A room on another server is reached there with its ticket, the calls of the game stay at its home
    const target: HttpOptions = server ? { ...this.http, url: server, fixed: true, located: Promise.resolve() } : this.http;

    const { mode, keyExchange, encryption } = answer.room.connection;
    const ways: Way[] = [];
    let first: string | null = answer.ticket;

    // A ticket opens one connection, the next one takes a new one
    const ticket = async () => {
      const given = first ?? ((await this.call("/api/rooms/join", { room: roomId })) as { ticket: string }).ticket;

      first = null;

      return given;
    };

    // Node speaks TCP and UDP with the keys of TLS
    if ((mode === "tcp" || mode === "udp") && inNode && keyExchange === "tls") {
      const { openSession, linkCipher } = await import(/* webpackIgnore: true */ /* @vite-ignore */ "./link.js");

      if (linkCipher(encryption)) {
        ways.push(async (events) => linkPipe(await openSession(target, mode, "/api/rooms/link", { ticket: await ticket() }), events, format));
      }
    }

    // A browser takes WebTransport when the template asks for it
    const { webtransport } = answer;

    if (mode === "webtransport" && format === "binary" && webtransport && webTransportAvailable()) {
      ways.push(async (events) => {
        const address = `https://${new URL(target.url).hostname}:${webtransport.port}/api/rooms/webtransport?ticket=${encodeURIComponent(await ticket())}`;

        return { protocol: "webtransport", format: "binary", ...(await openWebTransport(address, webtransport, events, webTransportTimeoutMs, this.http.timeoutMs)) };
      });
    }

    // Every room has a WebSocket, it stands in where the network blocks the others. What it blocked lately goes behind the WebSocket, for a room on another server
    // that server alone may be the one that is out of reach
    const host = target.url === this.http.url ? "" : new URL(target.url).host;
    const rests = mode !== "websocket" && this.connection.rests("rooms", mode, host);

    for (const way of ways) {
      way.silent = () => this.connection.failed("rooms", mode as LiveProtocol, new AnsekaiError("no_answer"), true, host);
    }

    const socketWay: Way = async (events) => {
      const socket = new WebSocket(`${target.url.replace(/^http/, "ws")}/api/socket?ticket=${encodeURIComponent(await ticket())}`);

      let timer: ReturnType<typeof setTimeout> | undefined;

      try {
        await new Promise<void>((resolve, reject) => {
          timer = setTimeout(() => reject(new AnsekaiError("timeout")), lastHelloMs);
          socket.addEventListener("open", () => resolve(), { once: true });
          socket.addEventListener("error", () => reject(new AnsekaiError("network_error")), { once: true });
        });
      } catch (error) {
        socket.close();
        throw error;
      } finally {
        clearTimeout(timer);
      }

      return format === "binary" ? binarySocketPipe(socket, events, this.http.timeoutMs) : socketPipe(socket, events, this.http.timeoutMs);
    };

    await room.attach(...(rests ? [socketWay, ...ways] : [...ways, socketWay]));

    return room;
  }

  // Wait until code sends this player to a room, the result stops waiting
  onAssigned(listener: (room: RoomInfo) => void): () => void {
    let last: string | null = null;
    let stopped = false;

    const look = async () => {
      if (stopped) {
        return;
      }

      try {
        const player = await this.auth.token();
        const room = await this.current();

        // A room of someone who signed out meanwhile is no room of the player here now
        if (room && room.id !== last && !stopped && player === (await this.auth.token())) {
          last = room.id;
          tell([listener], room);
        }
      } catch {
        // A lost check is tried again with the next one
      }

      if (!stopped) {
        setTimeout(() => void look(), assignedPollMs);
      }
    };

    void look();

    return () => {
      stopped = true;
    };
  }

  private async state(): Promise<{ room: RoomInfo | null; waiting: boolean }> {
    return (await this.call("/api/rooms/current", {})) as { room: RoomInfo | null; waiting: boolean };
  }

  private async call(path: string, body: Record<string, unknown>): Promise<unknown> {
    return request<unknown>(this.http, path, { method: "POST", name: path.slice(5).replace("/", "."), token: await this.playerToken(), body });
  }

  // An empty probe is the home of the game, a region without one or with an address that doesn't count can't be measured
  private async pingOf(probe: string | null): Promise<number | null> {
    const server = probe ? serverAddress(this.http, probe) : probe === null ? null : this.http.url;

    return server === null ? null : this.ping(server);
  }

  // The best of a few after one that opens the connection
  private async ping(server: string): Promise<number | null> {
    const address = `${server}/api/network/ping`;
    const options = () => ({ cache: "no-store" as const, signal: AbortSignal.timeout(Math.min(this.http.timeoutMs, pingWaitMs)) });

    try {
      await this.http.fetch(address, options());

      let best = Number.POSITIVE_INFINITY;

      for (let round = 0; round < pingRounds; round++) {
        const start = performance.now();
        const response = await this.http.fetch(address, options());

        if (!response.ok) {
          return null;
        }

        best = Math.min(best, performance.now() - start);
      }

      return best;
    } catch {
      return null;
    }
  }

  private async playerToken(): Promise<string> {
    const token = await this.auth.token();

    if (!token) {
      throw new AnsekaiError("not_signed_in");
    }

    return token;
  }
}
