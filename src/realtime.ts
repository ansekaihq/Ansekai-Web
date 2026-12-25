import type { Auth } from "./auth.js";
import { AnsekaiError } from "./errors.js";
import { tell } from "./listeners.js";
import type { Connection, LiveListener } from "./transport.js";

export type RealtimeAccess = "public" | "players" | "shared" | "server";

export type RealtimeNode<Value = unknown> = {
  path: string;
  value: Value;
  version: number; // Goes up with every write
  updatedAt: string;
  access: RealtimeAccess;
};

export type RealtimeChange<Value = unknown> = {
  path: string;
  value: Value | null; // Null when the path was deleted
  deleted: boolean;
  revision: number;
};

type Listener = (change: RealtimeChange) => void;
type Check = { version?: number }; // Refuses the write if the path changed, zero means that it must not exist
type Page = { entries: RealtimeNode[]; next: string | null };
type Snapshot = Page & { revision: number };
type Missed = { revision: number; reset: boolean; changes: RealtimeChange[] };

// What the game hears a path with. Each one knows for itself what it heard of every path, a change can come twice and another listener starts with what is there now
type Watch = { listener: Listener; seen: Map<string, { revision: number; deleted: boolean }> };

const module = "realtime";
const pingMs = 20000;
const udpPingMs = 5000; // A lost change has no other way to show up, and a router forgets a quiet road
const firstRetryMs = 1000;
const lastRetryMs = 30000;
const steadyMs = 10000; // A connection that carried what the game hears for this long was a good one, the wait after it is short again

// Is the path the same as the watched one or under it, the empty path watches everything
function covers(watched: string, path: string) {
  return watched === "" || path === watched || path.startsWith(`${watched}/`);
}

// The Realtime Database module, values that a whole game shares
export class Realtime {
  private readonly connection: Connection;
  private readonly auth: Auth;
  private readonly watches = new Map<string, Set<Watch>>();
  private readonly known = new Map<string, number>(); // The revision up to which nothing of a watched path is missing, each path has its own
  private round = 0; // Goes up when everything stops, what was asked before says nothing about what is heard after
  private pinger: ReturnType<typeof setInterval> | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private retryMs = firstRetryMs;
  private workedAt: number | null = null; // When the first path of this connection was heard, null before that
  private pingEvery = 0;
  private connecting: Promise<void> | null = null;

  private readonly listener: LiveListener = {
    push: (text) => this.deliver(JSON.parse(text) as RealtimeChange),
    lost: () => this.reconnect(),
    moved: () => {
      this.startPing();
      void this.refresh().catch(() => this.reconnect());
    },
  };

  constructor(connection: Connection, auth: Auth) {
    this.connection = connection;
    this.auth = auth;

    // A sign in or sign out changes what this client is allowed to hear
    auth.onChange(() => {
      if (this.pinger) {
        void this.refresh().catch(() => this.reconnect());
      }
    });
  }

  // Read a value, null means that the path has none
  async get<Value = unknown>(path: string): Promise<RealtimeNode<Value> | null> {
    try {
      const answer = (await this.auth.call("realtime.get", { path }, false)) as { node: RealtimeNode<Value> };

      return answer.node;
    } catch (error) {
      if (error instanceof AnsekaiError && error.code === "path_not_found") {
        return null;
      }

      throw error;
    }
  }

  // Read the values at and under a path, next says where the following page starts
  async list(path = "", options: { after?: string; limit?: number } = {}): Promise<Page> {
    return (await this.auth.call("realtime.list", { path, ...options }, false)) as Page;
  }

  // Save a value, only a shared path takes this from a client
  async set<Value = unknown>(path: string, value: Value, options: Check = {}): Promise<RealtimeNode<Value>> {
    const answer = (await this.auth.call("realtime.set", { path, value, ...options })) as { node: RealtimeNode<Value> };

    return answer.node;
  }

  // Delete a value, it throws path_not_found if it isn't there
  async delete(path: string, options: Check = {}): Promise<void> {
    await this.auth.call("realtime.delete", { path, ...options });
  }

  // Hear what is there now and every change at and under a path, the result stops it
  subscribe<Value = unknown>(path: string, listener: (change: RealtimeChange<Value>) => void): () => void {
    const watches = this.watches.get(path) ?? new Set<Watch>();
    const added: Watch = { listener: listener as Listener, seen: new Map() };

    watches.add(added);
    this.watches.set(path, watches);

    void this.start(path);

    return () => {
      watches.delete(added);

      if (watches.size === 0 && this.watches.get(path) === watches) {
        this.watches.delete(path);
        this.known.delete(path);
        this.forget(path);
      }
    };
  }

  // Stop everything, the connection goes with it
  close() {
    this.watches.clear();
    this.stop();
  }

  private async start(path: string) {
    const { round } = this;

    try {
      await this.connect();
      await this.watch(path, round);
    } catch {
      if (round === this.round) {
        this.reconnect();
      }
    }
  }

  private connect(): Promise<void> {
    if (this.connecting) {
      return this.connecting;
    }

    const { round } = this;
    const connecting = this.connection
      .live(module, this.listener)
      .then((opened) => {
        if (round === this.round) {
          // Another path on the connection that is there says nothing about how long that one works
          if (opened) {
            this.workedAt = null;
          }

          this.startPing();
        }
      })
      .finally(() => {
        if (this.connecting === connecting) {
          this.connecting = null;
        }
      });

    this.connecting = connecting;

    return connecting;
  }

