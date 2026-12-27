# web-src: module index

## What this module is

`web-src` is the source of `@ansekai/web`, the JavaScript/TypeScript SDK of Ansekai. It lives in the repo `Ansekai-Web` under `SDKs/web`.

Some words first, because the rest uses them.

- **SDK**: a library you put inside your game so the game can talk to a server without hand-writing network code.
- **Ansekai**: the game backend. It gives a game player accounts, saved data, files, a shared live database, rooms for matches, server scripts and more.
- **Tsunagi**: the io_uring network engine under the Ansekai server. The SDK never sees it, only the server answers.
- **Kura**: the object store behind cloud files. The SDK only sees file ids and bytes.
- **Kumi**: the visual/Luau scripting of the server. Luau is a small scripting language.
- **main / node / home**: the main server of a network, another server of the same network, and the one server where one game lives for life (its home).
- **module**: one feature area of the server: `auth`, `data`, `cache`, `storage`, `realtime`, `plugins`, `rooms`. The SDK has one class for each.
- **plugin**: a Luau function on the server that a game can call by name.
- **room**: a live match that runs on a server.
- **link**: a TCP or UDP connection that speaks the **Self protocol**, Ansekai's own sealed (encrypted and authenticated) packet format. Only Node can open it. A browser has no raw TCP or UDP.
- **road**: the way one call travels: HTTP, WebSocket, WebTransport, TCP or UDP. The server tells the client which road each module wants through response headers.
- **lane**: the road slot of one module inside `Connection`.
- **world / sync**: the physics sync feature. In this SDK it shows up as the "synced objects" of a room (`Room.syncSpawn`, `syncMove`, `syncSample`).

In one sentence: you write `await client.auth.login(...)` and the SDK finds the right server, picks the best road, keeps the session, retries when the server is busy, and gives you the answer or an `AnsekaiError`.

## Where it sits in the system

```
your game (browser or Node)
        |  plain async calls
        v
   @ansekai/web  (this module)
        |  HTTP / WebSocket / WebTransport  (browser and Node)
        |  TCP / UDP Self protocol          (Node only)
        v
   Ansekai server (main or node)  ->  Tsunagi, databases, Kura
```

- **Who calls it**: game code, and the examples in `examples/` (`basic-site`, `open-world`, `fps`).
- **What it calls**: the Ansekai server HTTP API (`/api/players/...`, `/api/data/...`, `/api/rooms/...`, `/api/network/home`, and so on), `/api/socket`, `/api/webtransport` and the TCP/UDP ports from the session route. Outside the server it only uses what the platform gives: `fetch`, `WebSocket`, `WebTransport`, `localStorage`, and in Node `node:crypto`, `node:net`, `node:dgram`.
- It is a library, not a process: it has no threads of its own and no files of its own.

## File to part map

Part 1 is [part-1.md](./part-1.md), part 2 is [part-2.md](./part-2.md).

