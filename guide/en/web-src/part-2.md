# web-src — part 2: transport, websocket, webtransport, wire

## What this part is

This part is the "roads" layer of the Ansekai web SDK (the TypeScript package in `SDKs/web`, repo Ansekai-Web). Ansekai is the game backend. A game talks to it through *modules* (small named features of the backend: `auth`, `data`, `realtime`, `plugins`, `storage`, `cache`, ...). The same call, like `auth.login`, can travel on different *roads* (protocols): plain HTTP, a WebSocket, or WebTransport (QUIC in the browser). TCP and UDP also exist as names, but a browser cannot open them, so a browser uses a WebSocket or WebTransport in their place.

The five files here are:

- `transport.ts`: the shared types (`Call`, `Answer`, `Transport`), the HTTP road, and the `Connection` class. `Connection` decides, per module, which road is in use and moves a module to another road when the server asks.
- `network.ts`: how long ago somebody was heard, and when the network of the device changed.
- `websocket.ts`: the WebSocket road for module calls, and a separate WebSocket used to move one file.
- `webtransport.ts`: the WebTransport road. It has two jobs: a low-level pipe for rooms (a *room* is a live multiplayer space on the server), and a module road like the WebSocket one, plus file moves on their own streams.
- `wire.ts`: the binary format that rooms speak (`WireWriter`, `WireReader`, `Vector3`, packet type numbers). It is the same format the server uses.

Two project words you will see. A *lane* is the "road slot" of one module inside `Connection` (each module has its own lane, and a plugin can name an extra lane of its own). A *Transport* is an object that can send a `Call` and give back an `Answer`. Tsunagi is the io_uring network engine of the server and Kura is the object store behind file storage; the SDK only sees them as the server's answers.

## How it works from start to finish

```
game code (client.ts modules: auth, data, realtime, files ...)
        |
        v
Connection.send(call)                       transport.ts
        |  picks lane = call.lane or module name
        |  waits for a running move (lane.moving)
        v
lane.active.send(call)  ----- one of -----+
   httpTransport  (starts here, always)   |
   SocketTransport   (websocket.ts)       |
   ModuleTransport   (webtransport.ts)    |
        |
        v
Answer { body, protocol?, browser?, lane?, files? }
        |
        v
Connection.follow(...)  -> if the server wants another road,
                           open it in the background (openFirst)
                           and replace lane.active when it is ready
```

Step by step:

1. Every lane starts on HTTP (`lane()` creates it with `wanted: "http"`).
2. A call goes out. The server's answer may carry hints: `protocol` (the road this module wants), `browser` (which live roads a browser may use when the wish was TCP or UDP), `lane` (a road name of its own) and `files` (where file bytes go).
3. `Connection.send` hands those hints to `follow`. If the wish differs from the active road, `follow` computes the list of roads this client can reach (`roads`) and tries them in order (`openFirst`). While it opens, `lane.moving` holds a promise, later calls to that lane wait 250 ms for it and then take the road there is. What failed rests for a minute.
4. When the new transport is ready, `replace` swaps it in, closes the old one (unless it is the shared HTTP transport) and wires the live events (`listen`).
5. A failed move changes nothing: the old road keeps working.
6. If the server refuses a call with the code `wrong_connection`, the call is sent once more after the move finishes.

Rooms and WebTransport: `rooms.ts` calls `openWebTransport` to get a `WebTransportPipe`. It writes packets built by `WireWriter` and reads packets with `WireReader`. Packets that must arrive go on one bidirectional stream (each with a QUIC varint length in front); small, loss-tolerant ones go as datagrams.

Files: `files.ts` asks `Connection.transportOf("storage")` and `fileRoadOf("storage")`, then calls `file()` on the transport or `moveFile` from `websocket.ts`, or `openModules` from `webtransport.ts`.

## Files

### `Ansekai/SDKs/web/src/transport.ts` — shared types, HTTP road, and the per-module `Connection`

This is the center of the layer. It imports `AnsekaiError` (the error class of the SDK) from `errors.ts`, and `browserModes`, `request` and `HttpOptions` from `http.ts`.

#### `type Protocol`
One of `"http" | "websocket" | "webtransport" | "tcp" | "udp"`. The road names. Used everywhere (client, files, rooms).

#### `type LiveProtocol`
`Protocol` without `"http"`: the roads that stay open and can hear server changes.

#### `type Call`
What a module asks for. Fields: `method` (like `auth.login`), `params` (an object, optional), `token` (player token, optional), `lane` (a road name of its own, for example a plugin with its own settings), `onLane` (a callback that hears which lane the server named for this call, or `null`). Every road carries the same `Call`.

