import { AnsekaiError } from "./errors.js";
import type { HttpOptions } from "./http.js";
import type { Transport } from "./transport.js";

// What a bundler for the browser takes in place of link.ts (the browser field of package.json): a browser has no TCP or UDP of its own,
// the SDK reaches those modules over WebSocket or WebTransport, so this is never called there and no node: module gets into a bundle

export function openLink(_http: HttpOptions, _protocol: "tcp" | "udp", _module: string): Promise<Transport> {
  return Promise.reject(new AnsekaiError("wrong_connection"));
}

export function linkCipher(_encryption: string) {
  return false;
}

export function openSession(_http: HttpOptions, _protocol: "tcp" | "udp", _path: string, _body: Record<string, unknown>): Promise<Transport> {
  return Promise.reject(new AnsekaiError("wrong_connection"));
}