| File | What it holds | Link |
|---|---|---|
| `package.json` | npm name, version, exports, scripts, Node >= 22 | [part 1](./part-1.md#packagejson--npm-package-description) |
| `src/auth.ts` | sign in, sessions, a forgotten password, proving and changing the email, the one door `Auth.call` | [part 1](./part-1.md#srcauthts--sign-in-sessions-and-the-one-door-every-other-module-calls-through) |
| `src/cache.ts` | fast key/value cache of the game | [part 1](./part-1.md#srccachets--fast-keyvalue-cache-of-the-game) |
| `src/client.ts` | the `Ansekai` object, wires everything | [part 1](./part-1.md#srcclientts--the-ansekai-object-where-everything-is-wired) |
| `src/content.ts` | texts in many languages and remote config | [part 1](./part-1.md#srccontentts--texts-in-many-languages-and-remote-config) |
| `src/data.ts` | Player Data, private per-player store | [part 1](./part-1.md#srcdatats--player-data-private-per-player-keyvalue-store) |
| `src/errors.ts` | `AnsekaiError` and its messages | [part 1](./part-1.md#srcerrorsts--every-error-the-sdk-throws) |
| `src/files.ts` | `Storage`, cloud files | [part 1](./part-1.md#srcfilests--the-storage-module-cloud-files) |
| `src/http.ts` | HTTP request, home lookup, retries | [part 1](./part-1.md#srchttpts--http-plumbing-home-lookup-and-retries) |
| `src/index.ts` | public exports | [part 1](./part-1.md#srcindexts--public-exports) |
| `src/link-browser.ts` | empty stand-in of `link.ts` in browsers | [part 1](./part-1.md#srclink-browserts--empty-stand-in-for-linkts-in-browsers) |
| `src/link.ts` | Node-only Self protocol over TCP and UDP | [part 1](./part-1.md#srclinkts--node-only-self-protocol-over-tcp-and-udp) |
| `src/listeners.ts` | calling the listeners of the game, reading messages | [part 1](./part-1.md#srclistenersts--calling-the-code-of-the-game-reading-what-came) |
| `src/plugins.ts` | call server plugins | [part 1](./part-1.md#srcpluginsts--call-server-plugins) |
| `src/realtime.ts` | Realtime Database with subscriptions | [part 1](./part-1.md#srcrealtimets--realtime-database-values-the-whole-game-shares) |
| `src/rooms.ts` | matching, joining, `Room`, synced objects | [part 1](./part-1.md#srcroomsts--rooms-matching-joining-live-play-and-synced-objects) |
| `src/storage.ts` | where the session is saved | [part 1](./part-1.md#srcstoragets--where-the-session-is-saved-not-the-files-module) |
| `src/timeline.ts` | smooth drawing between snapshots | [part 1](./part-1.md#srctimelinets--smooth-drawing-between-snapshots) |
| `src/transport.ts` | `Call`, `Answer`, `Transport`, HTTP road, `Connection` | [part 2](./part-2.md#ansekaisdkswebsrctransportts--shared-types-http-road-and-the-per-module-connection) |
| `src/network.ts` | how long ago somebody was heard, on this network | [part 2](./part-2.md#ansekaisdkswebsrcnetworkts--how-long-ago-somebody-was-heard) |
| `src/websocket.ts` | WebSocket road and one-file sockets | [part 2](./part-2.md#ansekaisdkswebsrcwebsocketts--the-websocket-road-and-one-file-sockets) |
| `src/webtransport.ts` | WebTransport road for rooms, modules, files | [part 2](./part-2.md#ansekaisdkswebsrcwebtransportts--webtransport-for-rooms-modules-and-files) |
| `src/wire.ts` | binary format of rooms, `Vector3` | [part 2](./part-2.md#ansekaisdkswebsrcwirets--the-binary-format-of-rooms) |

Both parts also end with "Settings, constants and limits", "Things that bite" and "How to change it". The architecture view is in [ARCHITECTURE.md](../../../src/ARCHITECTURE.md).

## Key concepts

1. **Client object**: `new Ansekai({url, gameKey})` (or `createClient`) builds all modules and shares one `Connection`.
2. **Session**: after `auth.login` the token is saved through `SessionStorage` (`localStorage` in browsers, memory otherwise) and restored on the next start.
3. **`Auth.call`**: every module that needs a player goes through it. It adds the token and signs the player out everywhere when the server says `not_signed_in` or `token_expired`.
4. **Home**: the first HTTP call of every start asks `/api/network/home` at the address the game was given and remembers where the game lives, for a start that gets no answer. A 421 answer of that address or of the home moves it. Only `https` addresses count when the game was given one.
5. **Roads and lanes**: every lane starts on HTTP. Response headers (`X-Ansekai-Protocol`, `X-Ansekai-Browser`, `X-Ansekai-Lane`, `X-Ansekai-Files`) tell `Connection` to move a module to a better road. A failed move changes nothing.
6. **Busy server**: a 503 `busy` is retried up to 3 times with a random spread so a crowd does not return together.
7. **Rooms**: `match`/`join` give a ticket, then the room connects over a link (Node), WebTransport or WebSocket, in binary (`wire.ts`) or JSON.
8. **Timeline**: keeps a second of snapshots so drawing can run a little behind the server and look smooth.
9. **Errors**: everything thrown is an `AnsekaiError` with a code, a status and maybe `retryAfter`.

## Reading order for a newcomer

1. This README, then [ARCHITECTURE.md](../../../src/ARCHITECTURE.md) (the picture).
2. Part 1: "What this part is", "How it works", then `client.ts`, `errors.ts`, `storage.ts`, `auth.ts`.
3. Part 1: `http.ts`, then `data.ts`, `cache.ts`, `plugins.ts`, `content.ts`.
4. Part 2: `transport.ts` (`Connection`), then `websocket.ts`.
5. Part 1: `realtime.ts`, `files.ts`.
6. Part 1: `rooms.ts` and `timeline.ts`, with part 2 `wire.ts` and `webtransport.ts`.
7. Part 1: `link.ts` last (Node only, the hardest).
8. The tests in `test/` show every behavior as a small example.

Turkish version: [../../tr/web-src/README.md](../../tr/web-src/README.md).
