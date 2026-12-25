import { AnsekaiError, unanswered } from "./errors.js";
import type { HttpOptions } from "./http.js";
import { readMessage } from "./listeners.js";
import { answered, firstWait, PendingCalls, pieces, stillMs, watchFile, type Answer, type Call, type FileHead, type FileMove, type FileReply, type LiveEvents, type Transport } from "./transport.js";

const filePiece = 16 * 1024; // The server takes messages up to this size
const fileAhead = 1024 * 1024; // Bytes that wait in the socket before the next piece goes
const pieceOfServer = 256 * 1024; // A message of a download is only seen once it is whole

// TLS of the server protects this one, every call and change is one JSON text
class SocketTransport implements Transport {
  readonly protocol = "websocket";
  private readonly socket: WebSocket;
  private readonly http: HttpOptions;
  private readonly calls: PendingCalls;
  private events: LiveEvents | null = null;

  constructor(socket: WebSocket, http: HttpOptions) {
    this.socket = socket;
    this.http = http;
    this.calls = new PendingCalls(http.timeoutMs, (lately) => {
      this.events?.lost(lately);
      this.retire();
    });

    socket.addEventListener("message", (event) => readMessage(() => this.take(String(event.data))));
    socket.addEventListener("close", () => {
      this.calls.fail(this.socket.bufferedAmount);
      this.events?.lost();
    });
  }

  listen(events: LiveEvents | null) {
    this.events = events;
  }

  send(call: Call): Promise<Answer> {
    if (this.socket.readyState !== this.socket.OPEN) {
      return Promise.reject(new AnsekaiError("network_error"));
    }

    return this.calls.send(call, (text) => this.socket.send(text));
  }

  ask(waitMs: number): Promise<void> {
    if (this.socket.readyState !== this.socket.OPEN) {
      return Promise.reject(new AnsekaiError("network_error"));
    }

    return this.calls.ask(waitMs, (text) => this.socket.send(text));
  }

  quietMs(): number {
    return this.calls.quietMs();
  }

  // A file takes a WebSocket of its own, so its bytes never wait in front of the calls on this one
  file(head: FileHead, body: Blob | null, move: FileMove): Promise<FileReply> {
    return moveFile(this.http, head, body, move);
  }

  private take(text: string) {
    const change = this.calls.take(text);

    if (change !== null) {
      this.events?.push(change);
    }
  }

  retire() {
    this.calls.whenDone(() => this.socket.close());
  }

  // A WebSocket still sends what waits in it before it closes, so every call may run
  close() {
    this.calls.fail();
    this.socket.close();
  }
}

// A browser can't add headers to a WebSocket, so the key goes in the address
export function openSocket(http: HttpOptions, module: string): Promise<Transport> {
  const query = new URLSearchParams({ key: http.gameKey, module });
  const began = performance.now();

  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${http.url.replace(/^http/, "ws")}/api/socket?${query}`);

    const timer = setTimeout(() => {
      socket.close();
      reject(new AnsekaiError("no_answer"));
    }, http.timeoutMs);

    const failed = () => {
      clearTimeout(timer);
      reject(new AnsekaiError("network_error"));
    };

    socket.addEventListener("error", failed, { once: true });
    socket.addEventListener(
      "open",
      () => {
        clearTimeout(timer);
        socket.removeEventListener("error", failed);
        resolve(answered(new SocketTransport(socket, http), began, http.timeoutMs));
      },
      { once: true },
    );
  });
}

// Is anybody heard on the connection of a file: a head that is none gets its answer before the server looks at a module, so it counts for no limit
export function askForFiles(http: HttpOptions): Promise<void> {
  const began = performance.now();

  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${http.url.replace(/^http/, "ws")}/api/socket/file`);
    const failed = (code: string) => {
      clearTimeout(timer);
      socket.close();
      reject(new AnsekaiError(code));
    };
    let timer = setTimeout(() => failed("no_answer"), http.timeoutMs);

    socket.addEventListener("error", () => failed("network_error"));
    socket.addEventListener("close", () => failed("network_error"));
    socket.addEventListener("message", () => {
      clearTimeout(timer);
      resolve();
      socket.close();
    });
    socket.addEventListener("open", () => {
      clearTimeout(timer);
      timer = setTimeout(() => failed("no_answer"), firstWait(began, http.timeoutMs));
      socket.send("[]");
    });
  });
}

