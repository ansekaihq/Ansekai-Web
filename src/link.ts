import { createCipheriv, createDecipheriv, type CipherGCMTypes } from "node:crypto";
import { createSocket, type Socket as UdpSocket } from "node:dgram";
import { connect, type Socket as TcpSocket } from "node:net";

import { AnsekaiError, unanswered } from "./errors.js";
import { request, type HttpOptions } from "./http.js";
import { readMessage } from "./listeners.js";
import { answered, maxMessage, restedMs, toAnswer, type Answer, type Call, type LiveEvents, type Transport } from "./transport.js";

// The Self protocol, only Node loads this file because a browser has no TCP or UDP sockets

type Session = {
  sessionId: string;
  key: string;
  encryption: string;
  tcpPort: number;
  udpPort: number;
};

const headerSize = 25;
const tagSize = 16;
const requestKind = 1;
const responseKind = 2;
const pushKind = 3;
const resendMs = 250;
const messageHead = 5; // The kind of a message and the id of its call
const maxPacket = 1400; // Bytes of one packet of UDP, it crosses any network without being cut
const forgottenMs = 4 * 60 * 1000; // The server forgets a session that stayed quiet for five minutes
const packetWindow = 64n; // How far behind the newest packet one that comes late still counts

const ciphers: Record<string, { name: string; keySize: number }> = {
  chacha20_poly1305: { name: "chacha20-poly1305", keySize: 32 },
  aes_256_gcm: { name: "aes-256-gcm", keySize: 32 },
  aes_128_gcm: { name: "aes-128-gcm", keySize: 16 },
  aria_256_gcm: { name: "aria-256-gcm", keySize: 32 },
};

type Pending = {
  method: string;
  left: boolean; // It went out whole, the server may have it
  resolve: (answer: Answer) => void;
  raw?: (bytes: Uint8Array) => void; // A packet of the binary format of rooms, its answer stays bytes
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  resend?: ReturnType<typeof setInterval>;
};

class Sealer {
  private readonly id: Buffer;
  private readonly key: Buffer;
  private readonly cipher: string;
  private counter = 0n;
  private newest = 0n; // The highest counter of the server that came
  private seen = 0n; // One bit for each packet behind it, the newest is the lowest one

  constructor(session: Session) {
    const cipher = ciphers[session.encryption];

    if (!cipher) {
      throw new AnsekaiError("unsupported_encryption");
    }

    this.id = Buffer.from(session.sessionId, "hex");
    this.key = Buffer.from(session.key, "hex").subarray(0, cipher.keySize);
    this.cipher = cipher.name;
  }

  seal(id: number, text: string | Uint8Array): Buffer {
    const header = Buffer.alloc(headerSize);

    header[0] = 1;
    this.id.copy(header, 1);
    header.writeBigUInt64BE(++this.counter, 17);

    const nonce = Buffer.concat([Buffer.alloc(4), header.subarray(17)]);
    const message = Buffer.alloc(messageHead);

    message[0] = requestKind;
    message.writeUInt32BE(id, 1);

    const cipher = createCipheriv(this.cipher as CipherGCMTypes, this.key, nonce, { authTagLength: tagSize });

    cipher.setAAD(header);

    return Buffer.concat([header, cipher.update(message), cipher.update(text), cipher.final(), cipher.getAuthTag()]);
  }

  // A packet of the server counts once, the ones UDP brings late have the window behind the newest
  private accept(counter: bigint): boolean {
    if (counter > this.newest) {
      const distance = counter - this.newest;

      this.seen = distance >= packetWindow ? 1n : BigInt.asUintN(Number(packetWindow), this.seen << distance) | 1n;
      this.newest = counter;

      return true;
    }

    const distance = this.newest - counter;

    if (counter === 0n || distance >= packetWindow || ((this.seen >> distance) & 1n) === 1n) {
      return false;
    }

    this.seen |= 1n << distance;

    return true;
  }

