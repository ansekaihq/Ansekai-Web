import { AnsekaiError, unanswered } from "./errors.js";
import { request, type HttpOptions } from "./http.js";
import { readMessage } from "./listeners.js";
import { answered, askAgainMs, maxMessage, PendingCalls, pieces, Replies, restedMs, stillMs, watchFile, type Answer, type Call, type FileHead, type FileMove, type FileReply, type LiveEvents, type Transport } from "./transport.js";
import { packets, WireReader, WireWriter } from "./wire.js";

// WebTransport for rooms in a browser: one stream for what must arrive, datagrams for the state and the pings
// A packet on the stream starts with its length as a varint of QUIC

const maxDatagram = 1000; // Bytes of a packet of the room that go as a datagram, a bigger one takes the stream

export type WebTransportInfo = { port: number; certificateHash: string | null };

export type WebTransportEvents = { packet(bytes: Uint8Array): void; lost(): void };


export type WebTransportPipe = {
  say(type: string, data?: unknown): Promise<unknown>;
  input(data: unknown): void;
  raw(bytes: Uint8Array<ArrayBuffer>): void; // The moves of synced objects, as datagrams
  pong(time: number): void;
  ack(seq: number): void;
  close(): void;
};

export function webTransportAvailable(): boolean {
  return typeof WebTransport !== "undefined";
}

function quicVarint(value: number): Uint8Array {
  if (value < 0x40) {
    return Uint8Array.of(value);
  }

  if (value < 0x4000) {
    return Uint8Array.of(0x40 | (value >> 8), value & 0xff);
  }

  return Uint8Array.of(0x80 | ((value >>> 24) & 0x3f), (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff);
}

function concat(first: Uint8Array, second: Uint8Array): Uint8Array<ArrayBuffer> {
  const joined = new Uint8Array(first.length + second.length);

  joined.set(first);
  joined.set(second, first.length);
  return joined;
}

function hexBytes(hex: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(hex.length / 2);

  for (let index = 0; index < bytes.length; index++) {
    bytes[index] = parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }

  return bytes;
}

// A session that is ready in time, the hash of the certificate is pinned only for one the server says a browser can pin
async function connect(url: string, info: WebTransportInfo, timeoutMs: number): Promise<WebTransport> {
  const options: WebTransportOptions = info.certificateHash ? { serverCertificateHashes: [{ algorithm: "sha-256", value: hexBytes(info.certificateHash) }] } : {};
  const transport = new WebTransport(url, options);
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    await Promise.race([
      transport.ready,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new AnsekaiError("no_answer")), timeoutMs);
      }),
    ]);
  } catch (error) {
    transport.close();
    throw error instanceof AnsekaiError ? error : new AnsekaiError("network_error");
  } finally {
    clearTimeout(timer);
  }

  return transport;
}

// The stream brings packets that may be cut anywhere, a packet is whole when its length is there
// It returns when the stream ended or names a length no packet has, the session is over then
async function readPackets(readable: ReadableStream<Uint8Array>, take: (packet: Uint8Array) => void): Promise<void> {
  const reader = readable.getReader();
  let pending = new Uint8Array(0);

  try {
    for (;;) {
      const { value, done } = await reader.read();

      if (done) {
        return;
      }

      pending = concat(pending, value);

      while (pending.length > 0) {
        const size = 1 << (pending[0]! >> 6);

        if (pending.length < size) {
          break;
        }

        let length = pending[0]! & 0x3f;

        for (let index = 1; index < size; index++) {
          length = length * 256 + pending[index]!;
        }

        if (length > maxMessage) {
          return;
        }

        if (pending.length < size + length) {
          break;
        }

        const packet = pending.slice(size, size + length);

        readMessage(() => take(packet));
        pending = pending.slice(size + length);
      }
    }
  } catch {
    // The session ended
  }
}

