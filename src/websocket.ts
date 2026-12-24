import { AnsekaiError, unanswered } from "./errors.js";
import type { HttpOptions } from "./http.js";
import { readMessage } from "./listeners.js";
import { PendingCalls, pieces, type Answer, type Call, type FileHead, type FileMove, type FileReply, type LiveEvents, type Transport } from "./transport.js";

const filePiece = 16 * 1024; // The server takes messages up to this size
const fileAhead = 1024 * 1024; // Bytes that wait in the socket before the next piece goes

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
    this.calls = new PendingCalls(http.timeoutMs, () => {
      this.events?.lost();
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

  close() {
    this.calls.fail(this.socket.bufferedAmount);
    this.socket.close();
  }
}

// A browser can't add headers to a WebSocket, so the key goes in the address
export function openSocket(http: HttpOptions, module: string): Promise<Transport> {
  const query = new URLSearchParams({ key: http.gameKey, module });

  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${http.url.replace(/^http/, "ws")}/api/socket?${query}`);

    const timer = setTimeout(() => {
      socket.close();
      reject(new AnsekaiError("timeout"));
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
        resolve(new SocketTransport(socket, http));
      },
      { once: true },
    );
  });
}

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

    // An upload that left whole may be a file already, before that the server has none
    const broke = () => unanswered("network_error", `storage.${head.method}`, body !== null && sent === body.size && socket.bufferedAmount === 0);

    socket.binaryType = "arraybuffer";

    const finish = (error: AnsekaiError | null) => {
      if (done) {
        return;
      }

      done = true;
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