#### `type Answer`
What a road gives back. `body` (the data), and optional hints: `protocol` (set when this road is the wrong one), `browser` (the order of live roads a browser should try when the module wants TCP or UDP), `lane`, `files` (a `FileRoad`).

#### `type FileRoad`
`"http" | "websocket" | "webtransport"`: where the bytes of files go. The server picks it from the connection of the storage module; the panel can name another one.

#### `fileRoad(value)` (private function)
Checks an unknown value (from JSON or a header) and returns it if it is one of the three file roads, else `undefined`. Called by `toAnswer`, `httpTransport.send` and `Connection.setFileRoad`. Protects against garbage from the server.

#### `type LiveEvents`
What an open connection tells its owner: `push(text)` (a JSON text event), `pushBytes?(bytes)` (a binary room packet), `lost(silent?)` (the connection died, `silent` when a call waited its whole time on one that worked a moment before and nothing was heard). In this part, only `push` and `lost` are used by the WebSocket and WebTransport transports. `pushBytes` is declared for the TCP/UDP link (other files); it is not used here.

#### `type FileHead`
The first message of a file move. Either an `upload` (with `key`, optional `token`, `size`, and optional `name`, `access`, `folder`, `id`, `contentType`) or a `download` (`key`, `token`, `id`, optional `offset` and `length` for a range).

#### `type FileReply`
What the server says about a file: `status`, `headers`, `body`, and `bytes` (the downloaded bytes, empty for an upload).

#### `type FileMove`
Options of a file move: `signal` (an `AbortSignal` to cancel) and `onProgress(done, total)`.

#### `type Transport`
The contract of a road. `protocol` (read-only), `send(call)` returning a promise of an `Answer`, `close()`. Optional parts: `file()` (WebSocket and WebTransport only: each file on a road of its own), `listen(events)` (only a connection that can hear changes), `sendBytes(data)` (only TCP and UDP, for rooms in the binary format).
`retire()` closes it once the calls on it have their answers, `stale()` says that the server may have forgotten it.

#### `toAnswer(text)`
Turns the JSON text a live connection received into an `Answer`. The text has `status`, `body` and optional `protocol`, `browser`, `lane`, `files`. If `status >= 400` it throws an `AnsekaiError` built from `body.error` (default `"server_error"`), the status and `body.retryAfter` (default 0), and copies `protocol`, `browser` and `lane` onto the error so `Connection` can still follow the hint. Otherwise it returns the answer with only the hints that exist. Callers: `SocketTransport.take`, `ModuleTransport.take`, and `link.ts`. It throws if the text is not valid JSON.

#### `class PendingCalls`
The calls that wait for their answers on a connection of JSON messages, used by the WebSocket and WebTransport.
- `send(call, write)`: gives the call an id, writes it and waits, `call.waitMs` when it has one. The timeout rejects with `unanswered("timeout")`; when nothing at all was heard since the call left, `silent(lately)` runs: the connection is gone without a word. `lately` is false when it was quiet for more than 40 s before the call: it was forgotten, like after a sleep of the device, and a new one works at once.
- `take(text)`: an answer goes to its call, a change comes back as it is.
- `fail(unsent = 0)`: the connection ended. `unsent` bytes of it never left, a call among them gives `network_error`, a write that left `connection_lost`.
- `ask(waitMs, write)`: sends `[]`. That is no call, every server says so before it looks at a module and counts it for no limit; its answer names no call and is taken under the id 0. Any answer resolves.
- `heard()`, `quietMs()`: the server was heard, how long ago that was. The bytes of files count too. `moving` is how many files move now.
- `file()`: a file moves on the connection too, the result says that it ended.

#### `answered(transport, began, timeoutMs)`, `firstWait(began, timeoutMs)`
The first question on a connection that just opened, every opener ends with it (`Transport.ask`). Without an answer the connection is closed and `no_answer` is thrown: a network that swallows its packets, or a proxy that opens a WebSocket and forwards nothing, would swallow the first write too, and nobody could say whether it ran. The wait is 3 times what opening took, at least 2 and at most 5 seconds.

#### `class Rests`
The connections that failed lately and until when each rests, by protocol: a minute, `silent(road, worked)` twice as long each time one falls silent soon after it opened, up to 15 minutes, and a minute again after one that worked for five. However many calls waited on a connection, `Connection` counts its silence once. `Connection.blocked` holds what the network swallows, for every module and with a host for a room on another server, `Lane.rests` what fell silent under a call of one module or what the server refused to it.

#### `watchFile(state, stillMs, stop)`, `stillMs(bytes)`
Ends a file whose connection is gone without a word. `state` is how far it is, any change counts. It may stand still for two minutes, a phone may lose its network for a while and its connection survives that, and for the time the bytes on the way need at 2 KB a second: up to 1 MB may wait in a slow system after the last byte was given to it, and a message of a WebSocket is only seen once it is whole. A page that slept or was in the background looks late, that starts the time over.