// Open a session to the room
export async function openWebTransport(url: string, info: WebTransportInfo, events: WebTransportEvents, timeoutMs: number, callMs = 10000): Promise<WebTransportPipe> {
  const transport = await connect(url, info, timeoutMs);
  const stream = await transport.createBidirectionalStream();
  const writer = stream.writable.getWriter();
  const datagrams = transport.datagrams.writable.getWriter();
  const replies = new Replies(callMs);
  let open = true;

  const lost = () => {
    if (!open) {
      return;
    }

    open = false;

    replies.fail();
    transport.close();
    events.lost();
  };

  const take = (bytes: Uint8Array) => {
    if (bytes[0] !== packets.reply) {
      events.packet(bytes);
      return;
    }

    const reader = new WireReader(bytes);

    reader.byte();

    const id = reader.varint();
    const status = reader.varint();

    replies.take(id, status, (reader.value() ?? {}) as { error?: string });
  };

  void readPackets(stream.readable, take).then(lost);

  void (async () => {
    const reader = transport.datagrams.readable.getReader();

    try {
      for (;;) {
        const { value, done } = await reader.read();

        if (done) {
          break;
        }

        readMessage(() => take(value));
      }
    } catch {
      // The session ended
    }
  })();

  transport.closed.then(lost, lost);

  const onStream = (packet: Uint8Array) => {
    if (open) {
      void writer.write(concat(quicVarint(packet.length), packet)).catch(lost);
    }
  };

  // A lost datagram is fine for these, the next one says the same or more
  const onDatagram = (packet: Uint8Array<ArrayBuffer>) => {
    if (!open) {
      return;
    }

    if (packet.length > maxDatagram) {
      onStream(packet);
      return;
    }

    void datagrams.write(packet).catch(() => {});
  };

  return {
    say(type, data) {
      if (!open) {
        return Promise.reject(new AnsekaiError("room_not_found"));
      }

      return replies.wait((id) => onStream(new WireWriter().byte(packets.call).varint(id).text(type).value(data).bytes()));
    },
    input: (data) => onDatagram(new WireWriter().byte(packets.input).value(data).bytes()),
    raw: (bytes) => onDatagram(bytes),
    pong: (time) => onDatagram(new WireWriter().byte(packets.pong).f64(time).bytes()),
    ack: (seq) => onDatagram(new WireWriter().byte(packets.ack).varint(seq).bytes()),
    close() {
      open = false;
      replies.fail();
      transport.close();
    },
  };
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const infos = new Map<string, Promise<WebTransportInfo | null>>();

// The modules over WebTransport: the same JSON calls and changes as on the WebSocket, on one stream
class ModuleTransport implements Transport {
  readonly protocol = "webtransport";
  private readonly calls: PendingCalls;
  private events: LiveEvents | null = null;
  private open = true;

  constructor(
    private readonly session: WebTransport,
    private readonly writer: WritableStreamDefaultWriter<Uint8Array>,
    readable: ReadableStream<Uint8Array>,
    private readonly timeoutMs: number,
  ) {
    this.calls = new PendingCalls(timeoutMs, (lately) => {
      this.events?.lost(lately);
      this.retire();
    });

    void readPackets(readable, (packet) => this.take(textDecoder.decode(packet))).then(() => this.lost());
    session.closed.then(
      () => this.lost(),
      () => this.lost(),
    );
  }

  listen(events: LiveEvents | null) {
    this.events = events;
  }

  send(call: Call): Promise<Answer> {
    if (!this.open) {
      return Promise.reject(new AnsekaiError("network_error"));
    }

    return this.calls.send(call, (text) => this.write(text));
  }

  ask(waitMs: number): Promise<void> {
    if (!this.open) {
      return Promise.reject(new AnsekaiError("network_error"));
    }

    return this.calls.ask(waitMs, (text) => this.write(text));
  }

  quietMs(): number {
    return this.calls.quietMs();
  }

  private write(text: string) {
    const bytes = textEncoder.encode(text);

    void this.writer.write(concat(quicVarint(bytes.length), bytes)).catch(() => this.lost());
  }

  // A file takes a stream of its own in the same session: a zero byte, its head, then its bytes, flow control of QUIC keeps the pace
  async file(head: FileHead, body: Blob | null, move: FileMove): Promise<FileReply> {
    if (!this.open) {
      throw new AnsekaiError("network_error");
    }

    // A session that was quiet for long may be gone without a word, a file isn't given to one that doesn't answer. While another one moves nobody asks: its bytes
    // show that the session is there, and an answer would have to wait behind them
    if (this.calls.moving === 0 && this.quietMs() > restedMs) {
      await this.ask(askAgainMs).catch(() => {
        // The question let the session go already, what still waits on it may end first
        if (!this.open || this.quietMs() > askAgainMs) {
          throw new AnsekaiError("network_error");
        }
      });
    }

    const ended = this.calls.file();

    try {
      return await this.move(head, body, move);
    } finally {
      ended();
    }
  }

  private async move(head: FileHead, body: Blob | null, move: FileMove): Promise<FileReply> {
    const stream = await this.session.createBidirectionalStream();
    const writer = stream.writable.getWriter();
    const reader = stream.readable.getReader();
    const text = textEncoder.encode(JSON.stringify(head));
    const aborted = () => {
      void writer.abort().catch(() => {});
      void reader.cancel().catch(() => {});
    };

    let whole = false; // Its last byte left, the server may have the file from here on
    let sent = 0;
    let got = 0;
    let answeredYet = false;
    let gone = false;
    const still = watchFile(
      () => `${sent} ${got} ${answeredYet}`,
      () => (!body && !answeredYet && this.calls.moving <= 1 ? this.timeoutMs : stillMs(answeredYet ? 0 : sent)),
      () => {
        gone = true;
        aborted();
      },
    );

    move.signal?.addEventListener("abort", aborted, { once: true });

    try {
      await writer.write(concat(Uint8Array.of(0), concat(quicVarint(text.length), text)));

      if (body) {
        for await (const piece of pieces(body, 64 * 1024)) {
          await writer.write(piece);
          this.calls.heard();
          sent += piece.length;
          move.onProgress?.(sent, body.size);
        }
      }

      whole = body !== null;
      await writer.close();

      // The answer is a head framed like a packet, then the bytes of a download until the end of the stream
      let pending = new Uint8Array(0);
      let reply: (Omit<FileReply, "bytes"> & { length?: number }) | null = null;
      const received: Uint8Array[] = [];

      for (;;) {
        const { value, done } = await reader.read();

        if (value) {
          this.calls.heard();

          if (reply) {
            received.push(value);
            got += value.length;
            move.onProgress?.(got, reply.length ?? 0);
          } else {
            pending = concat(pending, value);

            const size = pending.length > 0 ? 1 << (pending[0]! >> 6) : 1;

            if (pending.length >= size) {
              let length = pending[0]! & 0x3f;

              for (let index = 1; index < size; index++) {
                length = length * 256 + pending[index]!;
              }

              if (length > maxMessage) {
                aborted();
                throw new AnsekaiError("network_error");
              }

              if (pending.length >= size + length) {
                reply = JSON.parse(textDecoder.decode(pending.slice(size, size + length))) as Omit<FileReply, "bytes"> & { length?: number };
                pending = pending.slice(size + length);
                received.push(pending);
                got = pending.length;
                answeredYet = true;
              }
            }
          }
        }

        if (done) {
          break;
        }
      }

      if (move.signal?.aborted) {
        throw new AnsekaiError("aborted");
      }

      if (!reply || got < (reply.length ?? 0)) {
        throw new AnsekaiError("network_error");
      }

      const bytes = new Uint8Array(got);
      let at = 0;

      for (const piece of received) {
        bytes.set(piece, at);
        at += piece.length;
      }

      return { status: reply.status, headers: reply.headers ?? {}, body: reply.body, bytes };
    } catch (error) {
      throw move.signal?.aborted ? new AnsekaiError("aborted") : unanswered(gone ? "timeout" : "network_error", `storage.${head.method}`, whole);
    } finally {
      still();
      move.signal?.removeEventListener("abort", aborted);
    }
  }

  private take(text: string) {
    const change = this.calls.take(text);

    if (change !== null) {
      this.events?.push(change);
    }
  }

  private lost() {
    if (this.open) {
      this.close();
      this.events?.lost();
    }
  }

  retire() {
    this.calls.whenDone(() => this.close());
  }

  close() {
    this.open = false;
    this.calls.fail();
    this.session.close();
  }
}

// Where the server takes WebTransport, asked once for each server
function infoOf(http: HttpOptions): Promise<WebTransportInfo | null> {
  let info = infos.get(http.url);

  if (!info) {
    info = request<{ webtransport: WebTransportInfo | null }>(http, "/api/link/webtransport", { method: "GET" })
      .then((answer) => answer.webtransport)
      .catch(() => {
        // The server was away for a moment, the next one asks again
        infos.delete(http.url);
        return null;
      });
    infos.set(http.url, info);
  }

  return info;
}

// The modules of a game over WebTransport, the key goes in the address like on the WebSocket
export async function openModules(http: HttpOptions, module: string): Promise<Transport> {
  const info = await infoOf(http);

  if (!info) {
    throw new AnsekaiError("network_error");
  }

  const query = new URLSearchParams({ key: http.gameKey, module });
  const began = performance.now();
  const session = await connect(`https://${new URL(http.url).hostname}:${info.port}/api/webtransport?${query}`, info, http.timeoutMs);
  const stream = await session.createBidirectionalStream();

  return answered(new ModuleTransport(session, stream.writable.getWriter(), stream.readable, http.timeoutMs), began, http.timeoutMs);
}