// Nothing here waits without an end: the time of a call for the connection to open and for the first answer to a download, longer for bytes that are on their way
// One file on a WebSocket of its own: the head as text, the bytes of an upload in binary messages, then the answer and the bytes of a download
export function moveFile(http: HttpOptions, head: FileHead, body: Blob | null, move: FileMove): Promise<FileReply> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${http.url.replace(/^http/, "ws")}/api/socket/file`);
    const received: Uint8Array[] = [];
    let reply: Omit<FileReply, "bytes"> | null = null;
    let length = 0;
    let got = 0;
    let sent = 0;
    let done = false;
    let opened = false;

    // An upload that left whole may be a file already, before that the server has none. One without a byte needs its head there too
    const whole = () => opened && body !== null && sent === body.size && socket.bufferedAmount === 0;
    const broke = () => unanswered("network_error", `storage.${head.method}`, whole());

    socket.binaryType = "arraybuffer";

    const finish = (error: AnsekaiError | null) => {
      if (done) {
        return;
      }

      done = true;
      still();
      move.signal?.removeEventListener("abort", aborted);
      socket.close();

      if (error || !reply) {
        reject(error ?? broke());
        return;
      }

      const bytes = new Uint8Array(got);
      let at = 0;

      for (const piece of received) {
        bytes.set(piece, at);
        at += piece.length;
      }

      resolve({ ...reply, bytes });
    };

    const aborted = () => finish(new AnsekaiError("aborted"));
    const still = watchFile(
      () => `${opened} ${reply !== null} ${got} ${sent - socket.bufferedAmount}`,
      () => (!opened || (!body && !reply) ? http.timeoutMs : stillMs(body && !reply ? sent : pieceOfServer)),
      () => finish(unanswered("timeout", `storage.${head.method}`, whole())),
    );

    if (move.signal?.aborted) {
      aborted();
      return;
    }

    move.signal?.addEventListener("abort", aborted, { once: true });

    socket.addEventListener("message", (event) => {
      if (typeof event.data === "string") {
        let head: Omit<FileReply, "bytes"> & { length?: number };

        try {
          head = JSON.parse(event.data) as typeof head;
        } catch {
          finish(broke());
          return;
        }

        reply = { status: head.status, headers: head.headers ?? {}, body: head.body };
        length = head.length ?? 0;

        if (got >= length) {
          finish(null);
        }

        return;
      }

      const piece = new Uint8Array(event.data as ArrayBuffer);

      received.push(piece);
      got += piece.length;
      move.onProgress?.(got, length);

      if (reply && got >= length) {
        finish(null);
      }
    });

    socket.addEventListener("close", () => finish(reply && got >= length ? null : broke()));
    socket.addEventListener("error", () => finish(broke()));
    socket.addEventListener(
      "open",
      () => {
        socket.send(JSON.stringify(head));
        opened = true;

        if (!body) {
          return;
        }

        void (async () => {
          for await (const piece of pieces(body, filePiece)) {
            // A slow network fills the socket, the next piece waits for room
            while (socket.bufferedAmount > fileAhead && !done) {
              await new Promise((wait) => setTimeout(wait, 10));
            }

            if (done) {
              return;
            }

            socket.send(piece);
            sent += piece.length;
            move.onProgress?.(sent, body.size);
          }
        })().catch(() => finish(new AnsekaiError("read_failed")));
      },
      { once: true },
    );
  });
}