#### `class Replies`
The calls to a room that wait for their replies, used by all its pipes over a WebSocket and WebTransport. Each has an id and ends with `timeout` after its time.
- `whenDone(left)`: runs `left` once no call waits and no file moves.

#### `type Route` and the `routes` table (constants)
Maps a method name to an HTTP path and verb. All are `POST` except `auth.me` (`GET`). Methods:
- auth: `register`, `login`, `guest`, `google`, `upgrade`, `forgot`, `reset`, `verify`, `email`, `confirm`, `logout`, `me` (under `/api/players/...`)
- data: `get`, `list`, `set`, `delete`, `increment` (`/api/data/...`)
- realtime: `get`, `list`, `set`, `delete`, `sync` (`/api/realtime/...`)
- plugins: `call` (`/api/plugins/call`)
- storage: `info`, `list`, `url`, `update`, `delete` (`/api/storage/...`). Note: no upload or download here, files go through `files.ts`.
- cache: `get`, `set`, `delete`, `increment` (`/api/cache/...`)

A method that is not in this table fails with `unknown_method` on HTTP.

#### `httpTransport(options)`
Builds the HTTP `Transport` (`protocol: "http"`, `close` does nothing). Its `send` looks up the route (throws `AnsekaiError("unknown_method")` if missing), calls `request` from `http.ts` with the token and the params (`{}` if none; for `GET` no body), and passes three callbacks that capture the hints from response headers: protocol and browser modes, lane, and files. It returns `{ body, ...hints }`. If `request` throws an `AnsekaiError`, the hints seen so far are copied onto the error before rethrowing, so a refused call can still move the module. Called once by `client.ts` (`new Connection(httpTransport(http), ...)`).

#### `type Opener`
`(protocol, module) => Promise<Transport>`. A function given by the client that opens a live road. In `client.ts` it maps `websocket` to `openSocket`, `webtransport` to `openModules`, and `tcp`/`udp` to `openLink` from `link.js` (Node only, loaded on demand).

#### `type LiveListener`
What a module that needs live changes (realtime) wants to hear: `push(text)`, `lost()` (the connection is gone, calls are back on HTTP), `moved()` (another connection took over, so the server does not know the listens on it and the module must listen again).