  // A packet that fails the tag or came before gives nothing
  open(packet: Buffer): { kind: number; id: number; body: Buffer } | null {
    if (packet.length < headerSize + tagSize + messageHead) {
      return null;
    }

    const header = packet.subarray(0, headerSize);
    const nonce = Buffer.concat([Buffer.from([1, 0, 0, 0]), header.subarray(17)]);
    const sealed = packet.subarray(headerSize, packet.length - tagSize);

    try {
      const cipher = createDecipheriv(this.cipher as CipherGCMTypes, this.key, nonce, { authTagLength: tagSize });

      cipher.setAAD(header);
      cipher.setAuthTag(packet.subarray(packet.length - tagSize));

      const message = Buffer.concat([cipher.update(sealed), cipher.final()]);

      if (!this.accept(header.readBigUInt64BE(17))) {
        return null;
      }

      return { kind: message[0] ?? 0, id: message.readUInt32BE(1), body: message.subarray(5) };
    } catch {
      return null;
    }
  }
}

abstract class LinkTransport implements Transport {
  abstract readonly protocol: "tcp" | "udp";

  protected readonly sealer: Sealer;
  protected readonly pending = new Map<number, Pending>();
  private readonly timeoutMs: number;
  protected events: LiveEvents | null = null;
  protected closed = false;
  private nextId = 1;
  private usedAt = Date.now(); // On the clock of the wall, it goes on while a device sleeps
  private heardAt = Date.now();
  private left: (() => void) | null = null;

  constructor(session: Session, timeoutMs: number) {
    this.sealer = new Sealer(session);
    this.timeoutMs = timeoutMs;
  }

  // left runs once the network took all of it
  protected abstract write(packet: Buffer, left?: () => void): void;
  protected abstract shut(): void;

  // UDP can lose a message, TCP can't
  protected readonly resends: boolean = false;

  listen(events: LiveEvents | null) {
    this.events = events;
  }

  send(call: Call): Promise<Answer> {
    const text = JSON.stringify({ method: call.method, params: call.params ?? {}, token: call.token });

    return new Promise((resolve, reject) => this.request(text, { method: call.method, resolve, reject }, call.waitMs));
  }

  // A list is no call, the server says so and that is an answer
  // Over UDP the question is as big as a packet gets, a network that only lets small ones through would answer a small one and lose the calls
  async ask(waitMs: number): Promise<void> {
    const question = this.resends ? JSON.stringify([".".repeat(maxPacket - headerSize - messageHead - tagSize - 4)]) : "[]";

    await new Promise<Uint8Array>((resolve, reject) => this.request(question, { method: "", resolve: () => {}, raw: resolve, reject }, waitMs));
  }

  quietMs(): number {
    return Date.now() - this.heardAt;
  }

  // A packet of the binary format of rooms, the answer comes back as bytes
  sendBytes(data: Uint8Array): Promise<Uint8Array> {
    return new Promise((resolve, reject) => this.request(data, { method: "room.say", resolve: () => {}, raw: resolve, reject }));
  }

  stale(): boolean {
    return this.closed || Date.now() - this.usedAt > forgottenMs;
  }

  private request(data: string | Uint8Array, entry: Omit<Pending, "timer" | "resend" | "left">, waitMs = this.timeoutMs) {
    if (this.closed) {
      entry.reject(new AnsekaiError("network_error"));
      return;
    }

    const id = this.nextId++;
    const began = Date.now();
    const timer = setTimeout(() => {
      this.settle(id, () => entry.reject(unanswered("timeout", entry.method)));

      // Nothing at all was heard meanwhile: a router or the server forgot this link
      if (this.heardAt <= began) {
        this.events?.lost(began - this.heardAt < restedMs);
        this.retire();
      }
    }, waitMs);
    const pending: Pending = { ...entry, timer, left: false };
    const send = () =>
      this.write(this.sealer.seal(id, data), () => {
        pending.left = true;
      });

    this.usedAt = began;

    if (this.resends) {
      pending.resend = setInterval(send, resendMs);
    }

    this.pending.set(id, pending);
    send();
  }

  protected take(packet: Buffer) {
    readMessage(() => this.read(packet));
  }

  private read(packet: Buffer) {
    const message = this.sealer.open(packet);

    if (!message) {
      return;
    }

    this.heardAt = Date.now();
    this.usedAt = this.heardAt;

    // JSON starts with a brace, the binary format of rooms with a byte from 0x80
    if (message.kind === pushKind) {
      if ((message.body[0] ?? 0) >= 0x80) {
        this.events?.pushBytes?.(message.body);
      } else {
        this.events?.push(message.body.toString());
      }

      return;
    }

    if (message.kind !== responseKind) {
      return;
    }

    const entry = this.pending.get(message.id);

    if (!entry) {
      return;
    }

    this.settle(message.id, () => {
      if (entry.raw) {
        entry.raw(message.body);
        return;
      }

      try {
        entry.resolve(toAnswer(message.body.toString()));
      } catch (error) {
        entry.reject(error as Error);
      }
    });
  }

