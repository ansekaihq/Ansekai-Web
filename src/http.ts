import { AnsekaiError, goesTwice } from "./errors.js";
import type { SessionStorage } from "./storage.js";
import type { LiveProtocol, Protocol } from "./transport.js";

export type HttpOptions = {
  url: string; // The server of the game, the home that holds it once it is known
  origin: string; // The address the game was given, any server of the network answers where the home is
  gameKey: string;
  timeoutMs: number;
  fetch: typeof globalThis.fetch;
  storage?: SessionStorage | undefined;
  located?: Promise<void> | undefined;
  asking?: Promise<void> | undefined; // The address the game was given is being asked again
  fixed?: boolean; // The server of one room, the calls stay on it and it names no home
};

const knownHomeWaitMs = 3000; // How long a start waits for the address the game was given when the device knows a home

const homeKey = (options: HttpOptions) => `ansekai.${options.gameKey}.home`;
const oldHomeKey = (options: HttpOptions) => `ansekai.home.${options.gameKey}`; // The note of older versions, it didn't say whose home it is

// The address of a server that an answer or the device names, null for one that doesn't count: only http and https without a user in it,
// and a game that was given an https address never goes on over plain http
export function serverAddress(options: HttpOptions, value: unknown): string | null {
  try {
    const address = new URL(value as string);
    const insecure = address.protocol === "http:" && new URL(options.origin, globalThis.location?.href).protocol !== "https:";

    if (typeof value !== "string" || address.username || address.password || (address.protocol !== "https:" && !insecure)) {
      return null;
    }

    return `${address.origin}${address.pathname}`.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

// Every game lives on one server for life, the SDK asks where at every start and remembers it on the device for a start that gets no answer
export function locate(options: HttpOptions): Promise<void> {
  options.located ??= ask(options);

  return options.located;
}

// What the address the game was given says replaces what the device remembers, without an answer the home that was known stays
async function ask(options: HttpOptions): Promise<void> {
  const known = options.url === options.origin ? await remembered(options) : options.url;
  let home = known ?? options.origin;

  try {
    const response = await options.fetch(`${options.origin}/api/network/home`, {
      headers: { "X-Ansekai-Key": options.gameKey },
      cache: "no-store",
      signal: AbortSignal.timeout(known ? Math.min(options.timeoutMs, knownHomeWaitMs) : options.timeoutMs),
    });
    const body = response.ok ? ((await response.json()) as { home?: unknown } | null) : null;

    // Empty is a server that holds the game itself, a server from before networks doesn't know the question
    home = response.status === 404 || body?.home === "" ? options.origin : (serverAddress(options, body?.home) ?? home);
  } catch {
    // It is down, the calls go to the home the device knows or stay on the address the game was given
  }

  options.url = home;

  if (home !== (known ?? options.origin)) {
    await remember(options);
  }
}

// The home the device knows, one that belongs to another address is dropped
async function remembered(options: HttpOptions): Promise<string | null> {
  const text = await options.storage?.get(homeKey(options));

  await options.storage?.remove(oldHomeKey(options));

  if (!text) {
    return null;
  }

  let note = null as { origin?: unknown; home?: unknown } | null;

  try {
    note = JSON.parse(text) as typeof note;
  } catch {
    // Not a note of the SDK
  }

  const home = note?.origin === options.origin ? serverAddress(options, note.home) : null;

  if (!home) {
    await options.storage?.remove(homeKey(options));
  }

  return home;
}

async function remember(options: HttpOptions): Promise<void> {
  if (options.url === options.origin) {
    await options.storage?.remove(homeKey(options));
  } else {
    await options.storage?.set(homeKey(options), JSON.stringify({ origin: options.origin, home: options.url }));
  }
}

// A server said that the game lives elsewhere, true when the call has another server to go to
// Only the address the game was given and the home it has now are asked where it lives, what any other server says doesn't count
export async function moveHome(options: HttpOptions, server: string, home: unknown): Promise<boolean> {
  if (options.fixed) {
    return false;
  }

  // The home changed while the call was on its way, it goes to the new one
  if (server !== options.url && server !== options.origin) {
    return true;
  }

  const address = serverAddress(options, home);

  if (!address) {
    return false;
  }

  options.url = address;
  await remember(options);

  return true;
}

// A home that doesn't answer may be a stale note, the address the game was given is asked again: true when the game lives elsewhere now
async function askAgain(options: HttpOptions, silent: string): Promise<boolean> {
  if (!options.fixed && options.url === silent && silent !== options.origin) {
    options.asking ??= ask(options).finally(() => {
      options.asking = undefined;
    });

    await options.asking;
  }

  return options.url !== silent;
}

const maxBusyTries = 3;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// What Node says about a connection that never opened, a browser tells no reason
const neverOpened = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"]);

// Why a fetch failed, unsure when the server may have run what it carried
export function fetchFailed(error: unknown, repeatable: boolean): AnsekaiError {
  const reason = (error as { cause?: { code?: string } } | null)?.cause?.code;
  const failure = new AnsekaiError(error instanceof DOMException && error.name === "TimeoutError" ? "timeout" : reason && !neverOpened.has(reason) && !repeatable ? "connection_lost" : "network_error");

  failure.unsure = !repeatable && !(reason && neverOpened.has(reason));

  return failure;
}

type RequestOptions = {
  method: "GET" | "POST";
  name?: string; // The method of a module it carries, like data.set
  token?: string | undefined;
  body?: unknown;
};

// The browser modes the server named, anything else it may name one day is skipped
export function browserModes(value: unknown): LiveProtocol[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  const modes = value.filter((mode): mode is LiveProtocol => mode === "webtransport" || mode === "websocket");

  return modes.length > 0 ? modes : undefined;
}

// Every call to the server goes through here, modules only know paths and bodies
export async function request<Result>(
  options: HttpOptions,
  path: string,
  call: RequestOptions,
  onProtocol?: (protocol: Protocol, browser: LiveProtocol[] | undefined) => void,
  onLane?: (lane: string) => void,
  onFiles?: (road: string) => void,
  retried = false,
  busyTries = 0,
): Promise<Result> {
  await locate(options);

  const server = options.url;
  const headers: Record<string, string> = { "X-Ansekai-Key": options.gameKey };

  if (call.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  if (call.token) {
    headers.Authorization = `Bearer ${call.token}`;
  }

  let response: Response;

  try {
    response = await options.fetch(`${server}${path}`, {
      method: call.method,
      headers,
      body: call.body === undefined ? null : JSON.stringify(call.body),
      signal: AbortSignal.timeout(options.timeoutMs),
    });
  } catch (error) {
    const failure = fetchFailed(error, call.method === "GET" || goesTwice(call.name ?? ""));

    // The next calls go where the game lives now, this one only when the silent server can't have run it
    if (!retried && (await askAgain(options, server)) && !failure.unsure) {
      return request(options, path, call, onProtocol, onLane, onFiles, true, busyTries);
    }

    throw failure;
  }

  const protocol = response.headers.get("X-Ansekai-Protocol");

  if (protocol === "websocket" || protocol === "webtransport" || protocol === "tcp" || protocol === "udp") {
    onProtocol?.(protocol, browserModes(response.headers.get("X-Ansekai-Browser")?.split(",")));
  }

  const lane = response.headers.get("X-Ansekai-Lane");

  if (lane) {
    onLane?.(lane);
  }

  // A call of storage says where the bytes of its files go
  const files = response.headers.get("X-Ansekai-Files");

  if (files) {
    onFiles?.(files);
  }

  const body = (await response.json().catch(() => null)) as { error?: string; retryAfter?: number; home?: unknown } | null;

  // The game lives on another server, the call goes there once
  if (response.status === 421 && !retried && (await moveHome(options, server, body?.home))) {
    return request(options, path, call, onProtocol, onLane, onFiles, true, busyTries);
  }

  const retryAfter = body?.retryAfter ?? Number(response.headers.get("Retry-After") ?? 0);

  // A full server didn't run the call, it goes again after the wait it named, spread so a crowd that was turned away together doesn't come back together
  if (response.status === 503 && body?.error === "busy" && busyTries < maxBusyTries) {
    await wait((retryAfter > 0 ? retryAfter : 1) * 1000 * (0.5 + Math.random()));

    return request(options, path, call, onProtocol, onLane, onFiles, retried, busyTries + 1);
  }

  if (!response.ok) {
    throw new AnsekaiError(body?.error ?? "server_error", response.status, retryAfter > 0 ? retryAfter : 0);
  }

  return body as Result;
}
