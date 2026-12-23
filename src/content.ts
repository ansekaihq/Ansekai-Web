import { AnsekaiError } from "./errors.js";
import { locate, moveHome, type HttpOptions } from "./http.js";

type Bundle = {
  version: number;
  language: string;
  texts: Record<string, string>;
  config: Record<string, unknown>;
};

type Kept = { etag: string; bundle: Bundle };

// Texts in many languages and remote config that the panel publishes, a game reads them at start
// The device keeps the last version, a start with nothing new is one small request and a start offline uses what it kept
export class Content {
  private readonly http: HttpOptions;
  private bundle: Bundle | null = null;

  constructor(http: HttpOptions) {
    this.http = http;
  }

  // The language the texts are in, empty before the first load
  get language(): string {
    return this.bundle?.language ?? "";
  }

  // The live version that was loaded, 0 before the first load
  get version(): number {
    return this.bundle?.version ?? 0;
  }

  // Get the texts and config in a language, the one of the browser by default
  // Without a connection the version kept on the device stays, false means that the game has none and shows its own texts
  async load(language: string = globalThis.navigator?.language ?? ""): Promise<boolean> {
    const place = `ansekai.content.${this.http.gameKey}.${language}`;
    const kept = this.read(await this.http.storage?.get(place));

    if (kept) {
      this.bundle = kept.bundle;
    }

    try {
      const answer = await this.fetch(language, kept?.etag ?? "");

      if (answer) {
        this.bundle = answer.bundle;
        await this.http.storage?.set(place, JSON.stringify(answer));
      }
    } catch (error) {
      // Nothing published is no failure, the game keeps its own texts
      if (!(error instanceof AnsekaiError) || (error.code !== "network_error" && error.code !== "timeout" && error.code !== "no_content")) {
        throw error;
      }

      if (error.code === "no_content") {
        this.bundle = null;
        await this.http.storage?.remove(place);
      }
    }

    return this.bundle !== null;
  }

  // A text by its key, {name} in it takes the value of name in params
  // A key the version doesn't have gives the fallback, or the key itself so it shows on screen
  text(key: string, params: Record<string, string | number> = {}, fallback?: string): string {
    const text = this.bundle?.texts[key] ?? fallback ?? key;

    return text.replace(/\{(\w+)\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole));
  }

  // Does the version have this text
  has(key: string): boolean {
    return this.bundle !== null && key in this.bundle.texts;
  }

  // A value of remote config, the fallback when it is missing or of another type
  config<Value>(key: string, fallback: Value): Value {
    const value = this.bundle?.config[key];

    if (value === undefined || (fallback !== null && typeof value !== typeof fallback)) {
      return fallback;
    }

    return value as Value;
  }

  // Every text of the version, for a game that keeps them its own way
  get texts(): Readonly<Record<string, string>> {
    return this.bundle?.texts ?? {};
  }

  // Every value of remote config of the version
  get configs(): Readonly<Record<string, unknown>> {
    return this.bundle?.config ?? {};
  }

  private read(text: string | null | undefined): Kept | null {
    try {
      const kept = text ? (JSON.parse(text) as Kept) : null;

      return kept?.etag && kept.bundle?.texts ? kept : null;
    } catch {
      return null;
    }
  }

  // The new version, null when the server says the device already has it
  private async fetch(language: string, etag: string, retried = false): Promise<Kept | null> {
    await locate(this.http);

    const server = this.http.url;
    const headers: Record<string, string> = { "X-Ansekai-Key": this.http.gameKey };

    if (etag) {
      headers["If-None-Match"] = `"${etag}"`;
    }

    let response: Response;

    try {
      response = await this.http.fetch(`${server}/api/content?${new URLSearchParams({ language })}`, {
        headers,
        cache: "no-store",
        signal: AbortSignal.timeout(this.http.timeoutMs),
      });
    } catch (error) {
      throw new AnsekaiError(error instanceof DOMException && error.name === "TimeoutError" ? "timeout" : "network_error");
    }

    if (response.status === 304) {
      return null;
    }

    const body = (await response.json().catch(() => null)) as (Bundle & { error?: string; home?: unknown }) | null;

    // The game lives on another server, the call goes there once
    if (response.status === 421 && !retried && (await moveHome(this.http, server, body?.home))) {
      return this.fetch(language, etag, true);
    }

    if (!response.ok || !body) {
      throw new AnsekaiError(body?.error ?? "server_error", response.status);
    }

    return { etag: (response.headers.get("ETag") ?? "").replace(/^W\//, "").replaceAll('"', ""), bundle: body };
  }
}