  private settle(id: number, finish: () => void) {
    const entry = this.pending.get(id);

    if (!entry) {
      return;
    }

    clearTimeout(entry.timer);
    clearInterval(entry.resend);
    this.pending.delete(id);
    finish();
    this.done();
  }

  private done() {
    if (this.pending.size === 0) {
      this.left?.();
      this.left = null;
    }
  }

  // The link ended, the server may have run the calls that left whole and wait for their answer
  protected ended() {
    this.closed = true;

    for (const [id, entry] of [...this.pending]) {
      this.settle(id, () => entry.reject(unanswered("network_error", entry.method, entry.left)));
    }
  }

  retire() {
    this.left = () => this.close();
    this.done();
  }

  close() {
    if (!this.closed) {
      this.ended();
      this.shut();
    }
  }
}

class UdpTransport extends LinkTransport {
  readonly protocol = "udp";
  protected override readonly resends = true;
  private readonly socket: UdpSocket;

  constructor(session: Session, host: string, timeoutMs: number) {
    super(session, timeoutMs);

    this.socket = createSocket(host.includes(":") ? "udp6" : "udp4");
    this.socket.on("message", (packet) => this.take(packet));
    this.socket.on("error", () => {});
    this.socket.connect(session.udpPort, host);
    this.socket.unref();
  }

  protected write(packet: Buffer, left?: () => void) {
    // The socket connects in the background, the resend covers the first packet
    try {
      this.socket.send(packet);
      left?.();
    } catch {
      return;
    }
  }

  protected shut() {
    this.socket.close();
  }
}

class TcpTransport extends LinkTransport {
  readonly protocol = "tcp";
  private readonly socket: TcpSocket;
  private buffered = Buffer.alloc(0);

  constructor(session: Session, host: string, timeoutMs: number) {
    super(session, timeoutMs);

    this.socket = connect(session.tcpPort, host);
    // No encoding is set on the socket, so its data is always a Buffer
    this.socket.on("data", (data) => this.gather(data as Buffer));
    this.socket.on("error", () => {});
    this.socket.on("close", () => {
      this.ended();
      this.events?.lost();
    });
    this.socket.unref();
  }

  private gather(data: Buffer) {
    this.buffered = Buffer.concat([this.buffered, data]);

    while (this.buffered.length >= 4) {
      const size = this.buffered.readUInt32BE(0);

      if (size > maxMessage) {
        this.shut();
        return;
      }

      if (this.buffered.length < 4 + size) {
        return;
      }

      this.take(this.buffered.subarray(4, 4 + size));
      this.buffered = this.buffered.subarray(4 + size);
    }
  }

  protected write(packet: Buffer, left?: () => void) {
    const size = Buffer.alloc(4);

    size.writeUInt32BE(packet.length, 0);
    this.socket.write(Buffer.concat([size, packet]), (error) => {
      if (!error) {
        left?.();
      }
    });
  }

  protected shut() {
    this.socket.destroy();
  }
}

// Get a key over TLS and open the connection, the server refuses this without TLS
// It is there once the server answered on it: a network that swallows its packets would swallow the first call too
export async function openLink(http: HttpOptions, protocol: "tcp" | "udp", module: string): Promise<Transport> {
  // AES-GCM-SIV and ML-KEM need more than Node 22 has, those games stay on HTTP
  const began = performance.now();

  return answered(await openSession(http, protocol, "/api/link/session", { module }), began, http.timeoutMs);
}

// The ciphers this file can speak, a room with another one stays on its WebSocket
export function linkCipher(encryption: string) {
  return encryption in ciphers;
}

// The same with any route that hands out a session, a room gives one for its ticket and its hello is the first call
export async function openSession(http: HttpOptions, protocol: "tcp" | "udp", path: string, body: Record<string, unknown>): Promise<Transport> {
  const session = await request<Session>(http, path, { method: "POST", body });
  const host = new URL(http.url).hostname.replace(/^\[|\]$/g, "");

  return protocol === "tcp" ? new TcpTransport(session, host, http.timeoutMs) : new UdpTransport(session, host, http.timeoutMs);
}