#### `type Lane` (private)
State of one lane: `active` (the transport in use), `wanted` (the protocol the server wants), `browser` (what the server said a browser may use for TCP or UDP), `moving` (a promise while a move runs, else null), `movingSince`, `rests` (what fell silent under a call of it or what it can't have), `listener`.
`opening` is the connection a live module asked for while it is on its way.

#### `class Connection`
One per client. Holds `http` (the shared HTTP transport), `open` (the opener), `reachable` (the live roads this client can reach; a browser passes only what it can really open), a map of `lanes`, and a map `fileRoads` (module name to `FileRoad`).

- `constructor(http, open, reachable)`: stores them. Built in `client.ts`; `reachable` in `client.ts` has `websocket` if the global `WebSocket` exists, adds `webtransport` if `webTransportAvailable()`, and adds `tcp` and `udp` only when running in Node.
- `protocolOf(module)`: the protocol the module's calls use now.
- `preferredProtocolOf(module)`: the protocol the server asked for (`wanted`), even if this client could not move there.
- `send(call, again = false)`: the main entry. The module name is the part of `method` before the first dot; the lane key is `call.lane ?? module`. It waits for `lane.moving` with `soon`, 250 ms after the move began at most. A write on a connection that was quiet for more than `restedMs` waits for the answer to a question first (`ask`, `askAgainMs`), and without one the lane drops it and HTTP takes the write. Then it remembers the road used, sends. On success: stores `answer.files` for the module, calls `call.onLane(answer.lane ?? null)`, and calls `follow` on the lane the server named (or the module lane) with the wished protocol (`answer.protocol ?? used`). On an `AnsekaiError` with `status !== 0` (the server did answer, so it knows the road; status 0 means the network failed) it also follows the error's hints. If the code is `wrong_connection` and this is the first try, it waits for the move and, if the road really changed, sends the same call once more with `lane: error.lane`. Then it throws the original error. Side effects: may open sockets in the background.
- `transportOf(module)`: waits for a running move, then returns the active transport. Used by `files.ts`.
- `hint(module, protocol, browser?)`: lets another path (bytes of a file over HTTP) tell where the module wants to be; just calls `follow`.
- `fileRoadOf(module)`: the known file road, `undefined` until a call of that module answered.
- `setFileRoad(module, road)`: stores a file road from a header string; ignores invalid values.
- `live(module, listener)`: puts a module on a road that can hear changes (used by `realtime.ts`). It sets the listener, waits for a move, returns at once if the active road already has `listen`. Else it builds the road list: from the wish if it is not HTTP, otherwise WebSocket if reachable. If the list is empty it throws `AnsekaiError("live_connection_needed")`. Then it opens the first road that works and replaces the lane. It stays until `release`.
- `release(module)`: clears the listener and goes back to HTTP. A connection that is still opening for `live` is closed when it comes.
- `drop(module)`: used by realtime when a connection stopped answering. Goes back to HTTP and tells the listener `lost()`.
- `lane(module)` (private): get or create the lane (starts on HTTP).
- `rests(module, road, host?)`: does a connection rest, for this module or on this network.
- `failed(module, road, error, there?, host?)`: why one failed. `no_answer` is the network, no module will have it for a minute. Anything else is about this module alone: a limit, a key exchange, or the `error` event of a WebSocket, which tells no reason. `there` says that the server answered a moment ago; without it a server that wasn't reached says nothing about its connections.
- `roads(lane, protocol, needed?)` (private): the ordered list of roads to try. If the wished protocol is reachable it is first; if the wish is TCP or UDP, the `browser` list from the server follows, in Node the WebSocket when it named none; if the wish is `webtransport`, WebSocket is appended as a fallback. Duplicates removed, and only reachable roads stay. What rests is left out, with `needed` it goes to the end: a call with no other way still tries it.
- `openFirst(lane, roads, module, there)` (private): tries each road with `open`; the first that opens wins; a failure moves on to the next and is told to `failed`. The road in use stays when its turn comes. A road that opens after `close()` is closed again. If all fail, throws the last error (or `network_error` if the list had nothing reachable).
- `follow(lane, module, protocol, browser?, refused?)` (private; `refused` is the road the module just didn't take a call on, it needs another one then): records `wanted` and `browser`. Returns if already on that protocol or a move is running. If the wish is HTTP, goes back to HTTP only when nobody listens (HTTP cannot hear changes, so a live module stays where it is). Otherwise computes `roads`; returns if none, or if already on the best one. Else starts the move: `lane.moving` is the promise of `openFirst`, then `replace`, then `listener.moved()`; any failure is swallowed (the current road keeps working) and `moving` is cleared at the end.
- `replace(lane, transport)` (private): swaps `lane.active`. If the old one is not the shared HTTP transport, detaches its events and closes it. Then attaches events to the new one: `push` goes to the listener, and `lost` (only if that transport is still active) drops the lane back to HTTP and tells the listener.
- `close()`: removes all listeners, puts every lane back on HTTP and closes the live transports at once.
- A `send` never uses a transport that is `stale`, the lane is dropped first. `live` opens one connection at a time (`lane.opening`), a module that let go and came back meanwhile takes the one on its way; one that let go for good gets `aborted`.
- `replace` retires the old transport instead of closing it: the calls on it may have run already and still get their answers.

#### `pieces(body, size)`
An async generator that reads a `Blob` a piece at a time (`size` bytes each) so a big file never sits whole in memory. Yields `Uint8Array`. Used by `moveFile` (16 KiB pieces) and `ModuleTransport.file` (64 KiB pieces).

#### `fileError(reply)`
Returns `null` if `reply.status < 400`, else an `AnsekaiError` built from `body.error` (default `"server_error"`), the status and `retryAfter`. A missing body counts as `{}`. Used by `files.ts`.

### `Ansekai/SDKs/web/src/network.ts` — how long ago somebody was heard

#### `class Quiet`
`heard()` notes the moment, `ms()` says how long ago it was, `Infinity` before the first time. It looks at the clock that never jumps and at the one on the wall, because the first stands still on some devices that sleep, and the longer time counts. A change of the network forgets it: `offline`, `online`, and a `change` of `navigator.connection` to another `type`. That event also tells every new guess of the speed, which is the same network. Node tells nothing. Used by `PendingCalls` and `Storage`.

### `Ansekai/SDKs/web/src/websocket.ts` — the WebSocket road and one-file sockets

Constants at the top: `filePiece` = 16 KiB (the server takes messages up to this size) and `fileAhead` = 1 MiB (bytes allowed to wait in the socket before the next piece is sent).

#### `class SocketTransport` (private, implements `Transport`)
One open WebSocket for a module. Every call and every change is one JSON text. TLS of the server protects it. Fields: the socket, the `HttpOptions`, `calls` (a `PendingCalls`) and `events`.

- `constructor(socket, http)`: listens to `message` (calls `take`) and `close` (the waiting calls fail, then `events.lost()`). A connection that kept silent under a call is lost too, the browser may notice that only minutes later.
- `listen(events)`: sets or clears the events receiver. Called by `Connection.replace`.
- `send(call)`: rejects with `network_error` if the socket is not open. Otherwise `calls.send`. A call that timed out may still be answered later; the answer is ignored because the id is gone.
- `file(head, body, move)`: does not use this socket; calls `moveFile` so file bytes never wait in front of other calls.
- `take(text)` (private): `calls.take`, a change goes to `events`. A message that can not be read is dropped (`readMessage`).
- `retire()`: closes the socket once no call waits.
- `close()`: fails the waiting calls, closes the socket. A WebSocket still sends what waits in it before it closes, so a write among them is `unsure`; `bufferedAmount` only tells what never left when the connection broke by itself.

#### `openSocket(http, module)`
Opens a WebSocket to `<url with http replaced by ws>/api/socket?key=<gameKey>&module=<module>`. A browser cannot add headers to a WebSocket, so the game key goes in the address. Returns a promise of a `SocketTransport` the server answered on (`answered`). It rejects with `no_answer` (and closes the socket) after `http.timeoutMs`, or with `network_error` on an `error` event. Called by `client.ts` as the opener of the `websocket` road.

#### `askForFiles(http)`
Is anybody heard on the connection of a file: opens `/api/socket/file` and sends `[]`, a head that is none, which the server answers before it looks at a module. Resolves with any answer, `no_answer` otherwise. Used by `files.ts`.

#### `moveFile(http, head, body, move)`
Moves one file on a WebSocket of its own at `<ws url>/api/socket/file`. Protocol: after open, send the head as JSON text, then (for an upload) the bytes as binary messages. The server answers with a JSON text (`status`, `headers`, `body`, `length`), then (for a download) binary messages with the bytes. It finishes when the head is in and the received bytes reach `length`. Details:
- `binaryType` is `arraybuffer`.
- A head that is not JSON fails with `network_error`.
- `finish(error)` runs once: removes the abort listener, closes the socket, then rejects with the error or with `network_error` if there was no reply, otherwise joins the received pieces into one `Uint8Array` and resolves `{...reply, bytes}`.
- It never waits without an end: `http.timeoutMs` for the socket to open and for the first answer to a download, `stillMs` for everything after that. An upload that left whole ends `unsure` then.
- Abort: if `move.signal` is already aborted it fails with `aborted` at once; otherwise it listens for abort.
- Upload loop: reads the Blob with `pieces(body, filePiece)`; before each piece it waits (10 ms steps) while `socket.bufferedAmount > fileAhead`, so a slow network does not fill memory; stops if done; reports `onProgress(sent, body.size)`. A read error becomes `read_failed`.
- Download: each binary message adds to `received` and calls `onProgress(got, length)`.
- A `close` before everything arrived gives `network_error`; an `error` event also gives `network_error`.
Called by `SocketTransport.file` and by `files.ts` directly (as a fallback). It does not use the lane or token machinery; the token is inside `head`.
- `broke()` tells two ends of an upload apart: once every byte left the socket the server may have the file (`connection_lost`, `unsure`), before that it has none (`network_error`).

### `Ansekai/SDKs/web/src/webtransport.ts` — WebTransport for rooms, modules and files

The header comment: rooms use one stream for what must arrive and datagrams for the state and the pings; a packet on the stream starts with its length as a QUIC varint.

#### `maxDatagram` (constant)
1000 bytes. A room packet bigger than this goes on the stream instead of as a datagram.

#### `type WebTransportInfo`
`{ port, certificateHash }`. Where the server takes WebTransport, and the SHA-256 hash (hex) of its certificate if a browser can pin it, else `null`.

#### `type WebTransportEvents`
What the room pipe tells its owner: `packet(bytes)` (any packet that is not a reply) and `lost()`.

#### `type Waiting` (private)
A room call waiting for its reply: `resolve(body)`, `reject(error)`.

#### `type WebTransportPipe`
What `openWebTransport` returns: `say(type, data?)` (a call with a reply), `input(data)` (player input), `raw(bytes)` (moves of synced objects, as datagrams), `pong(time)`, `ack(seq)`, `close()`.

#### `webTransportAvailable()`
True if the browser has the global `WebTransport`. Called by `client.ts`, `files.ts` and `rooms.ts`.

#### `quicVarint(value)`
Encodes a length as a QUIC variable-length integer: under 0x40 one byte; under 0x4000 two bytes with the top bits `01`; otherwise four bytes with the top bits `10`. It does not support the 8-byte form, so lengths of 2^30 or more are not valid (unclear: no guard against it).

#### `concat(first, second)`
Joins two byte arrays into a new one.

#### `hexBytes(hex)`
Turns a hex string into bytes (two characters per byte). No validation: bad hex gives `NaN` bytes that become 0.

#### `connect(url, info, timeoutMs)`
Creates a `WebTransport` session. If `info.certificateHash` is set, it passes `serverCertificateHashes` with algorithm `sha-256` so the browser trusts that certificate; otherwise default trust. It races `transport.ready` against a timer. On failure it closes the session and throws `AnsekaiError("no_answer")` after the time or `network_error`. The timer is cleared in `finally`. Called by `openWebTransport` and `openModules`.

#### `readPackets(readable, take)`
Reads a stream of bytes that may be cut anywhere and cuts it into packets. Each packet is `varint length + payload`. The first byte of the varint gives its size (`1 << (first >> 6)`: 1, 2, 4 or 8 bytes); the length is read big-endian from the rest (the top two bits are masked). When enough bytes exist, `take(payload)` is called and the buffer advances. `take` runs through `readMessage`, a packet that can not be read is dropped alone. Returns when the stream ends or throws (the session ended; the catch is silent), and when a length is above `maxMessage` (16 MiB). The caller turns the end into `lost`. Edge: the 8-byte form is read (arithmetic uses multiplication to avoid 32-bit overflow), but it is never written by this SDK. The buffer is rebuilt with `concat` on every chunk, so very large packets in tiny chunks cost copying.

#### `openWebTransport(url, info, events, timeoutMs, callMs?)`
Opens a session for a room and returns a `WebTransportPipe`. Steps: `connect`, create one bidirectional stream (for what must arrive) and a datagram writer. Inside:
- `open` flag and `lost()`: runs once; rejects all waiting calls with `network_error`, clears them, closes the session, and calls `events.lost()`.
- `take(bytes)`: if the first byte is not `packets.reply` it is given to `events.packet`. A reply is read with `WireReader`: skip the type byte, `varint` id, `varint` status, then a `value` (the body, `{}` if null). It finds the waiting entry by id and removes it; status 400+ rejects with `AnsekaiError(body.error ?? "room_error", status)`, else resolves with the body.
- Readers: one loop over the stream (`readPackets`) and one over incoming datagrams; both feed `take` through `readMessage`, so a packet that can not be read is dropped alone. `transport.closed` also triggers `lost`.
- `onStream(packet)`: writes `varint length + packet` on the stream; a write error calls `lost`.
- `onDatagram(packet)`: if closed, nothing; if bigger than `maxDatagram`, uses the stream; else writes it as a datagram and ignores errors (a lost datagram is fine, the next says the same or more).
The returned pipe: `say` rejects at once with `room_not_found` when closed, else sends a `packets.call` packet (type byte, varint id, text `type`, value `data`) on the stream and waits for the reply, `callMs` at most. `input` sends a `packets.input` datagram; `raw` sends given bytes as datagram; `pong` sends `packets.pong` with an f64 time; `ack` sends `packets.ack` with a varint sequence; `close` sets `open=false` and closes the session. Caller: `rooms.ts`.

#### `textEncoder`, `textDecoder`, `infos` (module constants)
Shared UTF-8 encoder/decoder, and a cache map `infos` from server URL to the promise of its `WebTransportInfo`.

#### `class ModuleTransport` (private, implements `Transport`)
The module road over WebTransport: the same JSON calls and changes as the WebSocket, on one stream, each message framed `varint length + UTF-8 JSON`. Constructor takes the session, the stream writer, the readable stream and the timeout; it starts `readPackets` (each packet decoded to text and passed to `take`) and calls `lost` (set `open=false`, fail all, close the session, tell events) when the stream or the session ends.
- `listen(events)`: same as the WebSocket one.
- `send(call)`: rejects with `network_error` if closed; otherwise like `SocketTransport.send` but writes the framed text; a write error closes the transport.
- `file(head, body, move)`: moves one file on a new bidirectional stream of the same session. It rejects with `network_error` if the session is closed, or when it was quiet for more than 40 seconds and doesn't answer a question. While another file moves nobody asks: an answer would wait behind its bytes, and they show that the session is there. A session that didn't answer is let go once the calls and files on it ended. `watchFile` ends a file that stands still. It writes a zero byte, then the head framed (`varint length + JSON`), then the body pieces (64 KiB each, `onProgress` after each), then closes the writing side. Reading the answer: first a framed JSON head (`status`, `headers`, `body`, `length`), then the bytes of a download until the stream ends; the bytes that came in the same chunk as the head are kept. Abort: the listener cancels the writer and reader; afterwards an `aborted` error is thrown. If there was no head, its length is above `maxMessage`, or fewer bytes than `length` arrived, it throws `network_error`. QUIC flow control keeps the pace, so there is no buffer wait like the WebSocket has. The abort listener is removed in `finally`. Any non-`AnsekaiError` becomes `network_error`.
- `take(text)` (private): same as `SocketTransport.take`.
- `failAll()` (private): same.
- `close()`: `open=false`, fail all, close the session.
- The calls wait in a `PendingCalls` like on the WebSocket. Whatever ends the session, also a write that fails, tells its owner `lost`. `retire()` waits for calls and files, and an upload whose last byte left ends `unsure`.

#### `infoOf(http)` (private)
Asks the server once per URL where WebTransport lives: `GET /api/link/webtransport`, takes `.webtransport`, and turns any failure into `null`. The promise is cached in `infos` (so a failed answer is also cached until the page reloads).

#### `openModules(http, module)`
Opens the module road over WebTransport. Gets the info (throws `network_error` if `null`), builds the URL `https://<hostname>:<port>/api/webtransport?key=<gameKey>&module=<module>` (the key goes in the address like on the WebSocket), connects, opens a bidirectional stream and returns a `ModuleTransport`. Called by `client.ts` as the opener of the `webtransport` road and by `files.ts` for its own storage session.

### `Ansekai/SDKs/web/src/wire.ts` — the binary format of rooms

The same format as the server's: a tag byte, then the value. Whole numbers are varints, text and lists start with their length, and a vector is three 32-bit floats. All floats are little-endian.

#### `tags` (private constant)
`nil 0, false 1, true 2, int 3, float 4, text 5, list 6, map 7, vector 8`.

#### `maxDepth` (private constant)
32 levels of nesting at most, for both writing and reading.

#### `encoder`, `decoder` (private constants)
Shared UTF-8 text encoder and decoder.

#### `packets` (exported, marked internal)
The first byte of a room packet: client to server `call 0x81`, `input 0x82`, `ack 0x83`, `pong 0x84`, `move 0x85` (where a synced object of this player is, every frame); server to client `reply 0x91`, `event 0x92`, `state 0x93`, `ping 0x94`, `sync 0x95` (a snapshot of the synced objects of others). In this part only `call`, `input`, `pong`, `ack` and `reply` are used; the rest are used by `rooms.ts`.

#### `class Vector3`
A plain `x, y, z` object (public fields). Exported to games (`index.ts`). It is a vector of a room: it travels in twelve bytes, and in Luau (the script language of the server, see Kumi) it is a `vector`.

#### `class WireWriter` (internal)
Builds a packet in a growing buffer (starts at 64 bytes). Methods can be chained (each returns `this`).
- `room(bytes)` (private): doubles the buffer until the new bytes fit, copying what is written.
- `byte(value)`: one byte.
- `varint(value)`: 7 bits per byte, low part first, high bit means "more". It uses `%` and `Math.floor` instead of bit shifts so it works above 2^31 (up to safe integers). Negative or fractional numbers are not valid here (the output would be wrong); `value` handles the sign with zig-zag before calling.
- `f32(value)`, `f64(value)`: little-endian floats.
- `text(value)`: UTF-8 bytes with a varint length first.
- `value(value, depth = 0)`: writes anything JSON holds plus `Vector3`. `null` and `undefined` become nil. Booleans become false/true. A number that is a safe integer (and not negative zero) becomes `int` with zig-zag encoding (`n >= 0` gives `2n`; negative gives `-2n - 1`); any other number is a `float` (f64). Strings are `text`. `Vector3` is `vector` with three f32 (so precision drops to 32 bits). Arrays are `list` with count then items. Anything else is treated as a `map`: only keys whose value is not `undefined`, each key as text then its value. It throws `Error("a value goes 32 levels deep at most")` if depth exceeds 32. Edge: a `Date`, a `Map` or a class instance goes through the map branch and may give an empty or surprising map. A `bigint` or function would also fall into the map branch (unclear: not handled specially).
- `bytes()`: a copy of what was written so far.

Callers: `webtransport.ts` (`say`, `input`, `pong`, `ack`) and `rooms.ts`.

#### `class WireReader` (internal)
Reads a packet from a `Uint8Array` (it keeps a `DataView` over the same memory, respecting `byteOffset`). Public `offset`.
- `done` (getter): true when the whole packet has been read.
- `need(bytes)` (private): throws `Error("a packet of the room is broken")` if fewer bytes remain or the size is not a safe whole number. Every read goes through it.
- `byte()`, `varint()` (accumulates with multiplication; 10 bytes at most, a longer one throws), `f32()`, `f64()`, `text()` (varint length, then UTF-8 decode).
- `value(depth = 0)`: reads a tag and the value: nil gives `null`; false/true; int decodes zig-zag (`raw` even gives `raw/2`, odd gives `-(raw+1)/2`); float; text; vector gives a new `Vector3`; list and map read their count then items (a map key is text; later duplicate keys overwrite). Unknown tag or depth above 32 throws "a packet of the room is broken". Edge: a huge `count` in a bad packet loops until `need` fails, which is safe but can take work.

Callers: `webtransport.ts` (the reply of a room call) and `rooms.ts`.

## Settings, constants and limits

| Name | Value | Meaning |
| --- | --- | --- |
| `filePiece` (websocket.ts) | 16 * 1024 | Biggest message the server takes on the file socket |
| `fileAhead` (websocket.ts) | 1024 * 1024 | Bytes allowed to wait in the socket before sending the next piece (checked every 10 ms) |
| `maxDatagram` (webtransport.ts) | 1000 | Room packets bigger than this go on the stream, not as a datagram |
| file piece on WebTransport | 64 * 1024 | Size of the pieces read from a Blob in `ModuleTransport.file` |
| `maxMessage` (transport.ts) | 16 * 1024 * 1024 | Longest message of a server on TCP or WebTransport, a longer length ends the connection |
| `maxVarint` (wire.ts) | 10 | Bytes of the longest number read, 64 bits |
| `maxDepth` (wire.ts) | 32 | Deepest nesting of values written or read |
| `http.timeoutMs` | from `HttpOptions` (set in client.ts) | Timeout for opening sockets, waiting for a call answer, and the WebTransport `ready` race |
| WebSocket path | `/api/socket?key=&module=` | Module calls and changes |
| WebSocket file path | `/api/socket/file` | One file per socket |
| WebTransport path | `/api/webtransport?key=&module=` on the port from `/api/link/webtransport` | Module road over QUIC |
| Info path | `GET /api/link/webtransport` | Gives `{ port, certificateHash }` or null |
| `routes` | 27 entries | HTTP paths per method name |
| Error codes produced | `unknown_method`, `network_error`, `timeout`, `aborted`, `read_failed`, `live_connection_needed`, `room_not_found`, `room_error`, `server_error` | Codes made in this part; `wrong_connection` comes from the server |

## Things that bite

- A move of a lane is asynchronous. While `lane.moving` is set, `send` waits shortly, and `follow` does nothing new. Do not add code that sends on `lane.active` without `soon` first.
- `follow` deliberately swallows failed moves. If a WebSocket cannot open, the module silently stays on its old road. Look at `protocolOf` versus `preferredProtocolOf` to see the gap.
- A live module (one with a listener) never goes back to HTTP because the server says HTTP; only `release` or `drop` does that.
- `replace` retires the old live transport but never touches the shared HTTP transport. Keep that check, or closing would break every lane.
- After a move the server does not know the listens on the new connection. The `moved()` callback must make the module listen again.
- Errors with `status === 0` are network errors made by the SDK, and their hints are not followed. Errors with a real status come from the server and are followed.
- The `wrong_connection` retry happens only once (`again`), to avoid loops.
- `file()` on `SocketTransport` opens a new socket per file; `ModuleTransport.file` opens a new stream. Neither uses the lane's own connection for bytes.
- `infos` caches a failed info lookup as `null` for the life of the page.
- `quicVarint` does not write the 8-byte form, while `readPackets` can read it. A message of 1 GiB or more would be written wrongly.
- The room packet type numbers and tag numbers must match the server exactly. Never renumber `packets` or `tags`.
- `WireWriter.varint` needs a non-negative whole number; the zig-zag step in `value` handles signs.
- Vectors lose precision (32-bit floats), plain numbers keep 64-bit floats.
- Keep the order in `roads`: preferred road first, WebSocket last as the fallback of WebTransport.

## How to change it

1. Add a new HTTP method (for example `cache.exists`): add one line to the `routes` table in `transport.ts` with the path and verb. The WebSocket and WebTransport roads need no change because they send the method name as it is. Then add the module call in the matching module file (for example `cache.ts`).
2. Add a new live road: add its name to `Protocol` in `transport.ts`, write a class implementing `Transport` (with `listen`) like `SocketTransport`, make an opener function, wire it into the opener in `client.ts`, and add it to `reachable`. Update `Connection.roads` if it needs a fallback order.
3. Add a new room packet type: add its number to `packets` in `wire.ts` (same number as the server), add a method to `WebTransportPipe` and its implementation in `openWebTransport` (use `onDatagram` for loss-tolerant packets, `onStream` for must-arrive ones), and handle the incoming side in `rooms.ts`.
4. Add a new value type to the wire format: add a tag in `tags`, write it in `WireWriter.value`, read it in the `switch` of `WireReader.value`, and do the same on the server first.
5. Change the file chunking: edit `filePiece` and `fileAhead` in `websocket.ts` (the server limit for a message is 16 KiB, so do not raise `filePiece` without changing the server), or the `64 * 1024` in `ModuleTransport.file`.