  // How often depends on the road, which may be another one after a while
  private startPing() {
    const every = this.connection.protocolOf(module) === "udp" ? udpPingMs : pingMs;

    if (this.pinger && this.pingEvery === every) {
      return;
    }

    if (this.pinger) {
      clearInterval(this.pinger);
    }

    this.pingEvery = every;
    this.pinger = setInterval(() => void this.ping(), every);

    // A quiet subscription must not keep Node alive by itself
    (this.pinger as { unref?: () => void }).unref?.();
  }

  // Keeps the player status fresh on the server, and shows changes that a lost packet took away
  private async ping() {
    const { round } = this;
    const known = [...this.known.values()];

    try {
      const { revision } = (await this.auth.call("realtime.ping", {}, false)) as { revision: number };

      if (round !== this.round) {
        return;
      }

      // A game that started again counts from the beginning, what was heard before says nothing about it
      if (known.some((heard) => heard > revision)) {
        for (const watch of [...this.watches.values()].flatMap((watches) => [...watches])) {
          watch.seen.clear();
        }

        await this.refresh();
        return;
      }

      // A path that was asked for later knows more than an older one may have missed, the oldest counts
      const oldest = Math.min(revision, ...known);

      if (oldest !== revision) {
        await this.catchUp(oldest);
      }
    } catch (error) {
      // A refusal comes from a server that works, only silence means that the road is gone
      if (round === this.round && error instanceof AnsekaiError && (error.code === "timeout" || error.code === "network_error")) {
        this.connection.drop(module);
      }
    }
  }

  private async catchUp(since: number) {
    const { round } = this;
    const missed = (await this.auth.call("realtime.sync", { since }, false)) as Missed;

    if (round !== this.round) {
      return;
    }

    if (missed.reset) {
      await this.refresh();
      return;
    }

    for (const change of missed.changes) {
      this.deliver(change);
    }

    for (const [path, heard] of this.known) {
      this.known.set(path, Math.max(heard, missed.revision));
    }
  }

  // Tell the server every listen again and show what changed in between
  private async refresh() {
    const { round } = this;

    for (const path of [...this.watches.keys()]) {
      await this.watch(path, round);
    }
  }

  private async watch(path: string, round: number) {
    const over = () => round !== this.round || !this.watches.has(path);

    // The game stopped it before the connection was there
    if (over()) {
      return;
    }

    let page = (await this.auth.call("realtime.subscribe", { path }, false)) as Snapshot;
    const { revision } = page;
    const present = new Set<string>();

    this.workedAt ??= performance.now();

    for (;;) {
      if (over()) {
        return;
      }

      for (const node of page.entries) {
        present.add(node.path);
        this.deliver({ path: node.path, value: node.value, deleted: false, revision: node.version });
      }

      if (!page.next) {
        break;
      }

      page = { ...(await this.list(path, { after: page.next })), revision };
    }

    // What a listener knew and the server doesn't have anymore was deleted while it was away
    const gone = new Set<string>();

    for (const watch of [...this.watches.values()].flatMap((watches) => [...watches])) {
      for (const [known, seen] of watch.seen) {
        if (!seen.deleted && covers(path, known) && !present.has(known)) {
          gone.add(known);
        }
      }
    }

    for (const known of gone) {
      this.deliver({ path: known, value: null, deleted: true, revision });
    }

    this.known.set(path, revision);
  }

  private deliver(change: RealtimeChange) {
    for (const [path, watches] of [...this.watches]) {
      for (const watch of covers(path, change.path) ? [...watches] : []) {
        // A listener that stopped while another one heard this hears nothing more
        if (watches.has(watch) && (watch.seen.get(change.path)?.revision ?? 0) < change.revision) {
          watch.seen.set(change.path, { revision: change.revision, deleted: change.deleted });
          tell([watch.listener], change);
        }
      }
    }
  }

  private forget(path: string) {
    if (this.watches.size === 0) {
      this.stop();
      return;
    }

    void this.auth.call("realtime.unsubscribe", { path }, false).catch(() => {});
  }

  private stop() {
    this.round++;
    this.connecting = null;
    this.known.clear();

    if (this.pinger) {
      clearInterval(this.pinger);
      this.pinger = null;
    }

    if (this.retry) {
      clearTimeout(this.retry);
      this.retry = null;
    }

    this.connection.release(module);
  }

  // Waits longer every time, a server that comes back isn't hit by all clients at once and one that lets each connection go isn't asked without an end
  // Only a connection that worked for a while starts the wait over
  private reconnect() {
    if (this.retry || this.watches.size === 0) {
      return;
    }

    if (this.workedAt !== null && performance.now() - this.workedAt >= steadyMs) {
      this.retryMs = firstRetryMs;
    }

    this.workedAt = null;

    const wait = this.retryMs * (0.5 + Math.random() / 2);

    this.retryMs = Math.min(this.retryMs * 2, lastRetryMs);

    this.retry = setTimeout(() => {
      const { round } = this;

      this.retry = null;

      void this.connect()
        .then(() => (round === this.round ? this.refresh() : undefined))
        .catch(() => {
          if (round === this.round) {
            this.reconnect();
          }
        });
    }, wait);

    (this.retry as { unref?: () => void }).unref?.();
  }
}
